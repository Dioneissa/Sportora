import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { nextEnd } from '../premium/entitlement.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { accountState, statusMessage, type AccountState, type SubRow, type TrialRow } from './account-status.js';
import { evaluateTrialStart, hashSignal, normalizeEmail, parseTrialSettings, TRIAL_DENIAL_TEXT, type TrialDenial, type TrialSettings } from './trial-rules.js';

/** Droits d'accès réels d'un client à l'instant demandé. `channelIds` null = toutes les chaînes payantes. */
export interface Entitlement extends AccountState {
  suspended: boolean; planName: string | null; includesAll: boolean; channelIds: string[] | null; maxDevices: number; message: string;
}
export interface TrialOutcome { entitlement: Entitlement; offered: boolean; started: boolean; denied?: { reason: TrialDenial; message: string } }

const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SETTINGS_TTL_MS = 15_000;

@Injectable()
export class AccessService {
  private readonly log = new Logger('Access');
  private cache?: { at: number; v: TrialSettings };
  private readonly secret: string;

  constructor(private readonly db: SupabaseService) {
    // Les empreintes anti-doublon sont salées : sans ACCESS_HASH_SECRET, on dérive un sel de la clé serveur (jamais exposée).
    this.secret = process.env.ACCESS_HASH_SECRET ?? createHash('sha256').update(`access:${process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'dev'}`).digest('hex');
  }

  // ───────────── réglages de l'essai
  async settings(now = new Date()): Promise<TrialSettings> {
    if (this.cache && now.getTime() - this.cache.at < SETTINGS_TTL_MS && now.getTime() >= this.cache.at) return this.cache.v;
    const { data } = await this.db.admin.from('app_settings').select('value').eq('key', 'trial').maybeSingle();
    const v = parseTrialSettings((data as { value?: unknown } | null)?.value);
    this.cache = { at: now.getTime(), v };
    return v;
  }

  async saveSettings(adminId: string, p: { enabled: boolean; days: number; planId: string | null; ipDailyCap?: number }, now = new Date()): Promise<TrialSettings> {
    if (p.enabled && !p.planId) throw new BadRequestException("Choisissez l'offre accessible pendant l'essai avant de l'activer");
    if (p.planId) {
      const { data: plan } = await this.db.admin.from('plans').select('id,is_active').eq('id', p.planId).maybeSingle();
      if (!plan) throw new BadRequestException('Offre introuvable');
    }
    this.cache = undefined;
    const before = await this.settings(now);
    // « enabled_at » : date d'ouverture. Seuls les comptes créés après elle reçoivent un essai automatique.
    const enabledAt = p.enabled ? (before.enabled && before.enabledAt ? before.enabledAt : now.toISOString()) : before.enabledAt;
    const value = { enabled: p.enabled, days: p.days, plan_id: p.planId, enabled_at: enabledAt, ip_daily_cap: p.ipDailyCap ?? before.ipDailyCap };
    const { error } = await this.db.admin.from('app_settings').upsert({ key: 'trial', value, updated_at: now.toISOString(), updated_by: adminId });
    if (error) throw new BadRequestException("Enregistrement impossible (migration 0009 appliquée ?)");
    this.cache = undefined;
    await this.audit(adminId, 'update', 'app_settings', 'trial', value);
    return this.settings(now);
  }

  // ───────────── état d'accès (calculé à chaque appel, horloge du serveur)
  async resolve(userId: string, now = new Date()): Promise<Entitlement> {
    const db = this.db.admin;
    const [profile, trial, subs, pending] = await Promise.all([
      db.from('profiles').select('suspended_at').eq('id', userId).maybeSingle(),
      db.from('trials').select('started_at,ends_at,plan_id').eq('user_id', userId).maybeSingle(),
      db.from('subscriptions').select('status,started_at,ends_at,plan_id').eq('user_id', userId).order('started_at', { ascending: false }).limit(20),
      db.from('payments').select('id').eq('user_id', userId).eq('status', 'pending').gte('created_at', new Date(now.getTime() - 24 * 3600_000).toISOString()).limit(1),
    ]);
    const st = accountState({
      suspendedAt: (profile.data as { suspended_at?: string | null } | null)?.suspended_at ?? null,
      trial: (trial.data as TrialRow | null) ?? null,
      subscriptions: ((subs.data ?? []) as unknown as SubRow[]),
      pendingPayment: ((pending.data ?? []) as unknown[]).length > 0,
    }, now);

    let planName: string | null = null, includesAll = true, channelIds: string[] | null = null, maxDevices = 2;
    if (st.entitled && st.planId) {
      const { data: plan } = await db.from('plans').select('name,includes_all_channels,max_devices').eq('id', st.planId).maybeSingle();
      const p = plan as { name?: string; includes_all_channels?: boolean; max_devices?: number } | null;
      planName = p?.name ?? null; includesAll = p?.includes_all_channels !== false; maxDevices = p?.max_devices ?? 2;
      if (!includesAll) {
        const { data: rows } = await db.from('plan_channels').select('channel_id').eq('plan_id', st.planId);
        channelIds = ((rows ?? []) as { channel_id: string }[]).map((r) => r.channel_id);
      }
    }
    return { ...st, suspended: st.status === 'suspended', planName, includesAll, channelIds, maxDevices, message: statusMessage(st.status) };
  }

  /** Le client peut-il voir cette chaîne payante ? (offre : toutes les chaînes ou une liste précise) */
  static includes(e: Pick<Entitlement, 'entitled' | 'channelIds'>, channelId: string): boolean {
    return e.entitled && (e.channelIds === null || e.channelIds.includes(channelId));
  }

  // ───────────── essai automatique
  /**
   * Démarre l'essai d'un NOUVEAU client, une seule fois et sans intervention : à appeler à chaque ouverture de session
   * (idempotent). Un échec de contrôle n'est jamais une erreur : le client est simplement informé.
   */
  async ensureTrial(user: { id: string; email?: string | null; createdAt?: string | null }, signals: { deviceId?: string | null; ip?: string | null }, now = new Date(), opts: { claim?: boolean } = {}): Promise<TrialOutcome> {
    const ent = await this.resolve(user.id, now);
    const settings = await this.settings(now);
    const offered = settings.enabled && !!settings.planId;
    if (ent.status !== 'new') {
      // Demande explicite d'un client qui n'est plus « nouveau » : on dit pourquoi l'essai n'est pas possible (sauf s'il a déjà accès).
      const why: TrialDenial | null = !opts.claim ? null : ent.status === 'trial_active' || ent.status === 'trial_expired' ? 'already_had_trial'
        : ent.status === 'subscription_expired' ? 'already_subscribed' : ent.status === 'suspended' ? 'suspended' : null;
      return { entitlement: ent, offered, started: false, ...(why ? { denied: { reason: why, message: TRIAL_DENIAL_TEXT[why] } } : {}) };
    }
    if (!offered) return { entitlement: ent, offered: false, started: false, denied: { reason: settings.enabled ? 'no_plan' : 'disabled', message: TRIAL_DENIAL_TEXT[settings.enabled ? 'no_plan' : 'disabled'] } };

    const db = this.db.admin;
    const { data: prof } = await db.from('profiles').select('created_at').eq('id', user.id).maybeSingle();
    const created = (prof as { created_at?: string } | null)?.created_at ?? user.createdAt ?? now.toISOString();
    const device = signals.deviceId && DEVICE_RE.test(signals.deviceId) ? hashSignal(this.secret, 'device', signals.deviceId) : null;
    const email = user.email ? hashSignal(this.secret, 'email', normalizeEmail(user.email)) : null;
    const ip = signals.ip ? hashSignal(this.secret, 'ip', signals.ip) : null;

    const taken = async (col: 'device_hash' | 'email_hash', v: string | null) => v ? ((await db.from('trials').select('id').eq(col, v).eq('source', 'auto').limit(1)).data ?? []).length > 0 : false;
    const ipCount = ip ? ((await db.from('trials').select('id').eq('ip_hash', ip).gte('created_at', new Date(now.getTime() - 86_400_000).toISOString()).limit(settings.ipDailyCap + 1)).data ?? []).length : 0;

    const verdict = evaluateTrialStart({
      settings, now, accountCreatedAt: created, suspended: false, hadTrial: false, hadSubscription: false,
      explicitClaim: opts.claim === true, hasDevice: !!device, deviceTaken: await taken('device_hash', device), emailTaken: await taken('email_hash', email), ipCountLast24h: ipCount,
    });
    if (!verdict.ok) return { entitlement: ent, offered, started: false, denied: { reason: verdict.reason, message: TRIAL_DENIAL_TEXT[verdict.reason] } };

    const { error } = await db.from('trials').insert({
      user_id: user.id, plan_id: settings.planId, started_at: verdict.startsAt.toISOString(), ends_at: verdict.endsAt.toISOString(),
      source: 'auto', device_hash: device, email_hash: email, ip_hash: ip, created_at: now.toISOString(),
    });
    if (error) {
      // Inscription simultanée ou doublon attrapé par l'index unique : l'état réel fait foi.
      this.log.warn(`essai non créé pour ${user.id}: ${error.message}`);
      const now2 = await this.resolve(user.id, now);
      return { entitlement: now2, offered, started: false, denied: now2.status === 'new' ? { reason: 'device_used', message: TRIAL_DENIAL_TEXT.device_used } : undefined };
    }
    return { entitlement: await this.resolve(user.id, now), offered, started: true };
  }

  /** L'essai est-il proposé à ce visiteur ? (réglages ouverts + offre choisie). L'éligibilité finale est jugée à la demande. */
  async trialOffer(now = new Date()): Promise<{ offered: boolean; days: number }> {
    const s = await this.settings(now);
    return { offered: s.enabled && !!s.planId, days: s.days };
  }

  // ───────────── actions d'administration (toujours tracées)
  async startManualTrial(adminId: string, userId: string, days: number, planId: string, now = new Date()) {
    const row = { user_id: userId, plan_id: planId, started_at: now.toISOString(), ends_at: new Date(now.getTime() + days * 86_400_000).toISOString(), source: 'admin', granted_by: adminId };
    const { error } = await this.db.admin.from('trials').upsert(row, { onConflict: 'user_id' } as never);
    if (error) throw new BadRequestException('Essai impossible (client ou offre introuvable ?)');
    await this.audit(adminId, 'grant_trial', 'trials', userId, { days, planId });
    return this.resolve(userId, now);
  }

  async grant(adminId: string, userId: string, planId: string, days: number, reason: string, now = new Date()) {
    const { data: plan } = await this.db.admin.from('plans').select('id').eq('id', planId).maybeSingle();
    if (!plan) throw new BadRequestException('Offre introuvable');
    const { data: act } = await this.db.admin.from('subscriptions').select('id,ends_at,status').eq('user_id', userId).eq('status', 'active').order('ends_at', { ascending: false }).limit(1).maybeSingle();
    const cur = act as { id: string; ends_at: string | null } | null;
    if (cur) {
      await this.db.admin.from('subscriptions').update({ plan_id: planId, ends_at: nextEnd(cur.ends_at, days, now).toISOString(), cancel_at_period_end: false, cancelled_at: null, granted_by: adminId, granted_reason: reason }).eq('id', cur.id);
    } else {
      const { error } = await this.db.admin.from('subscriptions').insert({ user_id: userId, plan_id: planId, status: 'active', payment_provider: 'manual', started_at: now.toISOString(), ends_at: nextEnd(null, days, now).toISOString(), granted_by: adminId, granted_reason: reason });
      if (error) throw new BadRequestException('Activation impossible (client introuvable ?)');
    }
    await this.audit(adminId, 'grant_subscription', 'subscriptions', userId, { planId, days, reason });
    return this.resolve(userId, now);
  }

  async setSuspended(adminId: string, userId: string, on: boolean, reason?: string) {
    const { error } = await this.db.admin.from('profiles').update({ suspended_at: on ? new Date().toISOString() : null, suspended_reason: on ? (reason ?? null) : null }).eq('id', userId);
    if (error) throw new BadRequestException('Mise à jour impossible');
    await this.audit(adminId, on ? 'suspend' : 'unsuspend', 'profiles', userId, { reason: reason ?? null });
    return this.resolve(userId);
  }

  async setPlanChannels(adminId: string, planId: string, includesAll: boolean, channelIds: string[]) {
    const { error } = await this.db.admin.from('plans').update({ includes_all_channels: includesAll }).eq('id', planId);
    if (error) throw new BadRequestException('Offre introuvable');
    await this.db.admin.from('plan_channels').delete().eq('plan_id', planId);
    if (!includesAll && channelIds.length) {
      const { error: e2 } = await this.db.admin.from('plan_channels').insert(channelIds.map((c) => ({ plan_id: planId, channel_id: c })));
      if (e2) throw new BadRequestException('Chaîne introuvable dans la liste');
    }
    await this.audit(adminId, 'update', 'plan_channels', planId, { includesAll, count: channelIds.length });
  }

  private async audit(actor: string, action: string, entity: string, entityId: string, meta: Record<string, unknown>) {
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action, entity, entity_id: entityId, meta });
  }
}
