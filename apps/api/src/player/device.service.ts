import { ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../supabase/supabase.service.js';
import { DEVICE_ID_RE, generateActivationCode, generateDeviceSecret, hashDeviceSecret, normalizeCode, normalizeMac, secretMatches } from './device-rules.js';

export interface DeviceRow {
  id: string; device_id: string; secret_hash: string; activation_code: string; mac_address: string | null; name: string | null; platform: string | null;
  status: 'active' | 'blocked'; code_expires_at: string | null; last_ip_hash: string | null; user_id: string | null; first_seen_at: string; last_seen_at: string;
}
const COLS = 'id,device_id,secret_hash,activation_code,mac_address,name,platform,status,code_expires_at,last_ip_hash,user_id,first_seen_at,last_seen_at';
type Headers = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Registre d'appareils. L'identité d'un appareil = Device ID + clé secrète (remise une seule fois) ; la MAC n'est qu'une information. */
@Injectable()
export class DeviceService {
  private readonly log = new Logger('Devices');
  private readonly salt: string;
  constructor(private readonly db: SupabaseService) {
    this.salt = process.env.ACCESS_HASH_SECRET ?? createHash('sha256').update(`devices:${process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'dev'}`).digest('hex');
  }

  /** Validité d'un code d'activation, en heures (réglage `activation_code`, 168 h par défaut). */
  async codeTtlHours(): Promise<number> {
    const { data } = await this.db.admin.from('app_settings').select('value').eq('key', 'activation_code').maybeSingle();
    const h = Number(((data as { value?: { ttl_hours?: number } } | null)?.value ?? {}).ttl_hours);
    return Number.isFinite(h) && h >= 1 && h <= 8760 ? Math.round(h) : 168;
  }
  async setCodeTtlHours(actor: string, hours: number) {
    await this.db.admin.from('app_settings').upsert({ key: 'activation_code', value: { ttl_hours: hours }, updated_by: actor, updated_at: new Date().toISOString() }, { onConflict: 'key' } as never);
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action: 'update', entity: 'app_settings', entity_id: 'activation_code', meta: { ttl_hours: hours } });
  }
  private async codeExpiry(now: Date) { return new Date(now.getTime() + (await this.codeTtlHours()) * 3_600_000).toISOString(); }
  private codeExpired(d: DeviceRow, now: Date) { return !!d.code_expires_at && Date.parse(d.code_expires_at) <= now.getTime(); }

  private ipHash(ip: string | null | undefined) { return ip ? createHash('sha256').update(`${this.salt}:ip:${ip}`).digest('hex') : null; }
  hashIp(ip: string | null | undefined) { return this.ipHash(ip); }

  /** Première ouverture : crée l'appareil et remet la clé secrète (une seule fois). Un Device ID déjà connu ne peut pas être ré-enregistré. */
  async register(input: { deviceId: string; name?: string | null; platform?: string | null; mac?: string | null }, ip: string | null, now = new Date()): Promise<{ device: DeviceRow; secret: string }> {
    if (!DEVICE_ID_RE.test(input.deviceId)) throw new ConflictException({ code: 'bad_device_id', message: "Identifiant d'appareil invalide" });
    const secret = generateDeviceSecret();
    for (let attempt = 0; attempt < 6; attempt++) {
      const row = {
        device_id: input.deviceId, secret_hash: hashDeviceSecret(secret), activation_code: generateActivationCode(), mac_address: normalizeMac(input.mac ?? null),
        name: input.name?.trim().slice(0, 80) || null, platform: input.platform?.trim().slice(0, 40) || null, last_ip_hash: this.ipHash(ip),
        first_seen_at: now.toISOString(), last_seen_at: now.toISOString(), code_expires_at: await this.codeExpiry(now),
      };
      const { data, error } = await this.db.admin.from('device_registry').insert(row).select(COLS).maybeSingle();
      if (!error && data) {
        const device = data as unknown as DeviceRow;
        await this.event(null, device.id, 'register', null, { platform: device.platform });
        return { device, secret };
      }
      const msg = error?.message ?? '';
      if (/device_id/.test(msg)) throw new ConflictException({ code: 'device_exists', message: 'Cet appareil est déjà enregistré' });
      if (/mac/.test(msg)) { row.mac_address = null; continue; }
      // collision de code court : on retente avec un autre code
    }
    this.log.error('enregistrement impossible après plusieurs essais');
    throw new ConflictException({ code: 'register_failed', message: 'Enregistrement impossible, réessayez' });
  }

  /** Authentifie l'appareil depuis les en-têtes X-Device-Id et X-Device-Secret. Renvoie null si absent ou faux (aucune indication de la cause). */
  async authenticate(headers: Headers, ip: string | null = null, now = new Date()): Promise<DeviceRow | null> {
    const id = one(headers['x-device-id']), secret = one(headers['x-device-secret']);
    if (!id || !secret || !DEVICE_ID_RE.test(id) || secret.length < 20 || secret.length > 100) return null;
    const { data } = await this.db.admin.from('device_registry').select(COLS).eq('device_id', id).maybeSingle();
    const d = data as unknown as DeviceRow | null;
    if (!d || !secretMatches(secret, d.secret_hash)) return null;
    if (now.getTime() - Date.parse(d.last_seen_at) > 60_000) {
      const last_ip_hash = this.ipHash(ip) ?? d.last_ip_hash;
      await this.db.admin.from('device_registry').update({ last_seen_at: now.toISOString(), last_ip_hash }).eq('id', d.id);
      d.last_seen_at = now.toISOString();
    }
    return d;
  }

  async require(headers: Headers, ip: string | null = null, now = new Date()): Promise<DeviceRow> {
    const d = await this.authenticate(headers, ip, now);
    if (!d) throw new UnauthorizedException({ code: 'device_unknown', message: 'Appareil non reconnu' });
    return d;
  }

  async byId(id: string): Promise<DeviceRow | null> {
    const { data } = await this.db.admin.from('device_registry').select(COLS).eq('id', id).maybeSingle();
    return (data as unknown as DeviceRow | null) ?? null;
  }

  /** Recherche admin : code d'activation, Device ID, adresse MAC ou nom. Les saisies partielles fonctionnent. */
  async search(q: string, limit = 50): Promise<DeviceRow[]> {
    const { data } = await this.db.admin.from('device_registry').select(COLS).order('last_seen_at', { ascending: false }).limit(2000);
    const rows = (data ?? []) as unknown as DeviceRow[];
    const needle = q.trim().toLowerCase();
    if (!needle) return rows.slice(0, limit);
    const code = normalizeCode(q).toLowerCase();
    const mac = q.toLowerCase().replace(/[^0-9a-f]/g, '');
    return rows.filter((d) =>
      d.activation_code.toLowerCase().includes(code) || d.device_id.toLowerCase().includes(needle) || (d.name ?? '').toLowerCase().includes(needle)
      || (mac.length >= 4 && (d.mac_address ?? '').toLowerCase().replace(/[^0-9a-f]/g, '').includes(mac))).slice(0, limit);
  }

  /** Identification EXACTE d'un appareil pour l'administration : Device ID, code court ou MAC (au moins un). Plusieurs identifiants doivent désigner le même appareil. */
  async resolve(ids: { deviceId?: string | null; activationCode?: string | null; mac?: string | null }, now = new Date()): Promise<DeviceRow | null> {
    const found: DeviceRow[] = [];
    const add = (d: unknown) => { if (d) found.push(d as DeviceRow); };
    if (ids.deviceId?.trim()) add((await this.db.admin.from('device_registry').select(COLS).eq('device_id', ids.deviceId.trim()).maybeSingle()).data);
    if (ids.activationCode?.trim()) add(await this.lookupCode(ids.activationCode, now));
    const mac = normalizeMac(ids.mac ?? null);
    if (mac) add((await this.db.admin.from('device_registry').select(COLS).eq('mac_address', mac).maybeSingle()).data);
    if (found.length === 0) return null;
    if (found.some((d) => d.id !== found[0]!.id)) throw new ConflictException("Ces identifiants désignent des appareils différents");
    return found[0]!;
  }

  /**
   * Recherche EXACTE d'un code d'activation pour l'administration. Erreurs distinctes : introuvable, expiré, déjà utilisé.
   * Un code utilisé ou expiré est retiré du registre (remplacé par un nouveau code) et ne désigne plus jamais d'appareil.
   */
  async lookupCode(raw: string, now = new Date()): Promise<DeviceRow> {
    const code = normalizeCode(raw);
    const { data } = await this.db.admin.from('device_registry').select(COLS).eq('activation_code', code).maybeSingle();
    const d = data as unknown as DeviceRow | null;
    if (d) {
      if (this.codeExpired(d, now)) throw new ConflictException({ code: 'code_expired', message: "Code expiré : demandez au client d'ouvrir l'application pour obtenir un nouveau code" });
      return d;
    }
    const { data: old } = await this.db.admin.from('retired_activation_codes').select('reason').eq('code', code).maybeSingle();
    const r = (old as { reason: string } | null)?.reason;
    if (r === 'used') throw new ConflictException({ code: 'code_used', message: 'Code déjà utilisé' });
    if (r === 'expired') throw new ConflictException({ code: 'code_expired', message: "Code expiré : demandez au client d'ouvrir l'application pour obtenir un nouveau code" });
    throw new NotFoundException({ code: 'code_not_found', message: 'Code introuvable' });
  }

  /**
   * Remplace le code courant par un nouveau (opération atomique : compare-and-swap sur l'ancien code) et retire l'ancien.
   * Renvoie null si le code n'est plus celui de l'appareil (déjà consommé par une autre requête).
   */
  async swapCode(d: DeviceRow, reason: 'used' | 'expired', activationId: string | null, now: Date): Promise<{ device: DeviceRow; oldCode: string } | null> {
    const oldCode = d.activation_code, expiry = await this.codeExpiry(now);
    for (let attempt = 0; attempt < 6; attempt++) {
      const fresh = generateActivationCode();
      const { data, error } = await this.db.admin.from('device_registry').update({ activation_code: fresh, code_expires_at: expiry }).eq('id', d.id).eq('activation_code', oldCode).select(COLS);
      if (error) continue; // collision de code court : on retente
      const row = ((data ?? []) as unknown as DeviceRow[])[0];
      if (!row) return null;
      await this.db.admin.from('retired_activation_codes').insert({ code: oldCode, device_uuid: d.id, reason, activation_id: activationId, retired_at: now.toISOString() });
      return { device: row, oldCode };
    }
    return null;
  }
  /** Annule une consommation dont l'activation a échoué : le client garde son code d'origine. */
  async restoreCode(d: DeviceRow, swapped: DeviceRow, oldCode: string, now: Date) {
    await this.db.admin.from('device_registry').update({ activation_code: oldCode, code_expires_at: d.code_expires_at }).eq('id', d.id).eq('activation_code', swapped.activation_code);
    await this.db.admin.from('retired_activation_codes').delete().eq('code', oldCode);
  }
  /** Code expiré sur un appareil non activé : un nouveau code est émis à la prochaine synchronisation. */
  async refreshCodeIfExpired(d: DeviceRow, now = new Date()): Promise<DeviceRow> {
    if (!this.codeExpired(d, now)) return d;
    return (await this.swapCode(d, 'expired', null, now))?.device ?? (await this.byId(d.id)) ?? d;
  }

  async setMac(actor: string, id: string, mac: string | null) {
    const norm = normalizeMac(mac);
    if (mac && !norm) throw new ConflictException({ code: 'bad_mac', message: "Adresse MAC invalide (format AA:BB:CC:DD:EE:FF ; les adresses factices des téléphones sont refusées)" });
    const { error } = await this.db.admin.from('device_registry').update({ mac_address: norm }).eq('id', id);
    if (error) throw new ConflictException({ code: 'mac_used', message: 'Cette adresse MAC est déjà associée à un autre appareil' });
    await this.event(null, id, 'edit', actor, { field: 'mac' });
  }
  async rename(actor: string, id: string, name: string) {
    await this.db.admin.from('device_registry').update({ name: name.trim().slice(0, 80) || null }).eq('id', id);
    await this.event(null, id, 'edit', actor, { field: 'name' });
  }
  async setBlocked(actor: string, id: string, blocked: boolean) {
    await this.db.admin.from('device_registry').update({ status: blocked ? 'blocked' : 'active' }).eq('id', id);
    await this.event(null, id, blocked ? 'block' : 'unblock', actor, {});
  }

  async event(activationId: string | null, deviceUuid: string | null, action: string, actor: string | null, detail: Record<string, unknown>) {
    await this.db.admin.from('activation_events').insert({ activation_id: activationId, device_uuid: deviceUuid, action, actor, detail });
  }
}
