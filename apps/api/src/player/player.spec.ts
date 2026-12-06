import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { IptvController } from '../iptv/iptv.controller.js';
import { IptvRelayService } from '../iptv/iptv-relay.service.js';
import { SecretBox } from '../iptv/secret-box.js';
import { canGoDirect, rewritePlaylist } from '../iptv/relay.js';
import { FakeDb } from '../tv/testing/fake-db.js';
import { ActivationService } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { ConnectionsService } from './connections.service.js';
import { computePeriod, deviceState, generateActivationCode, normalizeCode, normalizeMac } from './device-rules.js';
import { DeviceService, type DeviceRow } from './device.service.js';
import { classifyUrl, parseM3u } from './m3u.js';
import { PlayerService } from './player.service.js';

const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000ad';
const XUSER = 'cli-user-xyz', XPASS = 'cli-pass-secret';
const DAY = 86_400_000;
const T0 = new Date('2026-12-06T12:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const b64 = (s: string) => Buffer.from(s).toString('base64');

// ───────── Faux fournisseur local : Xtream Codes + M3U + flux (HLS, film avec Range)
let provider: Server; let port = 0;
const hits: string[] = [];
const MOVIE = Buffer.from('0123456789'.repeat(100)); // 1000 octets
beforeAll(async () => {
  provider = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    hits.push(u.pathname);
    const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/player_api.php') {
      if (u.searchParams.get('username') !== XUSER || u.searchParams.get('password') !== XPASS) return json({ user_info: { auth: 0 } });
      switch (u.searchParams.get('action')) {
        case null: return json({ user_info: { auth: 1, status: 'Active', exp_date: '1893456000', max_connections: '2', active_cons: '0' } });
        case 'get_live_categories': return json([{ category_id: '1', category_name: 'Sport' }, { category_id: '2', category_name: 'Actualités' }]);
        case 'get_live_streams': return json([{ stream_id: 101, name: 'Sport 1', category_id: '1', stream_icon: 'http://x/l.png', epg_channel_id: 's1' }, { stream_id: 102, name: 'News 24', category_id: '2' }]);
        case 'get_vod_categories': return json([{ category_id: '10', category_name: 'Films' }]);
        case 'get_vod_streams': return json([{ stream_id: 201, name: 'Film A', category_id: '10', container_extension: 'mkv', rating: '7.5' }]);
        case 'get_series_categories': return json([{ category_id: '20', category_name: 'Séries' }]);
        case 'get_series': return json([{ series_id: 301, name: 'Série X', category_id: '20', cover: 'http://x/c.jpg' }]);
        case 'get_series_info': return json({ info: { name: 'Série X', plot: 'Résumé' }, episodes: { '1': [{ id: '9001', episode_num: 1, title: 'Épisode 1', container_extension: 'mp4', season: 1, info: { duration_secs: 2400 } }] } });
        case 'get_short_epg': return json({ epg_listings: [{ title: b64('Le Match'), description: b64('En direct'), start_timestamp: '1790000000', stop_timestamp: '1790003600' }] });
        default: return json([]);
      }
    }
    if (u.pathname === `/live/${XUSER}/${XPASS}/101.m3u8`) {
      res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
      return void res.end(`#EXTM3U\n#EXTINF:4,\nseg-1.ts\n#EXTINF:4,\nhttps://cdn.example/clean/seg-2.ts\n#EXTINF:4,\nhttps://cdn.example/hls/${XUSER}/${XPASS}/seg-3.ts\n`);
    }
    if (u.pathname === `/movie/${XUSER}/${XPASS}/201.mkv`) {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      if (m) { const a = Number(m[1]), b = m[2] ? Number(m[2]) : MOVIE.length - 1; res.writeHead(206, { 'content-type': 'video/x-matroska', 'content-range': `bytes ${a}-${b}/${MOVIE.length}`, 'content-length': String(b - a + 1) }); return void res.end(MOVIE.subarray(a, b + 1)); }
      res.writeHead(200, { 'content-type': 'video/x-matroska', 'content-length': String(MOVIE.length), 'accept-ranges': 'bytes' }); return void res.end(MOVIE);
    }
    if (u.pathname === '/m3u/list.m3u') {
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' });
      return void res.end(`#EXTM3U url-tvg="http://x/epg.xml"\n#EXTINF:-1 tvg-id="s1" tvg-logo="http://x/l.png" group-title="Sport",Sport M3U\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/101.m3u8\n#EXTINF:-1 group-title="Cinéma",Film M3U\nhttp://127.0.0.1:${port}/movie/${XUSER}/${XPASS}/201.mkv\n#EXTINF:-1 group-title="Cinéma",Rtmp ignoré\nrtmp://x/y\n`);
    }
    if (u.pathname.endsWith('.ts')) { res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': '5' }); return void res.end('VIDEO'); }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  port = (provider.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => provider.close(() => r())));

function fakeRes() {
  const written: Buffer[] = [];
  const r = { code: 200, headers: {} as Record<string, string>, body: undefined as unknown, written,
    status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
    send(b: unknown) { r.body = b; return r; }, end() { return r; }, on() { return r; }, once() { return r; }, emit() { return true; }, removeListener() { return r; }, destroy() {},
    write(b: Buffer) { written.push(Buffer.from(b)); return true; }, writableEnded: false };
  return r;
}
const asRes = (r: unknown) => r as unknown as Response;

describe('règles pures des appareils', () => {
  it('code d’activation lisible et sans caractères ambigus ; recherche tolérante', () => {
    for (let i = 0; i < 50; i++) expect(generateActivationCode()).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(normalizeCode('k7m2 9qxp')).toBe('K7M2-9QXP');
  });
  it('MAC : seules les adresses valides ; les valeurs masquées par Android/iOS ne sont jamais acceptées', () => {
    expect(normalizeMac('aa-bb-cc-dd-ee-ff')).toBe('AA:BB:CC:DD:EE:FF');
    expect(normalizeMac('00:1A:2B:3C:4D:5E')).toBe('00:1A:2B:3C:4D:5E');
    for (const bad of ['02:00:00:00:00:00', '00:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF', 'AA:BB:CC', 'zz:bb:cc:dd:ee:ff', '', null, undefined]) expect(normalizeMac(bad as never)).toBeNull();
  });
  it('durées : mensuel 30 j, trimestriel 90 j, annuel 365 j, personnalisé exige une durée', () => {
    expect(computePeriod('monthly', {}, T0).endsAt.getTime() - T0.getTime()).toBe(30 * DAY);
    expect(computePeriod('quarterly', {}, T0).endsAt.getTime() - T0.getTime()).toBe(90 * DAY);
    expect(computePeriod('yearly', {}, T0).endsAt.getTime() - T0.getTime()).toBe(365 * DAY);
    expect(() => computePeriod('custom', {}, T0)).toThrow();
    expect(() => computePeriod('custom', { endsAt: at(-1) }, T0)).toThrow();
  });
  it('statut calculé à la milliseconde', () => {
    const a = { kind: 'trial' as const, status: 'active' as const, starts_at: T0.toISOString(), ends_at: at(DAY).toISOString() };
    expect(deviceState(null, T0).status).toBe('new');
    expect(deviceState(a, at(DAY - 1))).toEqual({ status: 'trial_active', entitled: true });
    expect(deviceState(a, at(DAY))).toEqual({ status: 'trial_expired', entitled: false });
    expect(deviceState({ ...a, status: 'suspended' }, T0).entitled).toBe(false);
    expect(deviceState({ ...a, status: 'revoked' }, T0).status).toBe('revoked');
    expect(deviceState({ ...a, starts_at: at(DAY).toISOString(), ends_at: at(2 * DAY).toISOString() }, T0).status).toBe('scheduled');
  });
});

describe('lecture M3U', () => {
  it('catégories (group-title), logos, types déduits ; protocoles non http ignorés', () => {
    const r = parseM3u(`#EXTM3U url-tvg="http://epg/x.xml"\n#EXTINF:-1 tvg-id="a" tvg-logo="http://l/a.png" group-title="Sport",Chaîne A\nhttp://h/live/u/p/1.m3u8\n#EXTINF:-1 group-title="Ciné",Film\nhttp://h/movie/u/p/2.mp4\n#EXTINF:-1,Série\nhttp://h/series/u/p/3.mkv\n#EXTINF:-1,Rtmp\nrtmp://h/x\n#EXTINF:-1,Fichier\nfile:///etc/passwd\n`, (u) => u.slice(-6));
    expect(r.entries.map((e) => [e.name, e.group, e.type])).toEqual([['Chaîne A', 'Sport', 'live'], ['Film', 'Ciné', 'movie'], ['Série', 'Sans catégorie', 'series']]);
    expect(r.entries[0]!.logo).toBe('http://l/a.png'); expect(r.epgUrl).toBe('http://epg/x.xml'); expect(r.skipped).toBe(2);
    expect(classifyUrl('http://h/x/film.mkv')).toBe('movie');
  });
});

describe('segments directs : jamais d’identifiant, jamais de clé ni de playlist imbriquée', () => {
  const sec = ['userx', 'passy'];
  it('règles', () => {
    expect(canGoDirect('https://cdn.example/a/seg1.ts', sec, false)).toBe(true);
    expect(canGoDirect('http://cdn.example/a/seg1.ts', sec, false)).toBe(false);   // HTTP clair refusé par défaut
    expect(canGoDirect('http://cdn.example/a/seg1.ts', sec, true)).toBe(true);     // sauf déploiement qui l'autorise
    expect(canGoDirect('https://cdn.example/hls/userx/passy/seg1.ts', sec, false)).toBe(false);
    expect(canGoDirect('https://cdn.example/seg.ts?token=passy', sec, false)).toBe(false);
    expect(canGoDirect('https://cdn.example/sub/index.m3u8', sec, false)).toBe(false);
    expect(canGoDirect('https://u:p@cdn.example/seg.ts', sec, false)).toBe(false);
    expect(canGoDirect('ftp://cdn.example/seg.ts', sec, true)).toBe(false);
  });
  it('seuls les segments sont directs : les attributs URI (clés) restent relayés', () => {
    const out = rewritePlaylist('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://k.example/key.bin"\n#EXTINF:4,\nhttps://cdn.example/s.ts\n', 'https://h/p.m3u8',
      (abs, kind) => (kind === 'media' && canGoDirect(abs, [], false) ? abs : `RELAY(${abs})`));
    expect(out).toContain('URI="RELAY(https://k.example/key.bin)"'); expect(out).toContain('\nhttps://cdn.example/s.ts');
  });
});

describe('activation par appareil (Xtream, M3U, relais)', () => {
  let db: FakeDb; let relay: IptvRelayService; let devices: DeviceService; let connections: ConnectionsService; let activations: ActivationService; let catalog: CatalogService; let player: PlayerService; let ctl: IptvController;
  let n = 0;

  beforeEach(() => {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = SecretBox.generateKey(); process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD', 'IPTV_DIRECT_CLEARTEXT']) delete process.env[k];
    db = new FakeDb().seed('app_settings', [{ key: 'device_trial', value: { enabled: false, days: 1, connection_id: null, bouquet_id: null, ip_daily_cap: 5 } }]);
    db.uniques.device_registry = [{ cols: ['device_id'] }, { cols: ['activation_code'] }, { cols: ['mac_address'] }];
    db.uniques.activation_devices = [{ cols: ['device_uuid'], where: (r) => r.unlinked_at == null }];
    relay = new IptvRelayService(db as never); relay.connRecheckMs = 0;
    devices = new DeviceService(db as never);
    connections = new ConnectionsService(db as never, relay);
    activations = new ActivationService(db as never, devices, connections);
    catalog = new CatalogService(db as never, connections);
    player = new PlayerService(relay, activations, connections, catalog, devices);
    ctl = new IptvController(relay);
  });

  const server = () => `http://127.0.0.1:${port}`;
  const xtream = (over: Record<string, unknown> = {}) => connections.create(ADMIN, { name: 'Fournisseur A', kind: 'xtream', server: server(), username: XUSER, password: XPASS, confirmSourceAuthorized: true, ...over } as never);
  const m3uUrl = () => connections.create(ADMIN, { name: 'Playlist', kind: 'm3u', url: `${server()}/m3u/list.m3u`, confirmSourceAuthorized: true });
  async function newDevice(platform = 'android', ip = '1.2.3.4') {
    n++;
    const r = await devices.register({ deviceId: `device-test-${String(n).padStart(4, '0')}`, platform, name: `Appareil ${n}` }, ip, T0);
    return r;
  }
  const ctx = (platform = 'android') => ({ origin: 'https://api.test', country: 'FR', platform });
  const tokenOf = (url: string) => /\/(?:play|m)\/([^/]+)\//.exec(url)![1]!;

  // ── 1 + 2
  it('1. Test activé depuis l’admin avec le code court, le Device ID ou la MAC', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    const lower = device.activation_code.replace('-', '').toLowerCase();
    expect((await devices.search(lower))[0]?.id).toBe(device.id);          // code court sans tiret, en minuscules
    expect((await devices.search(device.device_id))[0]?.id).toBe(device.id); // Device ID
    await devices.setMac(ADMIN, device.id, 'aa-bb-cc-dd-ee-01');
    expect((await devices.search('AA:BB:CC:DD:EE:01'))[0]?.id).toBe(device.id); // MAC
    await expect(devices.setMac(ADMIN, device.id, '02:00:00:00:00:00')).rejects.toThrow();
    const e = await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'trial', days: 1 }, T0);
    expect(e).toMatchObject({ status: 'trial_active', entitled: true, kind: 'trial' });
    expect(e.endsAt).toBe(at(DAY).toISOString());
    expect((await activations.history(device.id)).map((h) => h.action)).toEqual(expect.arrayContaining(['register', 'activate']));
  });

  it('2. Abonnements mensuel, trimestriel, annuel et durée personnalisée ; une seule activation en cours par appareil', async () => {
    const c = await xtream();
    for (const [kind, days, want] of [['monthly', undefined, 30], ['quarterly', undefined, 90], ['yearly', undefined, 365], ['custom', 10, 10]] as const) {
      const { device } = await newDevice();
      const e = await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind, days }, T0);
      expect(e.status).toBe('subscription_active'); expect(Date.parse(e.endsAt!) - T0.getTime()).toBe(want * DAY);
    }
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly' }, T0);
    await expect(activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'yearly' }, at(DAY))).rejects.toThrow(/déjà une activation/);
  });

  // ── 3
  it('3. Xtream Codes : connexion testée ; identifiants chiffrés, jamais lisibles ni journalisés', async () => {
    const c = await xtream();
    const t = await connections.test(ADMIN, c.id);
    expect(t).toMatchObject({ ok: true, details: { status: 'Active', maxConnections: 2, liveCategories: 2 } });
    const dump = JSON.stringify(db.tables);
    for (const secret of [XPASS, XUSER, `127.0.0.1:${port}/`]) expect(dump).not.toContain(secret);   // ni en base ni dans l'audit
    expect(JSON.stringify(await connections.list())).not.toMatch(/secret_enc|cli-pass|cli-user/);
    expect(c).not.toHaveProperty('secret_enc');
    // mauvais mot de passe : refus clair, sans rappeler les identifiants
    const bad = await xtream({ password: 'mauvais-mdp-123' });
    const r = await connections.test(ADMIN, bad.id);
    expect(r.ok).toBe(false); expect(r.message).toContain('Identifiants refusés'); expect(JSON.stringify(r)).not.toContain('mauvais-mdp-123');
    // sans confirmation « source autorisée » : refus ; secret chiffré lié à la connexion (copie ailleurs refusée)
    await expect(connections.create(ADMIN, { name: 'x', kind: 'xtream', server: server(), username: 'a', password: 'b', confirmSourceAuthorized: false } as never)).rejects.toThrow();
    const enc = String(db.tables.iptv_connections![0]!.secret_enc);
    expect(() => relay.cfg!.box.decrypt(enc, 'autre-contexte')).toThrow();
  });

  // ── 4
  it('4. M3U par URL et par fichier importé : lue, classée, protégée', async () => {
    const byUrl = await m3uUrl();
    const t = await connections.test(ADMIN, byUrl.id);
    expect(t).toMatchObject({ ok: true, details: { items: 2, live: 1, movies: 1, series: 0, ignored: 1 } });
    const file = await connections.create(ADMIN, { name: 'Fichier', kind: 'm3u', content: `#EXTM3U\n#EXTINF:-1 group-title="Sport",Chaîne fichier\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/101.m3u8\n`, confirmSourceAuthorized: true });
    expect((await connections.test(ADMIN, file.id)).details).toMatchObject({ items: 1 });
    expect(JSON.stringify(db.tables)).not.toContain(XPASS);
    await expect(connections.create(ADMIN, { name: 'x', kind: 'm3u', content: 'pas une playlist', confirmSourceAuthorized: true })).rejects.toThrow();
    await expect(connections.create(ADMIN, { name: 'x', kind: 'm3u', url: 'ftp://h/x.m3u', confirmSourceAuthorized: true })).rejects.toThrow();
    const cats = await catalog.categories(byUrl.id, 'live', null);
    expect(cats).toEqual([{ id: 'Sport', name: 'Sport', count: 1 }]);
    const items = await catalog.items(byUrl.id, 'movie', null, {});
    expect(items.items[0]).toMatchObject({ name: 'Film M3U', categoryId: 'Cinéma' });
    expect(JSON.stringify(items)).not.toContain(XPASS);   // l'identifiant d'un élément est opaque : jamais l'URL
  });

  // ── 5
  it('5. Après activation : catégories, chaînes, films, séries et programme TV chargés automatiquement ; bouquets', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly' }, T0);
    const ent = await activations.entitlementFor(device, at(DAY));
    expect(ent.entitled).toBe(true);
    expect((await catalog.categories(ent.connectionId!, 'live', ent.bouquetId)).map((x) => x.name)).toEqual(['Sport', 'Actualités']);
    expect((await catalog.items(ent.connectionId!, 'live', null, {})).total).toBe(2);
    expect((await catalog.items(ent.connectionId!, 'live', null, { q: 'news' })).items.map((i) => i.name)).toEqual(['News 24']);
    expect((await catalog.items(ent.connectionId!, 'movie', null, {})).items[0]).toMatchObject({ name: 'Film A', rating: '7.5' });
    const serie = await catalog.series(ent.connectionId!, '301');
    expect(serie!.seasons[0]!.episodes[0]).toMatchObject({ id: '9001', title: 'Épisode 1', durationSecs: 2400 });
    const epg = await catalog.epg(ent.connectionId!, '101');
    expect(epg).toMatchObject({ available: true, programs: [{ title: 'Le Match', description: 'En direct' }] });
    // Bouquet : seules les catégories choisies sont visibles ; un contenu hors bouquet est introuvable
    db.seed('bouquets', [{ id: 'bq-1', code: 'EAGLE_LITE', name: 'EAGLE_LITE', is_active: true, category_filter: { live: ['Sport'], movie: [], series: [] } }]);
    expect((await catalog.categories(ent.connectionId!, 'live', 'bq-1')).map((x) => x.name)).toEqual(['Sport']);
    expect((await catalog.items(ent.connectionId!, 'live', 'bq-1', {})).items.map((i) => i.name)).toEqual(['Sport 1']);
    expect(await catalog.find(ent.connectionId!, 'live', '102', 'bq-1')).toBeNull();
    const d2 = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: d2.id, connectionId: c.id, bouquetId: 'bq-1', kind: 'monthly' }, T0);
    await expect(player.play(d2, { type: 'live', id: '102' }, ctx(), at(1000))).rejects.toThrow(/bouquet/);
  });

  it('5b. Lecture : URL SPORTORA à jeton (jamais le fournisseur) ; HLS mixte direct/relais ; film en lecture par morceaux', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const live = await player.play(device, { type: 'live', id: '101' }, ctx(), T0);
    expect(live.protocol).toBe('hls'); expect(live.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\/[^/]+\/index\.m3u8$/);
    for (const s of [XPASS, XUSER, '127.0.0.1', 'player_api']) expect(live.playUrl).not.toContain(s);
    // playlist : relative = relayée (HTTP clair) ; HTTPS propre = directe ; HTTPS avec identifiants = relayée
    const pl = fakeRes(); await ctl.play(tokenOf(live.playUrl), asRes(pl));
    const body = String(pl.body);
    expect(pl.code).toBe(200);
    expect(body).toContain('https://cdn.example/clean/seg-2.ts');         // segment propre : directement chez le fournisseur
    expect(body).not.toContain('seg-1.ts'); expect(body).not.toContain('seg-3.ts');   // les autres passent par SPORTORA
    expect(body).not.toContain(XPASS); expect(body).not.toContain(XUSER); expect(body).not.toContain('127.0.0.1');
    // le segment relayé se lit via son blob chiffré
    const blob = /seg\/[^/]+\/(\S+)/.exec(body)![1]!;
    const seg = fakeRes(); await ctl.seg(tokenOf(live.playUrl), blob, undefined, asRes(seg)); await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(seg.written).toString()).toBe('VIDEO');
    // plateforme web ou livraison « relay » : tout est relayé
    const web = await player.play(device, { type: 'live', id: '101' }, ctx('web'), T0);
    const wp = fakeRes(); await ctl.play(tokenOf(web.playUrl), asRes(wp)); expect(String(wp.body)).not.toContain('cdn.example');
    // film : lecture par morceaux (Range) relayée telle quelle
    const movie = await player.play(device, { type: 'movie', id: '201' }, ctx(), T0);
    expect(movie.protocol).toBe('progressive'); expect(movie.playUrl).toMatch(/\/v1\/iptv\/m\/[^/]+\/video\.mkv$/);
    const full = fakeRes(); await ctl.media(tokenOf(movie.playUrl), undefined, asRes(full)); await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(full.written).length).toBe(1000);
    const part = fakeRes(); await ctl.media(tokenOf(movie.playUrl), 'bytes=100-199', asRes(part)); await new Promise((r) => setTimeout(r, 150));
    expect(part.code).toBe(206); expect(part.headers['content-range']).toBe('bytes 100-199/1000'); expect(Buffer.concat(part.written).toString()).toBe(MOVIE.subarray(100, 200).toString());
    // épisode de série
    const ep = await player.play(device, { type: 'episode', id: '9001', seriesId: '301' }, ctx(), T0);
    expect(ep.playUrl).toMatch(/\/m\/[^/]+\/video\.mp4$/);
  });

  it('5c. M3U : lue et relayée en entier (identifiants dans l’URL) ; jamais de segment direct', async () => {
    const c = await m3uUrl();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    const live = (await catalog.items(c.id, 'live', null, {})).items[0]!;
    const p = await player.play(device, { type: 'live', id: live.id }, ctx(), T0);
    const pl = fakeRes(); await ctl.play(tokenOf(p.playUrl), asRes(pl));
    expect(pl.code).toBe(200); expect(String(pl.body)).not.toContain('cdn.example'); expect(String(pl.body)).not.toContain(XPASS);
    const mv = (await catalog.items(c.id, 'movie', null, {})).items[0]!;
    const m = await player.play(device, { type: 'movie', id: mv.id }, ctx(), T0);
    expect(m.playUrl).not.toContain(XPASS);
    const full = fakeRes(); await ctl.media(tokenOf(m.playUrl), undefined, asRes(full)); await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(full.written).length).toBe(1000);
  });

  // ── 6
  it('6. Prolongation et renouvellement : dates mises à jour, droits rétablis, lecture immédiate', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    const e0 = await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly' }, T0);
    const id = e0.activation!.id;
    const ext = await activations.extend(ADMIN, id, { days: 10 }, at(5 * DAY));        // prolonger : à partir de la fin actuelle, aucun jour perdu
    expect(ext.ends_at).toBe(at(40 * DAY).toISOString());
    expect((await activations.entitlementFor(device, at(35 * DAY))).entitled).toBe(true);
    expect((await activations.entitlementFor(device, at(41 * DAY))).status).toBe('subscription_expired');
    const ren = await activations.renew(ADMIN, id, { kind: 'quarterly' }, at(41 * DAY)); // renouveler après expiration : nouvelle période à partir de maintenant
    expect(ren.ends_at).toBe(at(41 * DAY + 90 * DAY).toISOString());
    expect((await activations.entitlementFor(device, at(42 * DAY))).entitled).toBe(true);
    const p = await player.play(device, { type: 'live', id: '101' }, ctx(), at(42 * DAY));   // lecture immédiate
    expect(p.playUrl).toContain('/index.m3u8');
    expect((await activations.activationHistory(id)).map((h) => h.action)).toEqual(expect.arrayContaining(['activate', 'extend', 'renew']));
  });

  // ── 7
  it('7. Expiration automatique : accès coupé à l’instant exact, données de l’appareil conservées', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    const e = await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'trial', days: 1 }, T0);
    expect((await activations.entitlementFor(device, at(DAY - 1))).entitled).toBe(true);
    const gone = await activations.entitlementFor(device, at(DAY));
    expect(gone).toMatchObject({ status: 'trial_expired', entitled: false, connectionId: null });
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), at(DAY))).rejects.toMatchObject({ response: { reason: 'no_access', status: 'trial_expired' } });
    expect(await devices.byId(device.id)).not.toBeNull(); expect(e.activation).not.toBeNull();   // appareil et historique conservés
  });

  it('7b. Un jeton déjà émis cesse de fonctionner dès que l’activation prend fin (flux direct compris)', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'custom', startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1200) });
    const live = await player.play(device, { type: 'live', id: '101' }, ctx(), new Date());
    const ok = fakeRes(); await ctl.play(tokenOf(live.playUrl), asRes(ok)); expect(ok.code).toBe(200);
    await new Promise((r) => setTimeout(r, 1400));
    await expect(ctl.play(tokenOf(live.playUrl), asRes(fakeRes()))).rejects.toThrow();     // 404 : l'URL conservée ne sert plus
    await expect(player.play(device, { type: 'movie', id: '201' }, ctx(), new Date())).rejects.toMatchObject({ response: { reason: 'no_access' } });
  });

  // ── 8
  it('8. Suspension puis réactivation : accès coupé tout de suite, rétabli à la réactivation', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    const e = await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    const id = e.activation!.id;
    const live = await player.play(device, { type: 'live', id: '101' }, ctx(), T0);
    await activations.suspend(ADMIN, id, 'impayé', T0);
    expect((await activations.entitlementFor(device, T0)).status).toBe('suspended');
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toThrow();
    await expect(ctl.play(tokenOf(live.playUrl), asRes(fakeRes()))).rejects.toThrow();   // même avec un jeton encore valide
    await expect(activations.suspend(ADMIN, id, undefined, T0)).rejects.toThrow();
    await activations.reactivate(ADMIN, id, T0);
    expect((await activations.entitlementFor(device, T0)).entitled).toBe(true);
    const again = fakeRes(); await ctl.play(tokenOf(live.playUrl), asRes(again)); expect(again.code).toBe(200);
    await activations.revoke(ADMIN, id, 'fin de contrat', T0);
    expect((await activations.entitlementFor(device, T0)).status).toBe('new');             // révoquée : l'appareil est libre
  });

  // ── 9
  it('9. Transfert vers un nouvel appareil : l’ancien perd l’accès, le nouveau l’obtient, tout est historisé', async () => {
    const c = await xtream();
    const a = (await newDevice()).device, b = (await newDevice()).device;
    const e = await activations.activate(ADMIN, { deviceUuid: a.id, connectionId: c.id, kind: 'monthly' }, T0);
    await activations.transfer(ADMIN, e.activation!.id, a.id, b.id, at(DAY));
    expect((await activations.entitlementFor(a, at(DAY))).entitled).toBe(false);
    expect((await activations.entitlementFor(b, at(DAY))).entitled).toBe(true);
    expect((await activations.entitlementFor(b, at(DAY))).endsAt).toBe(e.endsAt);   // mêmes dates, même connexion
    await expect(activations.transfer(ADMIN, e.activation!.id, a.id, b.id)).rejects.toThrow();       // a n'est plus rattaché
    expect((await activations.history(b.id)).some((h) => h.action === 'transfer')).toBe(true);
    // le nouvel appareil ne doit pas déjà avoir une activation en cours
    const d = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: d.id, connectionId: c.id, kind: 'monthly' }, T0);
    await expect(activations.transfer(ADMIN, e.activation!.id, b.id, d.id, at(DAY))).rejects.toThrow(/déjà une activation/);
  });

  // ── 10
  it('10. Appareil non autorisé refusé : clé fausse, absente, appareil inconnu, sans activation, bloqué', async () => {
    const c = await xtream();
    const { device, secret } = await newDevice();
    const h = (id: string, s?: string) => ({ 'x-device-id': id, ...(s ? { 'x-device-secret': s } : {}) });
    expect((await devices.authenticate(h(device.device_id, secret)))?.id).toBe(device.id);
    for (const bad of [h(device.device_id, 'x'.repeat(43)), h(device.device_id), h('device-inconnu-01', secret), {}]) expect(await devices.authenticate(bad)).toBeNull();
    await expect(devices.require(h(device.device_id, 'faux'.repeat(10)))).rejects.toMatchObject({ status: 401 });
    expect(JSON.stringify(db.tables.device_registry)).not.toContain(secret);                // seule l'empreinte de la clé est conservée
    // sans activation : aucune lecture, aucun catalogue
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toMatchObject({ response: { reason: 'no_access', status: 'new' } });
    // bloqué : plus rien même avec une activation
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    await devices.setBlocked(ADMIN, device.id, true);
    const blocked = (await devices.byId(device.id))!;
    expect((await activations.entitlementFor(blocked, T0)).status).toBe('blocked');
    await expect(player.play(blocked, { type: 'live', id: '101' }, ctx(), T0)).rejects.toThrow();
    // un appareil ne peut pas lire le contenu d'un autre : jeton lié à son appareil
    const other = (await newDevice()).device;
    const t = tokenOf((await (async () => { await devices.setBlocked(ADMIN, device.id, false); return player.play(device, { type: 'live', id: '101' }, ctx(), T0); })()).playUrl);
    const claims = relay.verify(t); expect(claims.ok && claims.claims.sub).toBe(`dev:${device.id}`);
    expect((await activations.entitlementFor(other, T0)).entitled).toBe(false);
    // enregistrement : un Device ID déjà connu ne peut pas être repris
    await expect(devices.register({ deviceId: device.device_id }, null)).rejects.toMatchObject({ response: { code: 'device_exists' } });
  });

  // ── essai automatique et limites
  it('Test gratuit en un clic : une seule fois par appareil, plafond par réseau, jamais après un abonnement', async () => {
    const c = await xtream();
    const a = (await newDevice()).device;
    expect((await activations.startTrial(a, null, T0)).denied?.reason).toBe('disabled');
    await expect(activations.saveTrialSettings(ADMIN, { enabled: true, days: 1, connectionId: null, bouquetId: null })).rejects.toThrow();   // connexion obligatoire
    await activations.saveTrialSettings(ADMIN, { enabled: true, days: 2, connectionId: c.id, bouquetId: null, ipDailyCap: 2 });
    expect(await activations.trialOffer()).toEqual({ offered: true, days: 2 });
    const t = await activations.startTrial(a, '9.9.9.9', T0);
    expect(t.started).toBe(true); expect(t.entitlement).toMatchObject({ status: 'trial_active', startsAt: T0.toISOString(), endsAt: at(2 * DAY).toISOString() });
    expect(JSON.stringify(db.tables.device_activations)).not.toContain('9.9.9.9');        // adresse IP jamais en clair
    expect((await activations.startTrial(a, '9.9.9.9', at(1000))).started).toBe(false);   // déjà actif : rien n'est recréé
    expect(db.tables.device_activations).toHaveLength(1);
    const later = await activations.startTrial(a, '9.9.9.9', at(3 * DAY));
    expect(later.denied?.reason).toBe('already_had_trial'); expect(later.entitlement.status).toBe('trial_expired');
    const b = (await newDevice()).device, d = (await newDevice()).device;
    expect((await activations.startTrial(b, '9.9.9.9', at(10))).started).toBe(true);
    expect((await activations.startTrial(d, '9.9.9.9', at(20))).denied?.reason).toBe('ip_limit');   // plafond souple atteint
    expect((await activations.startTrial(d, '8.8.4.4', at(20))).started).toBe(true);
    const sub = (await newDevice()).device;   // appareil ayant eu un abonnement : pas d'essai
    const e = await activations.activate(ADMIN, { deviceUuid: sub.id, connectionId: c.id, kind: 'monthly' }, T0);
    expect((await activations.startTrial(sub, null, at(60 * DAY))).denied?.reason).toBe('not_new');
    expect(e.status).toBe('subscription_active');
    await activations.saveTrialSettings(ADMIN, { enabled: false, days: 2, connectionId: c.id, bouquetId: null });
    expect(await activations.trialOffer()).toMatchObject({ offered: false });
  });

  it('Limite d’appareils par abonnement, rattachement et détachement', async () => {
    const c = await xtream();
    const [a, b, d] = [(await newDevice()).device, (await newDevice()).device, (await newDevice()).device];
    const e = await activations.activate(ADMIN, { deviceUuid: a.id, connectionId: c.id, kind: 'monthly', maxDevices: 2 }, T0);
    await activations.link(ADMIN, e.activation!.id, b.id, T0);
    expect((await activations.entitlementFor(b, T0)).entitled).toBe(true);
    await expect(activations.link(ADMIN, e.activation!.id, d.id, T0)).rejects.toThrow(/Limite de 2/);
    await activations.unlink(ADMIN, e.activation!.id, b.id, T0);
    expect((await activations.entitlementFor(b, T0)).entitled).toBe(false);
    await activations.link(ADMIN, e.activation!.id, d.id, T0);
    await expect(activations.link(ADMIN, e.activation!.id, a.id, T0)).rejects.toThrow();      // déjà rattaché
  });

  it('Restrictions FACULTATIVES du fournisseur : sans liste aucune restriction ; avec liste, elles s’appliquent ; connexion désactivée = coupée', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    expect((await player.play(device, { type: 'live', id: '101' }, { ...ctx(), country: null }, T0)).playUrl).toContain('/play/');   // aucune licence ni pays exigés
    await connections.update(ADMIN, c.id, { allowedCountries: ['SN'] });
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toMatchObject({ response: { reason: 'territory' } });
    await connections.update(ADMIN, c.id, { allowedCountries: [], blockedCountries: ['FR'] });
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toThrow();
    await connections.update(ADMIN, c.id, { blockedCountries: [] });
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), T0)).playUrl).toContain('/play/');
    await connections.update(ADMIN, c.id, { isActive: false });
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toMatchObject({ response: { reason: 'connection_off' } });
    await expect(connections.remove(ADMIN, c.id)).rejects.toThrow(/utilisée/);    // jamais de suppression d'une connexion en service
  });

  it('Contenu hors bouquet ou identifiant forgé : refusé ; accès jamais élargi par le client', async () => {
    const c = await xtream();
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    await expect(player.play(device, { type: 'live', id: '999' }, ctx(), T0)).rejects.toThrow();
    await expect(player.play(device, { type: 'live', id: '../../etc' } as never, ctx(), T0)).rejects.toThrow();
    await expect(player.play(device, { type: 'episode', id: '9001', seriesId: '777' }, ctx(), T0)).rejects.toThrow();
    const forged = relay.mintToken({ sub: 'dev:autre', ch: 'cn:x', cn: c.id, it: 'live:101' });
    await expect(ctl.play(forged, asRes(fakeRes()))).rejects.toThrow();
  });
});
