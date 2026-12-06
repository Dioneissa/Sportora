import { beforeEach, describe, expect, it } from 'vitest';
import { IptvRelayService } from '../iptv/iptv-relay.service.js';
import { SecretBox } from '../iptv/secret-box.js';
import { PremiumService } from '../premium/premium.service.js';
import { FakeDb } from '../tv/testing/fake-db.js';
import { TvService, type Viewer } from '../tv/tv.service.js';
import { accountState } from './account-status.js';
import { decideGate } from './gate.js';
import { AccessService } from './access.service.js';
import { evaluateTrialStart, hashSignal, normalizeEmail, parseTrialSettings } from './trial-rules.js';

const T0 = new Date('2026-12-06T12:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const DAY = 86_400_000;
const PLAN = '11111111-1111-4111-8111-111111111111', PLAN_B = '22222222-2222-4222-8222-222222222222';
const U1 = 'aaaaaaaa-0000-4000-8000-000000000001', U2 = 'aaaaaaaa-0000-4000-8000-000000000002', U3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const DEV1 = 'device-aaaaaaaa1', DEV2 = 'device-bbbbbbbb2';

describe('statut client (fonction pure)', () => {
  const base = { suspendedAt: null, trial: null, subscriptions: [], pendingPayment: false };
  const trial = { started_at: T0.toISOString(), ends_at: at(7 * DAY).toISOString(), plan_id: PLAN };
  it('nouveau → essai actif → essai expiré, à la milliseconde', () => {
    expect(accountState(base, T0).status).toBe('new');
    expect(accountState({ ...base, trial }, T0).status).toBe('trial_active');
    expect(accountState({ ...base, trial }, at(7 * DAY - 1)).entitled).toBe(true);
    const ended = accountState({ ...base, trial }, at(7 * DAY));
    expect(ended).toMatchObject({ status: 'trial_expired', entitled: false });
  });
  it('abonnement actif / expiré ; paiement en attente ; suspendu prioritaire', () => {
    const sub = { status: 'active', started_at: T0.toISOString(), ends_at: at(30 * DAY).toISOString(), plan_id: PLAN };
    expect(accountState({ ...base, subscriptions: [sub] }, at(DAY)).status).toBe('subscription_active');
    expect(accountState({ ...base, subscriptions: [sub] }, at(30 * DAY)).status).toBe('subscription_expired');
    expect(accountState({ ...base, pendingPayment: true }, T0).status).toBe('payment_pending');
    expect(accountState({ ...base, pendingPayment: true, trial }, T0).status).toBe('trial_active'); // l'essai reste valable
    expect(accountState({ ...base, subscriptions: [sub], trial, suspendedAt: T0.toISOString() }, at(DAY))).toMatchObject({ status: 'suspended', entitled: false });
  });
});

describe('règles de l’essai', () => {
  const settings = parseTrialSettings({ enabled: true, days: 7, plan_id: PLAN, enabled_at: '2026-12-01T00:00:00Z', ip_daily_cap: 2 });
  const ok = { settings, now: T0, accountCreatedAt: '2026-12-05T00:00:00Z', suspended: false, hadTrial: false, hadSubscription: false, hasDevice: true, deviceTaken: false, emailTaken: false, ipCountLast24h: 0 };
  it('désactivé par défaut ; réglages invalides ramenés à des valeurs sûres', () => {
    expect(parseTrialSettings(undefined).enabled).toBe(false);
    expect(parseTrialSettings({ enabled: true, days: -3 }).days).toBe(7);
    expect(evaluateTrialStart({ ...ok, settings: parseTrialSettings({}) })).toEqual({ ok: false, reason: 'disabled' });
  });
  it('durée en jours, début et fin exacts', () => {
    const v = evaluateTrialStart(ok);
    expect(v.ok && v.endsAt.getTime() - v.startsAt.getTime()).toBe(7 * DAY);
  });
  it('refus : déjà eu un essai / un abonnement, compte antérieur, appareil absent ou déjà utilisé, e-mail utilisé, plafond IP', () => {
    for (const [patch, reason] of [
      [{ hadTrial: true }, 'already_had_trial'], [{ hadSubscription: true }, 'already_subscribed'], [{ accountCreatedAt: '2026-11-01T00:00:00Z' }, 'account_before_enabled'],
      [{ hasDevice: false }, 'device_missing'], [{ deviceTaken: true }, 'device_used'], [{ emailTaken: true }, 'email_used'], [{ ipCountLast24h: 2 }, 'ip_limit'], [{ suspended: true }, 'suspended'],
    ] as const) expect(evaluateTrialStart({ ...ok, ...patch })).toEqual({ ok: false, reason });
  });
  it('e-mails équivalents reconnus ; empreintes salées, sans valeur en clair', () => {
    expect(normalizeEmail('Jean.Dupont+promo@Gmail.com')).toBe(normalizeEmail('jeandupont@googlemail.com'));
    expect(normalizeEmail('a+x@societe.sn')).toBe('a@societe.sn');
    expect(normalizeEmail('a.b@societe.sn')).toBe('a.b@societe.sn'); // les points ne comptent que chez Gmail
    const h = hashSignal('sel', 'email', 'a@b.c');
    expect(h).toMatch(/^[0-9a-f]{64}$/); expect(h).not.toContain('a@b.c'); expect(hashSignal('autre', 'email', 'a@b.c')).not.toBe(h);
  });
});

describe('essai, abonnement et accès réel (10 scénarios)', () => {
  let db: FakeDb; let access: AccessService; let relay: IptvRelayService; let tv: TvService; let premium: PremiumService;

  const user = (id: string, email: string, created = '2026-12-05T00:00:00Z') => ({ id, email, createdAt: created });
  const chan = (id: string, over: Record<string, unknown> = {}) => ({
    id, name: `Chaîne ${id}`, external_id: id, is_active: true, is_demo: false, requires_plan: 'monthly', logo_url: null, country: 'FR', languages: ['fr'], category: 'sport', description: null,
    sources: [{ id: `${id}-s`, kind: 'url', protocol: 'hls', priority: 1, is_active: true, requires_plan: null, drm_scheme: null, url: `https://provider.example/${id}.m3u8` }],
    rights: [{ source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-TEST' }], ...over,
  });
  async function viewer(id: string, now = T0): Promise<Viewer> {
    const e = await access.resolve(id, now);
    return { userId: id, country: 'FR', tier: e.entitled ? 'yearly' : 'free', hasSub: e.entitled, subMaxDevices: e.maxDevices, suspended: e.suspended, channelIds: e.channelIds };
  }
  const items = async (v: Viewer) => Object.fromEntries((await tv.catalogue(v)).map((c) => [c.id, c.access]));

  beforeEach(() => {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = SecretBox.generateKey(); delete process.env.IPTV_LINE_DNS; delete process.env.IPTV_LINE_USERNAME; delete process.env.IPTV_LINE_PASSWORD;
    db = new FakeDb()
      .seed('profiles', [{ id: U1, created_at: '2026-12-05T00:00:00Z' }, { id: U2, created_at: '2026-12-05T00:00:00Z' }, { id: U3, created_at: '2026-12-05T00:00:00Z' }])
      .seed('plans', [
        { id: PLAN, name: 'Premium mensuel', includes_all_channels: true, max_devices: 2, duration_days: 30 },
        { id: PLAN_B, name: 'Offre limitée', includes_all_channels: false, max_devices: 1, duration_days: 30 },
      ])
      .seed('app_settings', [{ key: 'trial', value: { enabled: true, days: 7, plan_id: PLAN, enabled_at: '2026-12-01T00:00:00Z', ip_daily_cap: 5 } }])
      .seed('iptv_channels', [chan('A'), chan('B')]);
    db.uniques.trials = [{ cols: ['device_hash'], where: (r) => r.source === 'auto' }, { cols: ['email_hash'], where: (r) => r.source === 'auto' }];
    access = new AccessService(db as never);
    relay = new IptvRelayService(db as never, access);
    premium = new PremiumService(db as never);
    tv = new TvService(db as never, relay, { authorizeDevice: async () => {} } as never);
  });

  it('1. nouveau compte : l’essai démarre automatiquement, début et fin enregistrés par le serveur', async () => {
    const out = await access.ensureTrial(user(U1, 'amadou@example.com'), { deviceId: DEV1, ip: '10.0.0.1' }, T0);
    expect(out.started).toBe(true);
    expect(out.entitlement).toMatchObject({ status: 'trial_active', entitled: true, source: 'trial', startedAt: T0.toISOString(), endsAt: at(7 * DAY).toISOString() });
    const row = db.tables.trials![0]!;
    expect(row).toMatchObject({ user_id: U1, plan_id: PLAN, source: 'auto' });
    expect(JSON.stringify(row)).not.toContain('amadou'); expect(JSON.stringify(row)).not.toContain('10.0.0.1'); expect(JSON.stringify(row)).not.toContain(DEV1);
    const again = await access.ensureTrial(user(U1, 'amadou@example.com'), { deviceId: DEV1 }, at(1000)); // idempotent
    expect(again.started).toBe(false); expect(db.tables.trials).toHaveLength(1);
  });

  it('1b. essai désactivé par l’administrateur : aucun essai, message explicite', async () => {
    db.tables.app_settings![0]!.value = { enabled: false, days: 7, plan_id: PLAN, enabled_at: null };
    const out = await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    expect(out.started).toBe(false); expect(out.entitlement.status).toBe('new'); expect(out.denied?.reason).toBe('disabled');
  });

  it('1c. plusieurs comptes : même appareil, ou même boîte Gmail sous alias, refusés', async () => {
    await access.ensureTrial(user(U1, 'jean.dupont@gmail.com'), { deviceId: DEV1 }, T0);
    const sameDevice = await access.ensureTrial(user(U2, 'autre@example.com'), { deviceId: DEV1 }, T0);
    expect(sameDevice.denied?.reason).toBe('device_used'); expect(sameDevice.entitlement.status).toBe('new');
    const alias = await access.ensureTrial(user(U3, 'jeandupont+bis@googlemail.com'), { deviceId: DEV2 }, T0);
    expect(alias.denied?.reason).toBe('email_used');
  });

  it('1d. compte antérieur à l’ouverture de l’essai : pas d’essai automatique', async () => {
    db.tables.profiles![0]!.created_at = '2026-11-01T00:00:00Z';
    const out = await access.ensureTrial(user(U1, 'a@example.com', '2026-11-01T00:00:00Z'), { deviceId: DEV1 }, T0);
    expect(out.started).toBe(false); expect(out.denied?.reason).toBe('account_before_enabled'); expect(out.entitlement.status).toBe('new');
  });

  it('2. accès immédiat aux chaînes autorisées pendant l’essai (et fermées sans essai)', async () => {
    expect(await items(await viewer(U1))).toEqual({ A: 'locked', B: 'locked' });
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    expect(await items(await viewer(U1))).toEqual({ A: 'available', B: 'available' });
  });

  it('3. options comprises dans l’offre : seules les chaînes listées s’ouvrent', async () => {
    db.tables.app_settings![0]!.value = { enabled: true, days: 7, plan_id: PLAN_B, enabled_at: '2026-12-01T00:00:00Z' };
    db.tables.plans![1]!.includes_all_channels = false;
    db.seed('plan_channels', [{ plan_id: PLAN_B, channel_id: 'A' }]);
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    expect(await items(await viewer(U1))).toEqual({ A: 'available', B: 'locked' });
    await expect(tv.play('B', await viewer(U1), { origin: 'https://api.test', deviceId: 'device-aaaaaaaa1' })).rejects.toMatchObject({ response: { reason: 'plan' } });
  });

  it('4. expiration automatique à l’instant exact de fin, sans tâche planifiée', async () => {
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    expect((await access.resolve(U1, at(7 * DAY - 1))).status).toBe('trial_active');
    const e = await access.resolve(U1, at(7 * DAY));
    expect(e).toMatchObject({ status: 'trial_expired', entitled: false });
    expect(e.message).toContain("période d'essai est terminée");
  });

  it('5. après expiration : contenus payants bloqués, compte, historique et favoris conservés', async () => {
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    db.seed('channel_favorites', [{ user_id: U1, channel_id: 'A' }]); db.seed('channel_history', [{ user_id: U1, channel_id: 'A', plays: 3, last_played_at: T0.toISOString() }]);
    const after = at(8 * DAY);
    const v = await viewer(U1, after);
    expect(await items(v)).toEqual({ A: 'locked', B: 'locked' });
    await expect(tv.play('A', v, { origin: 'https://api.test' })).rejects.toMatchObject({ response: { reason: 'plan' } });
    expect(db.tables.channel_favorites).toHaveLength(1); expect(db.tables.channel_history).toHaveLength(1); expect(db.tables.profiles!.find((p) => p.id === U1)).toBeTruthy();
  });

  it('6+7. paiement confirmé → abonnement actif → chaînes ouvertes immédiatement ; un clic ne suffit pas', async () => {
    db.seed('payments', [{ id: 'pay1', user_id: U1, plan_id: PLAN, amount_cents: 250000, currency: 'XOF', provider: 'simulated', status: 'pending', created_at: new Date().toISOString() }]);
    const pending = await access.resolve(U1, new Date());
    expect(pending.status).toBe('payment_pending'); expect(pending.entitled).toBe(false);          // paiement non confirmé : aucun accès
    expect(await items(await viewer(U1, new Date()))).toEqual({ A: 'locked', B: 'locked' });
    const r = await premium.activateFromPayment('pay1');
    expect(r.activated).toBe(true);
    const e = await access.resolve(U1, new Date());
    expect(e).toMatchObject({ status: 'subscription_active', entitled: true, source: 'subscription' });
    expect(e.startedAt).toBeTruthy(); expect(e.endsAt).toBeTruthy();
    expect(await items(await viewer(U1, new Date()))).toEqual({ A: 'available', B: 'available' });
    expect((await premium.activateFromPayment('pay1')).activated).toBe(false);                       // idempotent : pas de double activation
  });

  it('8+9. abonnement expiré → blocage ; renouvellement et réactivation', async () => {
    const past = new Date(Date.now() - 40 * DAY).toISOString();
    db.seed('subscriptions', [{ id: 's1', user_id: U1, plan_id: PLAN, status: 'active', started_at: past, ends_at: new Date(Date.now() - 10 * DAY).toISOString() }]);
    const e = await access.resolve(U1, new Date());
    expect(e).toMatchObject({ status: 'subscription_expired', entitled: false }); expect(e.message).toContain('Renouvelez');
    expect(await items(await viewer(U1, new Date()))).toEqual({ A: 'locked', B: 'locked' });
    db.seed('payments', [{ id: 'pay2', user_id: U1, plan_id: PLAN, amount_cents: 1, currency: 'XOF', provider: 'simulated', status: 'pending', created_at: new Date().toISOString() }]);
    expect((await premium.activateFromPayment('pay2')).activated).toBe(true);                       // réactivation après expiration
    const re = await access.resolve(U1, new Date());
    expect(re.status).toBe('subscription_active');
    const firstEnd = Date.parse(re.endsAt!);
    db.seed('payments', [{ id: 'pay3', user_id: U1, plan_id: PLAN, amount_cents: 1, currency: 'XOF', provider: 'simulated', status: 'pending', created_at: new Date().toISOString() }]);
    await premium.activateFromPayment('pay3');                                                        // renouvellement : repart de la fin actuelle, aucun jour perdu
    expect(Date.parse((await access.resolve(U1, new Date())).endsAt!) - firstEnd).toBe(30 * DAY);
  });

  it('10. flux direct avec un compte expiré : le relais refuse même avec un jeton encore valide', async () => {
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    const claims = { sub: U1, ch: 'A', src: 'A-s', sid: 'sid', exp: 9_999_999_999, cc: 'FR' };
    // Pendant l'essai (horloge réelle ≠ T0 : on simule en plaçant l'essai autour de maintenant)
    db.tables.trials![0]!.started_at = new Date(Date.now() - DAY).toISOString(); db.tables.trials![0]!.ends_at = new Date(Date.now() + DAY).toISOString();
    expect(await relay.resolve(claims)).toBe('https://provider.example/A.m3u8');
    // Fin de l'essai : le même jeton ne donne plus rien (cache de revérification écoulé)
    db.tables.trials![0]!.ends_at = new Date(Date.now() - 1000).toISOString();
    const fresh = new IptvRelayService(db as never, access);
    expect(await fresh.resolve({ ...claims, sid: 'autre' })).toBeNull();
    expect(await fresh.resolve({ ...claims, sub: 'anon' })).toBeNull();
  });

  it('suspension : accès bloqué partout (lecture, relais), levée possible', async () => {
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    await access.setSuspended(U3, U1, true, 'abus');
    const e = await access.resolve(U1, T0);
    expect(e).toMatchObject({ status: 'suspended', entitled: false });
    await expect(tv.play('A', await viewer(U1, T0), { origin: 'https://api.test' })).rejects.toMatchObject({ response: { reason: 'suspended' } });
    await access.setSuspended(U3, U1, false);
    expect((await access.resolve(U1, T0)).status).toBe('trial_active');
    expect(db.tables.audit_logs!.map((a) => a.action)).toEqual(['suspend', 'unsuspend']);
  });

  it('activation manuelle exceptionnelle : tracée, accès immédiat', async () => {
    const e = await access.grant(U3, U2, PLAN, 15, 'geste commercial', T0);
    expect(e.status).toBe('subscription_active');
    expect(db.tables.subscriptions![0]).toMatchObject({ payment_provider: 'manual', granted_by: U3, granted_reason: 'geste commercial' });
    expect(db.tables.audit_logs!.at(-1)).toMatchObject({ action: 'grant_subscription', entity_id: U2 });
  });

  it('une chaîne sans licence reste fermée même pendant l’essai', async () => {
    db.tables.iptv_channels![1]!.rights = [];
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0);
    expect(await items(await viewer(U1))).toEqual({ A: 'available' }); // B n'est pas présentée
  });
  it('Un clic : « Obtenir mon test gratuit » crée l’essai, ouvre le direct et le même compte ne peut pas le refaire', async () => {
    const before = await viewer(U1);
    expect((await items(before)).A).toBe('locked'); // fermé sans essai
    const out = await access.ensureTrial(user(U1, 'amadou@example.com'), { deviceId: DEV1 }, T0, { claim: true });
    expect(out.started).toBe(true);
    expect(out.entitlement).toMatchObject({ status: 'trial_active', startedAt: T0.toISOString(), endsAt: at(7 * DAY).toISOString() });
    expect((await items(await viewer(U1))).A).toBe('available'); // droits actifs immédiatement
    const twice = await access.ensureTrial(user(U1, 'amadou@example.com'), { deviceId: DEV1 }, at(1000), { claim: true });
    expect(twice.started).toBe(false); expect(twice.denied?.reason).toBe('already_had_trial');
    expect(db.tables.trials).toHaveLength(1);
  });

  it('Un clic : un compte plus ancien qui n’a jamais eu d’essai y a droit ; l’automatique reste réservé aux nouveaux', async () => {
    db.tables.profiles![0]!.created_at = '2026-11-01T00:00:00Z';
    expect((await access.ensureTrial(user(U1, 'a@example.com', '2026-11-01T00:00:00Z'), { deviceId: DEV1 }, T0)).started).toBe(false);
    expect((await access.ensureTrial(user(U1, 'a@example.com', '2026-11-01T00:00:00Z'), { deviceId: DEV1 }, T0, { claim: true })).started).toBe(true);
  });

  it('Un clic : essai déjà utilisé sur l’appareil, ou essai expiré → refus clair, aucun essai créé', async () => {
    await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0, { claim: true });
    const other = await access.ensureTrial(user(U2, 'b@example.com'), { deviceId: DEV1 }, T0, { claim: true });
    expect(other).toMatchObject({ started: false, denied: { reason: 'device_used' } });
    const later = await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, at(8 * DAY), { claim: true });
    expect(later.entitlement.status).toBe('trial_expired'); expect(later.denied?.reason).toBe('already_had_trial');
  });

  it('Un clic : essai fermé par l’administrateur → refus, rien n’est créé', async () => {
    db.tables.app_settings![0]!.value = { enabled: false, days: 7, plan_id: PLAN };
    expect(await access.trialOffer(T0)).toMatchObject({ offered: false });
    const out = await access.ensureTrial(user(U1, 'a@example.com'), { deviceId: DEV1 }, T0, { claim: true });
    expect(out.started).toBe(false); expect(db.tables.trials ?? []).toHaveLength(0);
  });
});

describe('décision d’accès à un direct (un seul moteur pour tous les sports)', () => {
  const base = { loggedIn: true, status: 'new' as const, entitled: false, trialOffered: true, playable: 0, locked: 1 };
  it('visiteur : test gratuit proposé s’il est ouvert, sinon abonnement seulement', () => {
    expect(decideGate({ ...base, loggedIn: false, status: null })).toMatchObject({ state: 'login_required', trialAvailable: true, canSubscribe: true });
    expect(decideGate({ ...base, loggedIn: false, status: null, trialOffered: false })).toMatchObject({ trialAvailable: false, canSubscribe: true });
  });
  it('compte nouveau : test en un clic ; essai terminé ou abonnement expiré : abonnement uniquement', () => {
    expect(decideGate(base)).toMatchObject({ state: 'trial_available', trialAvailable: true });
    expect(decideGate({ ...base, status: 'trial_expired' })).toMatchObject({ state: 'subscribe', trialAvailable: false });
    expect(decideGate({ ...base, status: 'subscription_expired' })).toMatchObject({ state: 'subscribe', trialAvailable: false });
  });
  it('accès actif mais contenu hors offre → autres offres ; lisible → ouvert ; non vendable → indisponible ; suspendu → bloqué', () => {
    expect(decideGate({ ...base, status: 'trial_active', entitled: true })).toMatchObject({ state: 'not_included', canSubscribe: true });
    expect(decideGate({ ...base, status: 'trial_active', entitled: true, playable: 1, locked: 0 }).state).toBe('open');
    expect(decideGate({ ...base, locked: 0 }).state).toBe('unavailable'); // pas de licence/pays : rien à vendre, pas d'essai gâché
    expect(decideGate({ ...base, status: 'suspended', playable: 1 })).toMatchObject({ state: 'suspended', canSubscribe: false });
  });
});
