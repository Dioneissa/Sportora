import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ActivationService, type ActivationRow } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { ConnectionsService, type ConnectionInput } from './connections.service.js';
import { deviceState, type ActivationKind } from './device-rules.js';
import { DeviceService } from './device.service.js';

export interface ExternalSource { kind: 'xtream' | 'm3u'; server?: string; username?: string; password?: string; url?: string; content?: string; label?: string | null; delivery?: 'auto' | 'relay' | 'direct'; profile?: unknown; confirmSourceAuthorized: boolean }
export interface ExternalActivateInput extends ExternalSource {
  device: { deviceId?: string | null; activationCode?: string | null; mac?: string | null };
  plan: ActivationKind; startsAt?: Date; endsAt?: Date; days?: number; maxDevices?: number; note?: string | null; bouquetId?: string | null;
}

/**
 * ACTIVATION DIRECTE — PLAYLIST EXTERNE (troisième parcours).
 * L'administrateur colle les informations d'une ligne de son panel externe ; elles sont vérifiées, chiffrées dans `external_playlists`
 * (jamais dans le catalogue des connexions), puis rattachées à un appareil via le moteur d'activations commun.
 */
@Injectable()
export class ExternalService {
  constructor(private readonly db: SupabaseService, private readonly devices: DeviceService, private readonly connections: ConnectionsService, private readonly activations: ActivationService, private readonly catalog: CatalogService) {}

  private audit(actor: string | null, action: string, id: string, meta: Record<string, unknown>) {
    return this.db.admin.from('audit_logs').insert({ actor_id: actor, action, entity: 'external_playlists', entity_id: id, meta });
  }

  /** Vérifie les informations collées auprès du fournisseur, sans rien enregistrer. */
  async validate(src: ExternalSource) {
    const { secrets } = this.connections.buildSecrets(src as ConnectionInput);
    return this.connections.probe(secrets);
  }

  /** Valide, chiffre et enregistre la playlist ; renvoie son identifiant. Rien n'est enregistré si le fournisseur ne répond pas correctement. */
  private async store(actor: string | null, src: ExternalSource, now: Date): Promise<{ id: string; host: string | null }> {
    if (src.confirmSourceAuthorized !== true) throw new BadRequestException('Confirmez que cette playlist est une source autorisée');
    const { secrets, host } = this.connections.buildSecrets(src as ConnectionInput);
    const probe = await this.connections.probe(secrets);
    if (!probe.ok) throw new BadRequestException(`La playlist ne répond pas : ${probe.message}`);
    const id = randomUUID();
    const { error } = await this.db.admin.from('external_playlists').insert({
      id, label: src.label?.trim().slice(0, 80) || null, kind: secrets.kind, secret_enc: this.connections.encryptFor(id, secrets), host_hint: host, delivery: src.delivery ?? 'auto',
      source_confirmed_by: actor, source_confirmed_at: now.toISOString(), last_checked_at: now.toISOString(), last_status: 'ok', created_by: actor, created_at: now.toISOString(),
    });
    if (error) throw new BadRequestException('Enregistrement impossible (migration 0012 appliquée ?)');
    await this.audit(actor, 'create', id, { kind: secrets.kind, host }); // jamais d'identifiant ni d'URL complète
    return { id, host };
  }
  private async wipe(actor: string | null, id: string, why: string, now: Date) {
    await this.db.admin.from('external_playlists').update({ secret_enc: '', wiped_at: now.toISOString() }).eq('id', id);
    this.catalog.clear(id);
    await this.audit(actor, 'wipe', id, { why });
  }

  /**
   * Test automatique par le panel : la ligne vient d'être créée chez NOTRE revendeur (source autorisée par construction).
   * Elle est vérifiée, chiffrée dans l'espace dédié et rattachée à l'appareil comme essai. Xtream d'abord, puis M3U si Xtream ne répond pas.
   */
  async provisionTrial(deviceUuid: string, line: { username: string; password: string; url: string | null }, o: { days: number; ipHash: string | null }, now: Date) {
    const tries: ExternalSource[] = [];
    if (line.url) { try { tries.push({ kind: 'xtream', server: new URL(line.url).origin, username: line.username, password: line.password, label: 'Test automatique', confirmSourceAuthorized: true }); } catch { /* url illisible : M3U seulement */ } }
    if (line.url) tries.push({ kind: 'm3u', url: line.url, label: 'Test automatique', confirmSourceAuthorized: true });
    let stored: { id: string } | null = null, last: unknown;
    for (const t of tries) { try { stored = await this.store(null, t, now); break; } catch (e) { last = e; } }
    if (!stored) throw last instanceof Error ? last : new BadRequestException('Ligne de test inutilisable');
    try {
      await this.activations.activateExternal(null, { source: 'trial_auto', ipHash: o.ipHash, deviceUuid, externalPlaylistId: stored.id, kind: 'trial', days: o.days, note: 'Test automatique (panel)' }, now);
    } catch (e) {
      await this.db.admin.from('external_playlists').delete().eq('id', stored.id);
      throw e;
    }
  }

  /** Association à un appareil (Device ID, code court ou MAC : un seul suffit) puis attribution du test ou de l'abonnement. */
  async activate(actor: string, i: ExternalActivateInput, now = new Date()) {
    if (!i.device.deviceId?.trim() && !i.device.activationCode?.trim() && !i.device.mac?.trim()) throw new BadRequestException("Indiquez le Device ID, le code d'activation ou l'adresse MAC de l'appareil");
    const device = await this.devices.resolve(i.device, now);
    if (!device) throw new NotFoundException("Aucun appareil trouvé : il doit avoir ouvert l'application SPORTORA au moins une fois (son code s'affiche dans l'onglet IPTV)");
    if (device.status === 'blocked') throw new BadRequestException('Cet appareil est bloqué');
    const cur = await this.activations.entitlementFor(device, now);
    if (cur.activation && ['subscription_active', 'suspended', 'scheduled'].includes(cur.status)) {
      throw new BadRequestException("Cet appareil a déjà une activation en cours : prolongez-la, remplacez sa playlist ou révoquez-la d'abord");
    }
    const { id } = await this.store(actor, i, now);           // vérifie la playlist chez le fournisseur : en cas d'échec, le code n'est PAS consommé
    const usedCode = !!i.device.activationCode?.trim();
    let swap: Awaited<ReturnType<DeviceService['swapCode']>> = null;
    if (usedCode) {
      swap = await this.devices.swapCode(device, 'used', null, now);   // consommation atomique : une seule requête peut gagner
      if (!swap) {
        await this.db.admin.from('external_playlists').delete().eq('id', id);
        throw new ConflictException({ code: 'code_used', message: 'Code déjà utilisé' });
      }
    }
    try {
      const ent = await this.activations.activateExternal(actor, { deviceUuid: device.id, externalPlaylistId: id, kind: i.plan, startsAt: i.startsAt, endsAt: i.endsAt, days: i.days, maxDevices: i.maxDevices, note: i.note, bouquetId: i.bouquetId }, now);
      if (swap) {
        const aid = ent.activation?.id ?? null;
        await this.db.admin.from('retired_activation_codes').update({ activation_id: aid }).eq('code', swap.oldCode);
        await this.devices.event(aid, device.id, 'code_used', actor, { code: `****-${swap.oldCode.slice(-4)}` });   // trace sans rendre le code réutilisable
      }
    } catch (e) {
      await this.db.admin.from('external_playlists').delete().eq('id', id); // aucune playlist orpheline
      if (swap) await this.devices.restoreCode(device, swap.device, swap.oldCode, now);   // échec avant la validation finale : code non consommé
      throw e;
    }
    return this.view(device.id, now);
  }

  /** « Activer un appareil par code » : retrouve l'appareil désigné par le code (sans le consommer) pour que l'administrateur vérifie qu'il active le bon. */
  async codeInfo(raw: string, now = new Date()) {
    const d = await this.devices.lookupCode(raw, now);
    const e = await this.activations.entitlementFor(d, now);
    const prev = d.reinstall_of ? await this.devices.byId(d.reinstall_of) : null;
    return {
      reinstallOf: prev ? { deviceId: prev.device_id, deviceUuid: prev.id } : null,   // réinstallation probable : l'administrateur peut transférer l'activation de l'ancien appareil
      code: d.activation_code, codeExpiresAt: d.code_expires_at, deviceUuid: d.id, deviceId: d.device_id, mac: d.mac_address, platform: d.platform, name: d.name,
      firstSeenAt: d.first_seen_at, lastSeenAt: d.last_seen_at, blocked: d.status === 'blocked', status: e.status, entitled: e.entitled,
      alreadyActive: !!e.activation && ['subscription_active', 'suspended', 'scheduled'].includes(e.status),
    };
  }

  private async ownActivation(id: string): Promise<ActivationRow> {
    const a = await this.activations.getActivation(id);
    if (!a.external_playlist_id) throw new BadRequestException("Ce n'est pas une activation directe : utilisez « Activations IPTV »");
    return a;
  }

  async view(deviceUuid: string, now = new Date()) {
    const d = await this.devices.byId(deviceUuid); if (!d) throw new NotFoundException('Appareil introuvable');
    const e = await this.activations.entitlementFor(d, now);
    return { deviceId: d.device_id, activationCode: d.activation_code, status: e.status, entitled: e.entitled, endsAt: e.endsAt };
  }

  /** Liste des activations directes, avec recherche par MAC, Device ID, code ou nom. Aucune information secrète. */
  async list(q: string, now = new Date()) {
    const { data } = await this.db.admin.from('device_activations').select('id,external_playlist_id,kind,status,starts_at,ends_at,max_devices,note,created_at').eq('source', 'external').order('created_at', { ascending: false }).limit(300);
    const needle = q.trim().toLowerCase(); const macN = needle.replace(/[^0-9a-f]/g, '');
    const out = [];
    for (const a of (data ?? []) as unknown as ActivationRow[]) {
      const { data: m } = await this.db.admin.from('activation_devices').select('device_uuid,unlinked_at,linked_at').eq('activation_id', a.id).order('linked_at', { ascending: false }).limit(5);
      const link = ((m ?? []) as { device_uuid: string; unlinked_at: string | null }[]).find((x) => !x.unlinked_at) ?? ((m ?? []) as { device_uuid: string }[])[0];
      const d = link ? await this.devices.byId(link.device_uuid) : null;
      if (needle && !(d && (d.device_id.toLowerCase().includes(needle) || d.activation_code.toLowerCase().replace('-', '').includes(needle.replace('-', '')) || (d.name ?? '').toLowerCase().includes(needle)
        || (macN.length >= 4 && (d.mac_address ?? '').toLowerCase().replace(/[^0-9a-f]/g, '').includes(macN))))) continue;
      const pl = a.external_playlist_id ? await this.db.admin.from('external_playlists').select('kind,host_hint,wiped_at').eq('id', a.external_playlist_id).maybeSingle() : null;
      const p = (pl?.data ?? null) as { kind: string; host_hint: string | null; wiped_at: string | null } | null;
      const st = deviceState(a, now);
      out.push({ activationId: a.id, device: d ? { id: d.id, deviceId: d.device_id, activationCode: d.activation_code, mac: d.mac_address, name: d.name } : null,
        playlist: p ? { kind: p.kind, host: p.host_hint, erased: !!p.wiped_at } : null, plan: a.kind, status: d?.status === 'blocked' ? 'blocked' : st.status, entitled: st.entitled && d?.status !== 'blocked', startsAt: a.starts_at, endsAt: a.ends_at, maxDevices: a.max_devices, note: a.note });
    }
    return out;
  }

  async history(id: string) { await this.ownActivation(id); return this.activations.activationHistory(id); }
  async extend(actor: string, id: string, p: { days?: number; endsAt?: Date }) { await this.ownActivation(id); return this.activations.extend(actor, id, p); }
  async renew(actor: string, id: string, p: { kind: Exclude<ActivationKind, 'trial'>; days?: number }) { await this.ownActivation(id); return this.activations.renew(actor, id, p); }
  async suspend(actor: string, id: string, reason?: string) { await this.ownActivation(id); return this.activations.suspend(actor, id, reason); }
  async reactivate(actor: string, id: string) { await this.ownActivation(id); return this.activations.reactivate(actor, id); }
  async transfer(actor: string, id: string, fromDeviceUuid: string, toDeviceUuid: string) { await this.ownActivation(id); return this.activations.transfer(actor, id, fromDeviceUuid, toDeviceUuid); }
  /** Révocation : l'accès est coupé tout de suite et les identifiants de la playlist sont effacés de la base. */
  async revoke(actor: string, id: string, reason: string | undefined, now = new Date()) {
    const a = await this.ownActivation(id);
    const r = await this.activations.revoke(actor, id, reason, now);
    await this.wipe(actor, a.external_playlist_id!, 'revoke', now);
    return r;
  }
  /** Remplace la playlist (nouvelle ligne du panel) sans changer l'appareil ni la durée ; l'ancienne est effacée. */
  async replace(actor: string, id: string, src: ExternalSource, now = new Date()) {
    await this.ownActivation(id);
    const { id: newId } = await this.store(actor, src, now);
    try {
      const { previous } = await this.activations.replaceExternal(actor, id, newId, now);
      if (previous) await this.wipe(actor, previous, 'replace', now);
    } catch (e) { await this.db.admin.from('external_playlists').delete().eq('id', newId); throw e; }
    this.catalog.clear(id);
    return this.activations.getActivation(id);
  }
}
