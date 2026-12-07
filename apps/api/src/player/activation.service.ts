import { panelConfigured } from './panel.service.js';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ConnectionsService } from './connections.service.js';
import { computePeriod, DEVICE_STATUS_TEXT, deviceState, type ActivationKind, type DeviceStatus } from './device-rules.js';
import { DeviceService, type DeviceRow } from './device.service.js';
import { OffersService } from './offers.service.js';

export interface ActivationRow {
  id: string; connection_id: string | null; external_playlist_id?: string | null; bouquet_id: string | null; kind: ActivationKind; starts_at: string; ends_at: string; status: 'active' | 'suspended' | 'revoked';
  max_devices: number; note: string | null; ip_hash: string | null; created_by: string | null; created_at: string; updated_at: string;
  offer_id?: string | null; payment_id?: string | null; source?: ActivationSource;
}
export type ActivationSource = 'admin' | 'trial_auto' | 'payment' | 'external';
const ACT_COLS = 'id,connection_id,external_playlist_id,bouquet_id,kind,starts_at,ends_at,status,max_devices,note,ip_hash,created_by,created_at,updated_at,offer_id,payment_id,source';

export interface DeviceEntitlement {
  status: DeviceStatus; entitled: boolean; message: string; activation: ActivationRow | null;
  connectionId: string | null; bouquetId: string | null; maxDevices: number; kind: ActivationKind | null; startsAt: string | null; endsAt: string | null;
}
export interface DeviceTrialSettings { enabled: boolean; days: number; connectionId: string | null; bouquetId: string | null; ipDailyCap: number; offerId: string | null;
  /** connection : connexion/offre déjà enregistrée ; panel : une ligne de test neuve est créée chez le panel à chaque demande. */
  source: 'connection' | 'panel'; panelPackageId: string | null; panelTemplateId: string | null; panelCountry: string | null }
export type TrialState = 'available' | 'active' | 'used' | 'not_new' | 'blocked' | 'ip_limit' | 'not_configured';
export type TrialDenialReason = 'blocked' | 'disabled' | 'no_connection' | 'already_had_trial' | 'not_new' | 'ip_limit' | 'panel_error' | 'busy' | 'web_unsupported';
const TRIAL_TEXT: Record<TrialDenialReason, string> = {
  blocked: 'Cet appareil est bloqué. Contactez votre revendeur.',
  disabled: "L'essai gratuit n'est pas proposé pour le moment.",
  no_connection: "L'essai gratuit n'est pas disponible pour le moment.",
  already_had_trial: "L'essai gratuit a déjà été utilisé sur cet appareil.",
  not_new: "Cet appareil a déjà eu un abonnement : l'essai gratuit est réservé aux nouveaux appareils.",
  panel_error: "Le test n'a pas pu être créé pour le moment. Réessayez dans quelques minutes.",
  busy: 'Votre test est en cours de création. Patientez quelques secondes puis actualisez.',
  web_unsupported: "L'essai gratuit n'est pas proposé sur le navigateur : utilisez l'application ou demandez un code d'activation à votre revendeur.",
  ip_limit: "Trop d'essais ont été activés depuis ce réseau aujourd'hui. Réessayez plus tard ou abonnez-vous.",
};
export interface ActivateInput {
  deviceUuid: string; connectionId: string; bouquetId?: string | null; kind: ActivationKind; startsAt?: Date; endsAt?: Date; days?: number; maxDevices?: number; note?: string | null;
}

/** Activations d'appareils : test et abonnements, durée, bouquet, connexion, appareils rattachés, historique. Le statut est calculé à la lecture, jamais stocké. */
@Injectable()
export class ActivationService {
  constructor(private readonly db: SupabaseService, private readonly devices: DeviceService, private readonly connections: ConnectionsService, private readonly offers: OffersService) {}

  // ───────── lecture
  private async liveActivation(deviceUuid: string): Promise<ActivationRow | null> {
    const { data: m } = await this.db.admin.from('activation_devices').select('activation_id').eq('device_uuid', deviceUuid).is('unlinked_at', null).limit(1);
    const id = (m as { activation_id: string }[] | null)?.[0]?.activation_id;
    if (!id) return null;
    const { data } = await this.db.admin.from('device_activations').select(ACT_COLS).eq('id', id).maybeSingle();
    return (data as unknown as ActivationRow | null) ?? null;
  }

  /** Droits réels d'un appareil à cet instant : activation, durée, suspension, blocage. */
  async entitlementFor(device: Pick<DeviceRow, 'id' | 'status'>, now = new Date()): Promise<DeviceEntitlement> {
    const a = await this.liveActivation(device.id);
    const st = device.status === 'blocked' ? { status: 'blocked' as DeviceStatus, entitled: false } : deviceState(a, now);
    const usable = !!a && st.entitled;
    return {
      ...st, message: DEVICE_STATUS_TEXT[st.status], activation: a,
      connectionId: usable ? (a!.connection_id ?? a!.external_playlist_id ?? null) : null, bouquetId: usable ? a!.bouquet_id : null, maxDevices: a?.max_devices ?? 1,
      kind: a?.kind ?? null, startsAt: a?.starts_at ?? null, endsAt: a?.ends_at ?? null,
    };
  }

  // ───────── essai automatique d'un appareil
  async trialSettings(): Promise<DeviceTrialSettings> {
    const { data } = await this.db.admin.from('app_settings').select('value').eq('key', 'device_trial').maybeSingle();
    const v = ((data as { value?: Record<string, unknown> } | null)?.value ?? {}) as Record<string, unknown>;
    const days = Number(v.days), cap = Number(v.ip_daily_cap);
    return {
      enabled: v.enabled === true, days: Number.isFinite(days) && days >= 1 && days <= 90 ? Math.floor(days) : 1,
      connectionId: typeof v.connection_id === 'string' ? v.connection_id : null, bouquetId: typeof v.bouquet_id === 'string' ? v.bouquet_id : null,
      ipDailyCap: Number.isInteger(cap) && cap >= 1 && cap <= 1000 ? cap : 5,
      offerId: typeof v.offer_id === 'string' ? v.offer_id : null,
      source: v.source === 'panel' ? 'panel' : 'connection',
      panelPackageId: typeof v.panel_package_id === 'string' && /^\d{1,9}$/.test(v.panel_package_id) ? v.panel_package_id : null,
      panelTemplateId: typeof v.panel_template_id === 'string' && /^\d{1,9}$/.test(v.panel_template_id) ? v.panel_template_id : null,
      panelCountry: typeof v.panel_country === 'string' && /^([A-Z]{2}|ALL)$/.test(v.panel_country) ? v.panel_country : null,
    };
  }
  async saveTrialSettings(actor: string, p: { enabled: boolean; days: number; connectionId: string | null; bouquetId: string | null; ipDailyCap?: number; offerId?: string | null;
    source?: 'connection' | 'panel'; panelPackageId?: string | null; panelTemplateId?: string | null; panelCountry?: string | null }) {
    if (p.enabled) {
      if (p.source === 'panel') {
        if (!panelConfigured()) throw new BadRequestException("Le panel n'est pas configuré sur le serveur (clé API absente)");
        if (!p.panelPackageId || !/^\d{1,9}$/.test(p.panelPackageId)) throw new BadRequestException("Choisissez le package de test du panel");
      } else if (p.offerId) {
        const o = await this.offers.byId(p.offerId);
        if (!o || o.kind !== 'trial' || !o.is_active) throw new BadRequestException("Choisissez une offre d'essai active");
        if (!(await this.offers.resolve(o))) throw new BadRequestException("L'offre d'essai n'a pas de connexion active");
      } else {
        const c = p.connectionId ? await this.connections.get(p.connectionId) : null;
        if (!c || !c.is_active) throw new BadRequestException("Choisissez une offre d'essai ou une connexion active");
      }
    }
    const value = { enabled: p.enabled, days: p.days, connection_id: p.connectionId, bouquet_id: p.bouquetId, ip_daily_cap: p.ipDailyCap ?? 5, offer_id: p.offerId ?? null,
      source: p.source === 'panel' ? 'panel' : 'connection', panel_package_id: p.source === 'panel' ? p.panelPackageId ?? null : null, panel_template_id: p.source === 'panel' ? p.panelTemplateId || null : null, panel_country: p.source === 'panel' ? p.panelCountry || null : null };
    await this.db.admin.from('app_settings').upsert({ key: 'device_trial', value, updated_by: actor, updated_at: new Date().toISOString() }, { onConflict: 'key' } as never);
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action: 'update', entity: 'app_settings', entity_id: 'device_trial', meta: value });
    return this.trialSettings();
  }
  /** Ce que l'essai donne réellement : l'offre d'essai si elle est configurée (avec héritage), sinon l'ancien réglage connexion + bouquet. */
  async trialPlan(s?: DeviceTrialSettings): Promise<{ connectionId: string; bouquetId: string | null; days: number; maxDevices: number; offerId: string | null } | null> {
    const st = s ?? await this.trialSettings();
    if (st.offerId) {
      const o = await this.offers.byId(st.offerId);
      if (!o || o.kind !== 'trial' || !o.is_active) return null;
      const r = await this.offers.resolve(o);
      return r ? { ...r, days: o.duration_days, maxDevices: o.max_devices, offerId: o.id } : null;
    }
    if (!st.connectionId) return null;
    const c = await this.connections.get(st.connectionId);
    return c?.is_active ? { connectionId: c.id, bouquetId: st.bouquetId, days: st.days, maxDevices: 1, offerId: null } : null;
  }
  async trialOffer(): Promise<{ offered: boolean; days: number }> {
    const s = await this.trialSettings();
    if (!s.enabled) return { offered: false, days: s.days };
    const plan = await this.trialPlan(s);
    return { offered: !!plan, days: plan?.days ?? s.days };
  }

  /**
   * LE moteur : crée une activation et rattache l'appareil, quelle que soit la porte d'entrée (essai automatique, paiement confirmé, administrateur).
   * Renvoie null si l'appareil est déjà rattaché ailleurs ou si l'enregistrement échoue (rien n'est laissé à moitié créé).
   */
  private async create(device: DeviceRow, i: {
    connectionId: string | null; externalPlaylistId?: string | null; bouquetId: string | null; kind: ActivationKind; startsAt: Date; endsAt: Date; maxDevices: number; note?: string | null; ipHash?: string | null;
    createdBy: string | null; offerId?: string | null; paymentId?: string | null; source: ActivationSource; action: string;
  }, now: Date): Promise<ActivationRow | null> {
    const { data, error } = await this.db.admin.from('device_activations').insert({
      connection_id: i.connectionId, external_playlist_id: i.externalPlaylistId ?? null, bouquet_id: i.bouquetId, kind: i.kind, starts_at: i.startsAt.toISOString(), ends_at: i.endsAt.toISOString(), max_devices: i.maxDevices,
      note: i.note?.slice(0, 300) ?? null, ip_hash: i.ipHash ?? null, created_by: i.createdBy, offer_id: i.offerId ?? null, payment_id: i.paymentId ?? null, source: i.source, created_at: now.toISOString(),
    }).select(ACT_COLS).maybeSingle();
    if (error || !data) return null;
    const a = data as unknown as ActivationRow;
    const link = await this.db.admin.from('activation_devices').insert({ activation_id: a.id, device_uuid: device.id, linked_at: now.toISOString() });
    if (link.error) { await this.db.admin.from('device_activations').delete().eq('id', a.id); return null; } // course : on retire l'activation orpheline
    if (i.kind === 'trial' && device.fingerprint) await this.db.admin.from('device_fingerprints').upsert({ fingerprint: device.fingerprint, platform: device.platform, trial_used_at: now.toISOString() }, { onConflict: 'fingerprint' } as never);
    await this.devices.event(a.id, device.id, i.action, i.createdBy, { kind: i.kind, endsAt: a.ends_at, bouquetId: i.bouquetId, maxDevices: i.maxDevices, source: i.source, offerId: i.offerId ?? null });
    return a;
  }

  /**
   * Éligibilité de l'appareil à l'essai gratuit, décidée par le serveur : available | active | used | not_new | blocked | ip_limit | not_configured.
   * `plan` n'est renseigné que si l'essai peut réellement être créé (connexion et bouquet configurés).
   */
  async trialStatus(device: DeviceRow | null, ip: string | null, now = new Date()): Promise<{ state: TrialState; message: string | null; days: number; plan: Awaited<ReturnType<ActivationService['trialPlan']>>; reason?: TrialDenialReason; panel?: { packageId: string; templateId: string | null; country: string | null } | null }> {
    const s = await this.trialSettings();
    const panel = s.enabled && s.source === 'panel' && panelConfigured() && s.panelPackageId ? { packageId: s.panelPackageId, templateId: s.panelTemplateId, country: s.panelCountry } : null;
    // Source « panel » : le test est une ligne créée à la demande ; `plan` est un simple marqueur (aucune connexion à lire).
    const plan = panel ? { connectionId: '', bouquetId: null, days: s.days, maxDevices: 1, offerId: null } : s.enabled && s.source === 'panel' ? null : s.enabled ? await this.trialPlan(s) : null;
    const days = plan?.days ?? s.days;
    const no = (state: TrialState, reason: TrialDenialReason) => ({ state, message: TRIAL_TEXT[reason], days, plan: null, reason });
    if (!s.enabled) return no('not_configured', 'disabled');
    if (!plan) return no('not_configured', 'no_connection');
    if (!device) return { state: 'available', message: null, days, plan, panel };
    if (device.status === 'blocked') return no('blocked', 'blocked');
    if ((await this.entitlementFor(device, now)).entitled) return { state: 'active', message: null, days, plan: null };
    // Le navigateur n'offre aucun identifiant persistant : pas d'essai automatique (activation par code uniquement).
    if (device.platform === 'web') return no('not_new', 'web_unsupported');
    // Historique : un appareil n'a droit qu'à un essai, et seulement s'il n'a jamais eu d'abonnement.
    // Les autres Device ID de la même empreinte (réinstallations) comptent comme le même appareil physique.
    const sameDevice = [device.id, ...(device.fingerprint ? (await this.devices.siblings(device.fingerprint, device.id)).map((d) => d.id) : [])];
    if (device.fingerprint) {
      const { data: led } = await this.db.admin.from('device_fingerprints').select('trial_used_at').eq('fingerprint', device.fingerprint).maybeSingle();
      if ((led as { trial_used_at: string | null } | null)?.trial_used_at) return no('used', 'already_had_trial');
    }
    const { data: past } = await this.db.admin.from('activation_devices').select('activation_id').in('device_uuid', sameDevice);
    const ids = ((past ?? []) as { activation_id: string }[]).map((r) => r.activation_id);
    if (ids.length > 0) {
      const { data: acts } = await this.db.admin.from('device_activations').select('id,kind').in('id', ids);
      const kinds = ((acts ?? []) as { kind: string }[]).map((x) => x.kind);
      if (kinds.includes('trial')) return no('used', 'already_had_trial');
      if (kinds.length > 0) return no('not_new', 'not_new');
    }
    const ipHash = this.devices.hashIp(ip);
    if (ipHash && !device.fingerprint) {   // l'adresse IP ne bloque que les appareils sans empreinte : plusieurs appareils légitimes derrière une même box restent éligibles
      const { data } = await this.db.admin.from('device_activations').select('id').eq('ip_hash', ipHash).gte('created_at', new Date(now.getTime() - 86_400_000).toISOString()).limit(s.ipDailyCap + 1);
      if ((data ?? []).length >= s.ipDailyCap) return no('ip_limit', 'ip_limit');
    }
    return { state: 'available', message: null, days, plan, panel };
  }

  /** « Obtenir mon test gratuit » : vérifie l'éligibilité, puis crée et active l'essai de l'appareil sur le champ (une seule fois par appareil). Ne touche jamais au code d'activation du revendeur. */
  async startTrial(device: DeviceRow, ip: string | null, now = new Date()): Promise<{ started: boolean; denied?: { reason: TrialDenialReason; message: string }; entitlement: DeviceEntitlement }> {
    const t = await this.trialStatus(device, ip, now);
    const ent = await this.entitlementFor(device, now);
    if (t.state === 'active') return { started: false, entitlement: ent }; // déjà actif : rien à faire
    if (t.panel && t.plan) return { started: false, denied: { reason: 'panel_error', message: TRIAL_TEXT.panel_error }, entitlement: ent };   // la création de ligne passe par PanelTrialService
    if (!t.plan) return { started: false, denied: { reason: t.reason ?? 'disabled', message: t.message ?? TRIAL_TEXT.disabled }, entitlement: ent };
    const plan = t.plan, ipHash = this.devices.hashIp(ip);
    const { startsAt, endsAt } = computePeriod('trial', { trialDays: plan.days }, now);
    const a = await this.create(device, { connectionId: plan.connectionId, bouquetId: plan.bouquetId, kind: 'trial', startsAt, endsAt, maxDevices: plan.maxDevices, ipHash, createdBy: null, offerId: plan.offerId, source: 'trial_auto', action: 'trial' }, now);
    return { started: !!a, entitlement: await this.entitlementFor(device, now) };
  }

  /**
   * Paiement CONFIRMÉ d'une offre → activation de l'appareil, sans intervention de l'administrateur. Idempotent : seule la transition pending → paid agit,
   * et un index unique empêche deux activations pour le même paiement. Un abonnement en cours est prolongé à partir de sa fin ; un essai est remplacé.
   */
  async activateFromPayment(paymentId: string, now = new Date()): Promise<{ activated: boolean; activationId: string | null }> {
    const pay = this.db.admin.from('payments');
    const { data: claimed } = await pay.update({ status: 'paid', paid_at: now.toISOString() }).eq('id', paymentId).eq('status', 'pending').select('id,offer_id,device_uuid,activation_id').maybeSingle();
    type PayRow = { id: string; offer_id: string | null; device_uuid: string | null; activation_id: string | null };
    let row = claimed as PayRow | null;
    if (!row) { // déjà confirmé : on ne répare que le cas « payé mais jamais activé »
      const { data } = await this.db.admin.from('payments').select('id,offer_id,device_uuid,activation_id,status').eq('id', paymentId).eq('status', 'paid').maybeSingle();
      row = data as PayRow | null;
      if (!row || row.activation_id || !row.offer_id || !row.device_uuid) return { activated: false, activationId: row?.activation_id ?? null };
    }
    if (!row.offer_id || !row.device_uuid) return { activated: false, activationId: null }; // paiement d'abonnement « compte » : traité par PremiumService
    const [offer, device] = await Promise.all([this.offers.byId(row.offer_id), this.devices.byId(row.device_uuid)]);
    const target = offer ? await this.offers.resolve(offer) : null;
    if (!offer || !device || !target) throw new Error(`activation impossible pour le paiement ${paymentId}`);
    const kind: ActivationKind = offer.duration_days === 30 ? 'monthly' : offer.duration_days === 90 ? 'quarterly' : offer.duration_days === 365 ? 'yearly' : 'custom';
    const cur = await this.entitlementFor(device, now);
    let id: string | null = null;
    const sameContent = !!cur.activation && cur.activation.connection_id === target.connectionId && cur.activation.bouquet_id === target.bouquetId;
    if (cur.activation && (cur.status === 'subscription_active' || cur.status === 'suspended' || cur.status === 'scheduled') && sameContent) {
      const base = Math.max(now.getTime(), Date.parse(cur.activation.ends_at));
      const ends = new Date(base + offer.duration_days * 86_400_000);
      await this.touch(cur.activation.id, { ends_at: ends.toISOString(), kind, offer_id: offer.id }, now);
      await this.devices.event(cur.activation.id, device.id, 'renew', null, { source: 'payment', paymentId, offerId: offer.id, from: cur.activation.ends_at, to: ends.toISOString() });
      id = cur.activation.id;
    } else {
      if (cur.activation) await this.unlinkAll(cur.activation.id, now, null, cur.status === 'trial_active' ? 'essai remplacé par un abonnement' : 'remplacée par un abonnement');
      const { startsAt, endsAt } = computePeriod(kind, { days: offer.duration_days }, now);
      const a = await this.create(device, { connectionId: target.connectionId, bouquetId: target.bouquetId, kind, startsAt, endsAt, maxDevices: offer.max_devices, createdBy: null, offerId: offer.id, paymentId, source: 'payment', action: 'purchase' }, now);
      id = a?.id ?? null;
    }
    if (!id) throw new Error(`activation impossible pour le paiement ${paymentId}`);
    await this.db.admin.from('payments').update({ activation_id: id }).eq('id', paymentId);
    return { activated: true, activationId: id };
  }

  // ───────── activation directe d'une playlist externe (troisième parcours, indépendant des deux autres)
  /** Active un appareil avec une playlist externe déjà stockée (chiffrée) dans `external_playlists`. Mêmes règles d'appareil que l'activation manuelle. */
  async activateExternal(actor: string | null, i: { source?: 'external' | 'trial_auto'; ipHash?: string | null; deviceUuid: string; externalPlaylistId: string; kind: ActivationKind; startsAt?: Date; endsAt?: Date; days?: number; maxDevices?: number; note?: string | null; bouquetId?: string | null }, now = new Date()): Promise<DeviceEntitlement> {
    const device = await this.devices.byId(i.deviceUuid);
    if (!device) throw new NotFoundException('Appareil introuvable');
    if (device.status === 'blocked') throw new BadRequestException('Cet appareil est bloqué');
    const cur = await this.entitlementFor(device, now);
    if (cur.activation && (cur.status === 'subscription_active' || cur.status === 'suspended' || cur.status === 'scheduled')) {   // un essai en cours est remplacé par l'abonnement
      throw new BadRequestException("Cet appareil a déjà une activation en cours : prolongez-la, remplacez sa playlist ou révoquez-la d'abord");
    }
    let period: { startsAt: Date; endsAt: Date };
    try { period = computePeriod(i.kind, { startsAt: i.startsAt, endsAt: i.endsAt, days: i.days, trialDays: i.days }, now); } catch (e) { throw new BadRequestException((e as Error).message); }
    if (cur.activation) await this.unlinkAll(cur.activation.id, now, actor, 'remplacée par une activation directe');
    const a = await this.create(device, { connectionId: null, externalPlaylistId: i.externalPlaylistId, bouquetId: i.bouquetId ?? null, kind: i.kind, startsAt: period.startsAt, endsAt: period.endsAt, maxDevices: i.maxDevices ?? 1, note: i.note, createdBy: actor, ipHash: i.ipHash ?? null, source: i.source ?? 'external', action: i.source === 'trial_auto' ? 'trial' : 'activate_external' }, now);
    if (!a) throw new BadRequestException('Activation impossible : cet appareil est déjà rattaché à une autre activation');
    return this.entitlementFor(device, now);
  }
  async getActivation(id: string): Promise<ActivationRow> { return this.act(id); }
  /** Remplace la playlist d'une activation externe (la durée et l'appareil ne changent pas). */
  async replaceExternal(actor: string, id: string, externalPlaylistId: string, now = new Date()): Promise<{ previous: string | null }> {
    const a = await this.act(id);
    if (!a.external_playlist_id) throw new BadRequestException("Cette activation n'utilise pas de playlist externe");
    if (a.status === 'revoked') throw new BadRequestException('Activation révoquée');
    await this.touch(id, { external_playlist_id: externalPlaylistId }, now);
    await this.devices.event(id, null, 'replace_playlist', actor, {});
    return { previous: a.external_playlist_id };
  }

  // ───────── actions de l'administrateur (toutes historisées)
  private async act(id: string): Promise<ActivationRow> {
    const { data } = await this.db.admin.from('device_activations').select(ACT_COLS).eq('id', id).maybeSingle();
    if (!data) throw new NotFoundException('Activation introuvable');
    return data as unknown as ActivationRow;
  }
  private async members(activationId: string): Promise<{ device_uuid: string }[]> {
    const { data } = await this.db.admin.from('activation_devices').select('device_uuid').eq('activation_id', activationId).is('unlinked_at', null);
    return (data ?? []) as { device_uuid: string }[];
  }
  private async touch(id: string, patch: Record<string, unknown>, now: Date) {
    await this.db.admin.from('device_activations').update({ ...patch, updated_at: now.toISOString() }).eq('id', id);
  }
  private async unlinkAll(activationId: string, now: Date, actor: string | null, why: string) {
    for (const m of await this.members(activationId)) {
      await this.db.admin.from('activation_devices').update({ unlinked_at: now.toISOString() }).eq('activation_id', activationId).eq('device_uuid', m.device_uuid).is('unlinked_at', null);
      await this.devices.event(activationId, m.device_uuid, 'unlink', actor, { why });
    }
  }

  /** Nouvelle activation pour un appareil. Refusée si l'appareil a déjà une activation en cours (utilisez Prolonger/Renouveler). */
  async activate(actor: string, i: ActivateInput, now = new Date()): Promise<DeviceEntitlement> {
    const device = await this.devices.byId(i.deviceUuid);
    if (!device) throw new NotFoundException('Appareil introuvable');
    if (device.status === 'blocked') throw new BadRequestException('Cet appareil est bloqué');
    const conn = await this.connections.get(i.connectionId);
    if (!conn) throw new BadRequestException('Connexion introuvable');
    if (!conn.is_active) throw new BadRequestException("Cette connexion est désactivée");
    if (i.bouquetId) { const { data } = await this.db.admin.from('bouquets').select('id').eq('id', i.bouquetId).maybeSingle(); if (!data) throw new BadRequestException('Bouquet introuvable'); }
    const cur = await this.entitlementFor(device, now);
    if (cur.activation && (cur.status === 'trial_active' || cur.status === 'subscription_active' || cur.status === 'suspended' || cur.status === 'scheduled')) {
      throw new BadRequestException("Cet appareil a déjà une activation en cours : prolongez-la, renouvelez-la ou révoquez-la d'abord");
    }
    let period: { startsAt: Date; endsAt: Date };
    try { period = computePeriod(i.kind, { startsAt: i.startsAt, endsAt: i.endsAt, days: i.days, trialDays: i.days }, now); } catch (e) { throw new BadRequestException((e as Error).message); }
    if (cur.activation) await this.unlinkAll(cur.activation.id, now, actor, 'remplacée par une nouvelle activation'); // activation terminée : on la détache
    const a = await this.create(device, { connectionId: i.connectionId, bouquetId: i.bouquetId ?? null, kind: i.kind, startsAt: period.startsAt, endsAt: period.endsAt, maxDevices: i.maxDevices ?? 1, note: i.note, createdBy: actor, source: 'admin', action: 'activate' }, now);
    if (!a) throw new BadRequestException('Activation impossible : cet appareil est déjà rattaché à une autre activation');
    return this.entitlementFor(device, now);
  }

  /** Prolonger : ajoute des jours à partir de la fin actuelle (aucun jour perdu) ou à partir de maintenant si l'activation est terminée. */
  async extend(actor: string, id: string, p: { days?: number; endsAt?: Date }, now = new Date()) {
    const a = await this.act(id);
    if (a.status === 'revoked') throw new BadRequestException('Activation révoquée');
    const base = Math.max(now.getTime(), Date.parse(a.ends_at));
    const ends = p.endsAt ?? (p.days && p.days > 0 ? new Date(base + p.days * 86_400_000) : null);
    if (!ends || ends.getTime() <= Date.parse(a.starts_at)) throw new BadRequestException('Durée ou date de fin invalide');
    await this.touch(id, { ends_at: ends.toISOString() }, now);
    await this.devices.event(id, null, 'extend', actor, { from: a.ends_at, to: ends.toISOString() });
    return this.act(id);
  }

  /** Renouveler : nouvelle période (mensuel, trimestriel, annuel, personnalisé) à la suite de l'actuelle ; réactive les droits. */
  async renew(actor: string, id: string, p: { kind: Exclude<ActivationKind, 'trial'>; days?: number }, now = new Date()) {
    const a = await this.act(id);
    if (a.status === 'revoked') throw new BadRequestException('Activation révoquée : créez une nouvelle activation');
    const expired = Date.parse(a.ends_at) <= now.getTime();
    const startsAt = expired ? now : new Date(a.starts_at);
    let ends: Date;
    try { ({ endsAt: ends } = computePeriod(p.kind, { startsAt: new Date(Math.max(now.getTime(), Date.parse(a.ends_at))), days: p.days }, now)); } catch (e) { throw new BadRequestException((e as Error).message); }
    await this.touch(id, { kind: p.kind, status: 'active', starts_at: startsAt.toISOString(), ends_at: ends.toISOString() }, now);
    await this.devices.event(id, null, 'renew', actor, { kind: p.kind, from: a.ends_at, to: ends.toISOString() });
    return this.act(id);
  }
  async suspend(actor: string, id: string, reason: string | undefined, now = new Date()) {
    const a = await this.act(id);
    if (a.status !== 'active') throw new BadRequestException("Seule une activation active peut être suspendue");
    await this.touch(id, { status: 'suspended' }, now);
    await this.devices.event(id, null, 'suspend', actor, { reason: reason ?? null });
    return this.act(id);
  }
  async reactivate(actor: string, id: string, now = new Date()) {
    const a = await this.act(id);
    if (a.status !== 'suspended') throw new BadRequestException("Seule une activation suspendue peut être réactivée");
    await this.touch(id, { status: 'active' }, now);
    await this.devices.event(id, null, 'reactivate', actor, {});
    return this.act(id);
  }
  /** Révoquer : retire l'activation et détache tous ses appareils (irréversible ; l'historique est conservé). */
  async revoke(actor: string, id: string, reason: string | undefined, now = new Date()) {
    const a = await this.act(id);
    if (a.status === 'revoked') return a;
    await this.touch(id, { status: 'revoked' }, now);
    await this.unlinkAll(id, now, actor, 'révocation');
    await this.devices.event(id, null, 'revoke', actor, { reason: reason ?? null });
    return this.act(id);
  }

  /** Rattache un appareil de plus à l'activation, dans la limite d'appareils autorisés. */
  async link(actor: string, activationId: string, deviceUuid: string, now = new Date()) {
    const a = await this.act(activationId);
    if (a.status === 'revoked') throw new BadRequestException('Activation révoquée');
    const device = await this.devices.byId(deviceUuid);
    if (!device || device.status === 'blocked') throw new BadRequestException('Appareil introuvable ou bloqué');
    if ((await this.members(activationId)).length >= a.max_devices) throw new BadRequestException(`Limite de ${a.max_devices} appareil(s) atteinte pour cette activation`);
    const r = await this.db.admin.from('activation_devices').insert({ activation_id: activationId, device_uuid: deviceUuid, linked_at: now.toISOString() });
    if (r.error) throw new BadRequestException("Cet appareil est déjà rattaché à une activation : détachez-le d'abord");
    await this.devices.event(activationId, deviceUuid, 'link', actor, {});
  }
  async unlink(actor: string, activationId: string, deviceUuid: string, now = new Date()) {
    await this.db.admin.from('activation_devices').update({ unlinked_at: now.toISOString() }).eq('activation_id', activationId).eq('device_uuid', deviceUuid).is('unlinked_at', null);
    await this.devices.event(activationId, deviceUuid, 'unlink', actor, { why: 'manuel' });
  }
  /** Transfert vers un nouvel appareil (validé par l'administrateur) : l'ancien perd l'accès immédiatement. */
  async transfer(actor: string, activationId: string, fromDeviceUuid: string, toDeviceUuid: string, now = new Date()) {
    const a = await this.act(activationId);
    if (a.status === 'revoked') throw new BadRequestException('Activation révoquée');
    if (fromDeviceUuid === toDeviceUuid) throw new BadRequestException('Choisissez un autre appareil');
    if (!(await this.members(activationId)).some((m) => m.device_uuid === fromDeviceUuid)) throw new BadRequestException("L'ancien appareil n'est pas rattaché à cette activation");
    const to = await this.devices.byId(toDeviceUuid);
    if (!to || to.status === 'blocked') throw new BadRequestException('Nouvel appareil introuvable ou bloqué');
    const cur = await this.entitlementFor(to, now);
    if (cur.activation && cur.status !== 'trial_expired' && cur.status !== 'subscription_expired' && cur.status !== 'revoked') throw new BadRequestException('Le nouvel appareil a déjà une activation en cours');
    if (cur.activation) await this.unlinkAll(cur.activation.id, now, actor, 'remplacée par un transfert');
    await this.db.admin.from('activation_devices').update({ unlinked_at: now.toISOString() }).eq('activation_id', activationId).eq('device_uuid', fromDeviceUuid).is('unlinked_at', null);
    const r = await this.db.admin.from('activation_devices').insert({ activation_id: activationId, device_uuid: toDeviceUuid, linked_at: now.toISOString() });
    if (r.error) throw new BadRequestException('Transfert impossible : le nouvel appareil est déjà rattaché');
    // L'historique d'essai suit le matériel, jamais le transfert : si l'ancien appareil a consommé un essai, le nouveau est marqué comme tel.
    const from = await this.devices.byId(fromDeviceUuid);
    if (from?.fingerprint && to.fingerprint && from.fingerprint !== to.fingerprint) {
      const { data: led } = await this.db.admin.from('device_fingerprints').select('trial_used_at').eq('fingerprint', from.fingerprint).maybeSingle();
      const used = (led as { trial_used_at: string | null } | null)?.trial_used_at;
      if (used) await this.db.admin.from('device_fingerprints').upsert({ fingerprint: to.fingerprint, platform: to.platform, trial_used_at: used }, { onConflict: 'fingerprint' } as never);
    }
    await this.devices.event(activationId, fromDeviceUuid, 'transfer', actor, { to: toDeviceUuid });
    await this.devices.event(activationId, toDeviceUuid, 'transfer', actor, { from: fromDeviceUuid });
  }
  async edit(actor: string, id: string, p: { connectionId?: string; bouquetId?: string | null; maxDevices?: number; note?: string | null }, now = new Date()) {
    const a = await this.act(id);
    if (a.external_playlist_id && p.connectionId) throw new BadRequestException("Cette activation utilise une playlist externe : remplacez-la depuis « Activation directe »");
    const patch: Record<string, unknown> = {};
    if (p.connectionId && p.connectionId !== a.connection_id) { const c = await this.connections.get(p.connectionId); if (!c?.is_active) throw new BadRequestException('Connexion introuvable ou désactivée'); patch.connection_id = p.connectionId; }
    if (p.bouquetId !== undefined) patch.bouquet_id = p.bouquetId;
    if (p.maxDevices !== undefined) { if ((await this.members(id)).length > p.maxDevices) throw new BadRequestException('Plus d\'appareils rattachés que la nouvelle limite'); patch.max_devices = p.maxDevices; }
    if (p.note !== undefined) patch.note = p.note?.slice(0, 300) ?? null;
    if (Object.keys(patch).length) { await this.touch(id, patch, now); await this.devices.event(id, null, 'edit', actor, { fields: Object.keys(patch) }); }
    return this.act(id);
  }

  // ───────── fiche administrateur
  async history(deviceUuid: string, limit = 100) {
    const { data } = await this.db.admin.from('activation_events').select('id,activation_id,device_uuid,action,actor,detail,created_at').eq('device_uuid', deviceUuid).order('created_at', { ascending: false }).limit(limit);
    return data ?? [];
  }
  async activationHistory(activationId: string, limit = 100) {
    const { data } = await this.db.admin.from('activation_events').select('id,activation_id,device_uuid,action,actor,detail,created_at').eq('activation_id', activationId).order('created_at', { ascending: false }).limit(limit);
    return data ?? [];
  }

  /** Vue sûre d'un appareil pour l'administration : jamais la clé, l'empreinte ni les identifiants de la connexion. */
  async adminView(device: DeviceRow, now = new Date()) {
    const e = await this.entitlementFor(device, now);
    const a = e.activation;
    const srcId = a ? (a.connection_id ?? a.external_playlist_id ?? null) : null;
    const conn = srcId ? await this.connections.getAny(srcId) : null;
    const members = a ? await this.members(a.id) : [];
    return {
      device: { id: device.id, deviceId: device.device_id, activationCode: device.activation_code, mac: device.mac_address, name: device.name, platform: device.platform, status: device.status, firstSeenAt: device.first_seen_at, lastSeenAt: device.last_seen_at, lastIpKnown: !!device.last_ip_hash },
      access: { status: e.status, entitled: e.entitled, message: e.message },
      activation: a ? { id: a.id, kind: a.kind, status: a.status, startsAt: a.starts_at, endsAt: a.ends_at, maxDevices: a.max_devices, deviceCount: members.length, bouquetId: a.bouquet_id, note: a.note, source: a.source ?? 'admin', offerId: a.offer_id ?? null, connection: conn ? { id: conn.id, name: conn.name, kind: conn.kind, host: conn.host_hint } : null } : null,
    };
  }
  async adminList(q: string, now = new Date()) {
    const rows = await this.devices.search(q, 100);
    return Promise.all(rows.map((d) => this.adminView(d, now)));
  }
}
