import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { evaluateChannel, type ChannelRow } from '../iptv/channel-access.js';
import { IptvRelayService } from '../iptv/iptv-relay.service.js';
import { SecretBox } from '../iptv/secret-box.js';
import { playbackErrorBody } from './tv.controller.js';
import { FakeDb } from './testing/fake-db.js';
import { TvService, type Viewer } from './tv.service.js';

const KEY = SecretBox.generateKey();
const NOW = new Date('2026-12-06T12:00:00Z');
const iso = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();

const right = (over: Record<string, unknown> = {}) => ({ source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-1', ...over });
const source = (id: string, priority: number, over: Record<string, unknown> = {}) => ({ id, kind: 'url', protocol: 'hls', priority, is_active: true, requires_plan: null, drm_scheme: null, url: `https://provider.secret/${id}.m3u8`, ...over });
const chan = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, external_id: id, is_active: true, is_demo: false, requires_plan: 'monthly', logo_url: null, country: 'FR', languages: ['fr'], category: 'football', description: null,
  sources: [source(`${id}-s1`, 1), source(`${id}-s2`, 2)], rights: [right()], ...over,
});

const FREE: Viewer = { userId: null, country: 'FR', tier: 'free' };
const USER: Viewer = { userId: 'u1', country: 'FR', tier: 'free' };
const PREMIUM: Viewer = { userId: 'u2', country: 'FR', tier: 'yearly', hasSub: true, subMaxDevices: 2 };
const DEV = 'dev-12345678-aaaa';
const ctx = { origin: 'https://api.test', platform: 'android', deviceId: DEV };

describe('contrat des diagnostics de lecture', () => {
  it('n’accepte que des codes fermés et diagnostiques', () => {
    expect(playbackErrorBody.safeParse({ code: 'http_456' }).success).toBe(true);
    expect(playbackErrorBody.safeParse({ code: 'synthetic-playback-token' }).success).toBe(false);
  });
});

describe('évaluation d’une chaîne (moteur de droits)', () => {
  const base = (o: Partial<ChannelRow> = {}): ChannelRow => ({ ...(chan('c', 'C') as unknown as ChannelRow), ...o });
  const ev = (c: ChannelRow, country: string | null = 'FR', tier: 'free' | 'yearly' = 'yearly', demo = false) => evaluateChannel(c, country, tier, NOW, demo);
  it('licence valide + Premium → lisible, sources par priorité', () => {
    const a = ev(base({ sources: [source('b', 2), source('a', 1)] as never })); expect(a.state).toBe('available');
    if (a.state === 'available') expect(a.sources.map((s) => s.id)).toEqual(['a', 'b']);
  });
  it('sans droit / référence vide → refus no_license', () => {
    expect(ev(base({ rights: [] }))).toEqual({ state: 'denied', reason: 'no_license' });
    expect(ev(base({ rights: [right({ license_reference: '  ' })] as never }))).toEqual({ state: 'denied', reason: 'no_license' });
  });
  it('licence expirée / pas encore ouverte → expired', () => {
    expect(ev(base({ rights: [right({ valid_until: '2026-01-01T00:00:00Z' })] as never }))).toEqual({ state: 'denied', reason: 'expired' });
    expect(ev(base({ rights: [right({ valid_from: '2027-01-01T00:00:00Z' })] as never }))).toEqual({ state: 'denied', reason: 'expired' });
  });
  it('pays bloqué, non listé ou inconnu → territory', () => {
    expect(ev(base({ rights: [right({ blocked_countries: ['FR'] })] as never }))).toEqual({ state: 'denied', reason: 'territory' });
    expect(ev(base({ rights: [right({ allowed_countries: ['SN'] })] as never }))).toEqual({ state: 'denied', reason: 'territory' });
    expect(ev(base(), null).state).toBe('denied');
  });
  it('sans abonnement suffisant → locked (pas de lecture)', () => expect(ev(base(), 'FR', 'free')).toEqual({ state: 'locked' }));
  it('chaîne gratuite licenciée → lisible sans abonnement', () => expect(ev(base({ requires_plan: 'free' }), 'FR', 'free').state).toBe('available'));
  it('chaîne ou sources inactives, sans source → refus', () => {
    expect(ev(base({ is_active: false }))).toEqual({ state: 'denied', reason: 'inactive' });
    expect(ev(base({ sources: [] }))).toEqual({ state: 'denied', reason: 'no_source' });
    expect(ev(base({ sources: [source('a', 1, { is_active: false })] as never }))).toEqual({ state: 'denied', reason: 'inactive' });
  });
  it('démonstration : jamais servie sans autorisation explicite du mode développement', () => {
    expect(ev(base({ is_demo: true }))).toEqual({ state: 'denied', reason: 'demo' });
    expect(ev(base({ is_demo: true }), 'FR', 'yearly', true).state).toBe('available');
    expect(ev(base({ is_demo: true, rights: [] }), 'FR', 'yearly', true).state).toBe('denied'); // même en démo : pas de licence = pas de lecture
  });
  it('droit propre à une source : ne couvre pas les autres', () => {
    const a = ev(base({ rights: [right({ source_id: 'c-s2' })] as never }));
    expect(a.state).toBe('available'); if (a.state === 'available') expect(a.sources.map((s) => s.id)).toEqual(['c-s2']);
  });
});

describe('module Chaînes TV', () => {
  let db: FakeDb; let tv: TvService; let relay: IptvRelayService; const authorizeDevice = vi.fn();

  // L'horloge réelle est figée sur NOW : sans cela, les fenêtres « en direct » dépendent de l'heure d'exécution.
  afterEach(() => { vi.useRealTimers(); });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.ALLOW_DEMO_CHANNELS = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    authorizeDevice.mockReset();
    db = new FakeDb()
      .seed('iptv_channels', [
        chan('alpha', 'Alpha Sports'),
        chan('beta', 'Bêta TV', { country: 'SN', languages: ['fr', 'wo'], category: 'sport', requires_plan: 'free', rights: [right({ license_reference: 'REF-B', allowed_countries: ['FR', 'SN'] })] }),
        chan('gamma', 'Gamma (sans licence)', { rights: [] }),
        chan('delta', 'Delta (expirée)', { rights: [right({ valid_until: '2020-01-01T00:00:00Z' })] }),
        chan('sn', 'Sénégal Only', { country: 'SN', requires_plan: 'free', rights: [right({ allowed_countries: ['SN'] })] }),
        chan('epsilon', 'Épsilon Démo', { is_demo: true }),
        chan('off', 'Zeta désactivée', { is_active: false }),
      ])
      .seed('live_channels', [{ id: 'free-1', name: 'Stadium Free', country: 'US', languages: ['en'], logo_url: null, stream_url: 'https://free.example/live.m3u8', protocol: 'hls', is_active: true }])
      .seed('profiles', [{ id: 'u1' }, { id: 'u2' }]);
    const m = (id: string, status: string, h: number) => ({ id, starts_at: iso(h), status, home_score: 1, away_score: 0, competition: { id: 'k1', name: 'Ligue Test' }, home: { id: 't1', name: 'Dakar FC' }, away: { id: 't2', name: 'Thiès FC' } });
    db.seed('iptv_match_channels', [
      { channel_id: 'alpha', match_id: 'm-live', starts_at: null, ends_at: null, countries: [], status: 'scheduled', match: m('m-live', 'live', -1) },
      { channel_id: 'alpha', match_id: 'm-next', starts_at: null, ends_at: null, countries: [], status: 'scheduled', match: m('m-next', 'scheduled', 5) },
      { channel_id: 'alpha', match_id: 'm-past', starts_at: null, ends_at: null, countries: [], status: 'scheduled', match: m('m-past', 'finished', -48) },
      { channel_id: 'alpha', match_id: 'm-sn', starts_at: null, ends_at: null, countries: ['SN'], status: 'scheduled', match: m('m-sn', 'scheduled', 6) },
      { channel_id: 'beta', match_id: 'm-live', starts_at: null, ends_at: null, countries: [], status: 'scheduled', match: m('m-live', 'live', -1) },
      { channel_id: 'alpha', match_id: 'm-cancel', starts_at: null, ends_at: null, countries: [], status: 'cancelled', match: m('m-cancel', 'scheduled', 4) },
    ]);
    relay = new IptvRelayService(db as never);
    tv = new TvService(db as never, relay, { authorizeDevice } as never);
  });

  // 1. recherche
  it('1. recherche par nom (sans accents ni casse), pays, langue, catégorie', async () => {
    expect((await tv.catalogue(FREE, { q: 'alpha' })).map((c) => c.id)).toEqual(['alpha']);
    expect((await tv.catalogue(FREE, { q: 'BETA' })).map((c) => c.id)).toEqual(['beta']);          // « Bêta » trouvée sans accent
    expect((await tv.catalogue(FREE, { country: 'sn' })).map((c) => c.id)).toEqual(['beta']);                       // « Sénégal Only » est réservée au Sénégal : invisible depuis la France
    expect((await tv.catalogue({ ...FREE, country: 'SN' }, { country: 'sn' })).map((c) => c.id).sort()).toEqual(['beta', 'sn']);
    expect((await tv.catalogue(FREE, { language: 'wo' })).map((c) => c.id)).toEqual(['beta']);
    expect((await tv.catalogue(FREE, { category: 'sport' })).map((c) => c.id)).toEqual(['beta', 'free-1']);
  });
  it('catalogue : une chaîne sans licence, expirée, désactivée, hors pays ou de démonstration (production) n’apparaît jamais', async () => {
    const ids = (await tv.catalogue(PREMIUM)).map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(['alpha', 'beta', 'free-1']));
    for (const hidden of ['gamma', 'delta', 'off', 'sn']) expect(ids).not.toContain(hidden);
    process.env.NODE_ENV = 'production';
    try { const prod = new TvService(db as never, new IptvRelayService(db as never), {} as never); expect((await prod.catalogue(PREMIUM)).map((c) => c.id)).not.toContain('epsilon'); }
    finally { process.env.NODE_ENV = 'test'; }
    expect(ids).toContain('epsilon'); // en développement avec ALLOW_DEMO_CHANNELS : visible, jamais en production
  });
  it('catalogue : accès « locked » pour un visiteur sans abonnement, « available » pour un abonné', async () => {
    expect((await tv.catalogue(FREE)).find((c) => c.id === 'alpha')!.access).toBe('locked');
    expect((await tv.catalogue(PREMIUM)).find((c) => c.id === 'alpha')!.access).toBe('available');
    expect((await tv.catalogue(FREE)).find((c) => c.id === 'beta')!.access).toBe('available');
  });
  it('catalogue : « en direct » dérivé de la programmation, filtrable', async () => {
    const live = await tv.catalogue(PREMIUM, { liveOnly: true });
    expect(live.map((c) => c.id)).toEqual(expect.arrayContaining(['alpha', 'beta']));
    expect(live.find((c) => c.id === 'epsilon')).toBeUndefined();
  });

  // 2. matchs d'une chaîne
  it('2. page chaîne : matchs en cours, à venir, passés ; matchs réservés à un autre pays et annulés exclus', async () => {
    const p = await tv.channelPage('alpha', PREMIUM);
    expect(p.schedule.now.map((s) => s.matchId)).toEqual(['m-live']);
    expect(p.schedule.upcoming.map((s) => s.matchId)).toEqual(['m-next']);
    expect(p.schedule.past.map((s) => s.matchId)).toEqual(['m-past']);
    const all = [...p.schedule.now, ...p.schedule.upcoming, ...p.schedule.past].map((s) => s.matchId);
    expect(all).not.toContain('m-sn'); expect(all).not.toContain('m-cancel');
    expect(p.schedule.now[0]!.competition).toMatchObject({ name: 'Ligue Test' });
  });
  it('page d’une chaîne non autorisée : motif seulement, aucun détail', async () => {
    const p = await tv.channelPage('gamma', PREMIUM);
    expect(p.access).toMatchObject({ state: 'denied', reason: 'no_license' }); expect(p.schedule.upcoming).toEqual([]);
  });

  // 3. un match sur plusieurs chaînes
  it('3. un match diffusé sur plusieurs chaînes les liste toutes, avec l’accès du visiteur', async () => {
    const r = await tv.matchChannels('m-live', PREMIUM);
    expect(r.map((c) => c.channelId).sort()).toEqual(['alpha', 'beta']);
    const free = await tv.matchChannels('m-live', FREE);
    expect(free.find((c) => c.channelId === 'alpha')!.access).toBe('locked');
    expect(free.find((c) => c.channelId === 'beta')!.access).toBe('available');
  });

  // 4/6. lecture et bascule
  it('4. lecture : sources par priorité, adresses Sportora à jeton, jamais l’URL du fournisseur', async () => {
    const r = await tv.play('alpha', PREMIUM, ctx);
    expect(r.sources.map((s) => s.priority)).toEqual([1, 2]);
    const json = JSON.stringify(r);
    expect(json).not.toContain('provider.secret'); expect(json).toContain('/v1/iptv/play/');
    expect(authorizeDevice).toHaveBeenCalledOnce();
  });
  it('6. bascule : une source désactivée disparaît, la suivante est proposée', async () => {
    (db.tables.iptv_channels!.find((c) => c.id === 'alpha')!.sources as { id: string; is_active: boolean }[])[0]!.is_active = false;
    const r = await tv.play('alpha', PREMIUM, ctx);
    expect(r.sources.map((s) => s.id)).toEqual(['alpha-s2']);
  });
  it('chaîne gratuite officielle : lue sans compte', async () => {
    const r = await tv.play('free-1', FREE, { origin: 'https://api.test' });
    expect(r.sources[0]).toMatchObject({ url: 'https://free.example/live.m3u8' });
  });

  // 7/8/9. refus
  it('7. droits expirés → refus 403 expliqué et journalisé', async () => {
    await expect(tv.play('delta', PREMIUM, ctx)).rejects.toMatchObject({ response: { reason: 'expired' } });
    expect(db.tables.playback_errors!.at(-1)).toMatchObject({ code: 'denied:expired', channel_id: 'delta' });
  });
  it('8. pays non autorisé → refus territory', async () => {
    await expect(tv.play('sn', PREMIUM, ctx)).rejects.toMatchObject({ response: { reason: 'territory' } });
    const sn: Viewer = { ...PREMIUM, country: 'SN' };
    await expect(tv.play('sn', sn, ctx)).resolves.toBeTruthy();
  });
  it('9. sans abonnement requis → refus plan (visiteur et connecté), sans démarrer de flux', async () => {
    await expect(tv.play('alpha', FREE, ctx)).rejects.toMatchObject({ response: { reason: 'plan', loggedIn: false } });
    await expect(tv.play('alpha', USER, ctx)).rejects.toMatchObject({ response: { reason: 'plan', loggedIn: true } });
  });
  it('sans licence → refus no_license ; démonstration jamais lisible en production', async () => {
    await expect(tv.play('gamma', PREMIUM, ctx)).rejects.toMatchObject({ response: { reason: 'no_license' } });
    process.env.NODE_ENV = 'production';
    try { const prod = new TvService(db as never, new IptvRelayService(db as never), {} as never); await expect(prod.play('epsilon', PREMIUM, ctx)).rejects.toMatchObject({ response: { reason: 'demo' } }); }
    finally { process.env.NODE_ENV = 'test'; }
  });
  it('abonné sans identifiant d’appareil → refusé ; appareil limité par l’offre', async () => {
    await expect(tv.play('alpha', PREMIUM, { ...ctx, deviceId: null })).rejects.toThrow(/appareil/i);
    await tv.play('alpha', PREMIUM, ctx);
    expect(authorizeDevice).toHaveBeenCalledWith('u2', DEV, 'android', 2);
  });

  // flux de match
  it('flux du match : chaînes programmées, abonné = lisible, non abonné = verrouillé sans URL', async () => {
    const p = await tv.matchPlayables('m-live', { userId: 'u2', country: 'FR', tier: 'yearly' }, 'https://api.test');
    expect(p.sources.length).toBe(4); expect(p.needsDevice).toBe(true); expect(JSON.stringify(p)).not.toContain('provider.secret');
    const f = await tv.matchPlayables('m-live', { userId: null, country: 'FR', tier: 'free' }, 'https://api.test');
    expect(f.locked).toEqual(['tv:alpha']); expect(f.sources.every((s) => s.label === 'Bêta TV')).toBe(true);
  });

  // favoris, historique, erreurs
  it('favoris, historique et journal d’erreurs (texte expurgé)', async () => {
    await expect(tv.setFavorite(FREE, 'alpha', true)).rejects.toThrow();
    await tv.setFavorite(USER, 'beta', true);
    expect((await tv.catalogue(USER, { favoritesOnly: true })).map((c) => c.id)).toEqual(['beta']);
    await tv.setFavorite(USER, 'beta', false);
    expect(await tv.catalogue(USER, { favoritesOnly: true })).toEqual([]);
    await expect(tv.setFavorite(USER, '00000000-0000-4000-8000-000000000000', true)).rejects.toThrow();

    await tv.play('beta', USER, ctx); await tv.play('beta', USER, ctx);
    const h = await tv.history(USER);
    expect(h[0]).toMatchObject({ id: 'beta', plays: 2 });

    await tv.logError(USER, { channelId: 'beta', code: 'client:network', message: 'HTTP 456 https://api.test/v1/iptv/play/header.payload.signature/index.m3u8?access_token=access-secret&quality=hd; Xtream https://x.y/live/xtream-user-secret/xtream-password-secret/1.m3u8?password=query-password-secret failed' });
    const last = db.tables.playback_errors!.at(-1)!;
    for (const leak of ['header.payload.signature', 'access-secret', 'xtream-user-secret', 'xtream-password-secret', 'query-password-secret']) expect(String(last.message)).not.toContain(leak);
    expect(last.code).toBe('client:network'); expect(String(last.message)).toContain('HTTP 456'); expect(String(last.message)).toContain('quality=hd');
  });
});
