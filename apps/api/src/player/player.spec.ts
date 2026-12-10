import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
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
import { DeviceController } from './device.controller.js';
import { DeviceService, type DeviceRow } from './device.service.js';
import { PlayerController } from './player.controller.js';
import { classifyUrl, parseM3u } from './m3u.js';
import { OffersService } from './offers.service.js';
import { ExternalService } from './external.service.js';
import { PanelService } from './panel.service.js';
import { PanelTrialService } from './panel-trial.service.js';
import { PlayerService } from './player.service.js';
import { PurchaseService } from './purchase.service.js';

const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000ad';
const XUSER = 'cli-user-xyz', XPASS = 'cli-pass-secret';
const DAY = 86_400_000;
const T0 = new Date('2026-12-06T12:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const b64 = (s: string) => Buffer.from(s).toString('base64');

// ───────── Faux fournisseur local : Xtream Codes + M3U + flux (HLS, film avec Range)
let provider: Server; let port = 0;
const hits: string[] = [];
let m3uHits = 0;
// Faux panel revendeur (API développeur) : enregistre les créations de ligne ; mode ok | refuse | down
const panelCalls: URLSearchParams[] = []; let panelMode: 'ok' | 'refuse' | 'down' = 'ok';
const MOVIE = Buffer.from('0123456789'.repeat(100)); // 1000 octets
beforeAll(async () => {
  provider = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    hits.push(u.pathname);
    const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/panel/dev_api.php') {
      if (u.searchParams.get('api_key') !== 'test-key') return json([{ status: false, message: 'Invalid API key' }]);
      if (panelMode === 'down') { res.writeHead(503); return void res.end('down'); }
      const act = `${u.searchParams.get('action')}/${u.searchParams.get('type')}`;
      if (act === 'packages/list') return json([{ id: '101', name: 'EAGLE_24HOURS', credits: '0', duration: '24', duration_in: 'hours', connections: '1' }, { id: '109', name: 'EAGLE_1 Month', credits: '1', duration: '1', duration_in: 'months', connections: '1' }]);
      if (act === 'templates/list') return json([{ status: true, id: '1028', title: 'EAGLE_LITE' }]);
      if (act === 'user/create') {
        panelCalls.push(u.searchParams);
        if (panelMode === 'refuse') return json({ status: false, message: 'Not enough credits' });
        return json({ status: true, message: 'Ajout de ligne réussi', username: XUSER, password: XPASS, url: `http://127.0.0.1:${port}/get.php?username=${XUSER}&password=${XPASS}&type=m3u_plus` });
      }
      return json({ status: false, message: 'unknown' });
    }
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
    if (u.pathname === '/m3u/forbidden.m3u') { res.writeHead(403); return void res.end('Forbidden'); }
    if (u.pathname === '/m3u/list.m3u') {
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' });
      return void res.end(`#EXTM3U url-tvg="http://x/epg.xml"\n#EXTINF:-1 tvg-id="s1" tvg-logo="http://x/l.png" group-title="Sport",Sport M3U\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/101.m3u8\n#EXTINF:-1 group-title="Cinéma",Film M3U\nhttp://127.0.0.1:${port}/movie/${XUSER}/${XPASS}/201.mkv\n#EXTINF:-1 group-title="Cinéma",Rtmp ignoré\nrtmp://x/y\n`);
    }
    if (u.pathname === '/m3u/epg.m3u') {   // playlist avec guide XMLTV (compressé) annoncé ; une chaîne sans tvg-id, une avec un guide inconnu
      m3uHits++;
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl' });
      return void res.end(`#EXTM3U url-tvg="http://127.0.0.1:${port}/xmltv/guide.xml.gz"\n#EXTINF:-1 tvg-id="TF1.fr" group-title="TV",TF1 M3U\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/301.m3u8\n#EXTINF:-1 group-title="TV",Sans identifiant\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/302.m3u8\n#EXTINF:-1 tvg-id="Inconnue.fr" group-title="TV",Hors guide\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/303.m3u8\n`);
    }
    if (u.pathname === '/m3u/badguide.m3u') { res.writeHead(200, { 'content-type': 'audio/x-mpegurl' }); return void res.end(`#EXTM3U url-tvg="http://127.0.0.1:${port}/xmltv/absent.xml"\n#EXTINF:-1 tvg-id="TF1.fr",TF1\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/301.m3u8\n`); }
    if (u.pathname === '/xmltv/guide.xml.gz') {
      const f = (ms: number) => new Date(Date.now() + ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
      const p = (a: number, b: number, t: string) => `<programme start="${f(a)}" stop="${f(b)}" channel="TF1.fr"><title>${t}</title><desc>Description de ${t}</desc></programme>`;
      res.writeHead(200, { 'content-type': 'application/gzip' });
      return void res.end(gzipSync(Buffer.from(`<?xml version="1.0"?><tv>${p(-5_400_000, -1_800_000, 'Déjà fini')}${p(-1_800_000, 1_800_000, 'En cours')}${p(1_800_000, 5_400_000, 'Ensuite')}</tv>`, 'utf8')));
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
    expect(classifyUrl('http://h/x/film.mkv')).toBe('unknown');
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
    expect(canGoDirect('https://cdn.example/seg.ts?x=opaque', [], false)).toBe(false); // nom de jeton inconnu : toute query reste relayée
    expect(canGoDirect('https://cdn.example/seg.ts#session', [], false)).toBe(false);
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
  let db: FakeDb; let relay: IptvRelayService; let devices: DeviceService; let connections: ConnectionsService; let activations: ActivationService; let offers: OffersService; let purchases: PurchaseService; let external: ExternalService; let catalog: CatalogService; let panelTrial: PanelTrialService; let player: PlayerService; let ctl: IptvController;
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
    offers = new OffersService(db as never, connections);
    activations = new ActivationService(db as never, devices, connections, offers);
    purchases = new PurchaseService(db as never, offers, activations);
    db.uniques.device_activations = [{ cols: ['payment_id'] }];
    process.env.PAYMENTS_MODE = 'simulated';
    catalog = new CatalogService(db as never, connections);
    player = new PlayerService(relay, activations, connections, catalog, devices);
    external = new ExternalService(db as never, devices, connections, activations, catalog);
    panelTrial = new PanelTrialService(activations, external, new PanelService(), devices);
    process.env.ELG_API_KEY = 'test-key'; process.env.ELG_API_URL = `http://127.0.0.1:${port}/panel/dev_api.php`; panelMode = 'ok'; panelCalls.length = 0;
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

  it('5a. Livraison « direct » : les URL Xtream avec identifiants restent relayées ; sans accès, rien ne sort', async () => {
    const c = await xtream({ delivery: 'direct' });
    const { device } = await newDevice();
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), T0)).rejects.toThrow();   // pas d'activation : aucune URL
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const live = await player.play(device, { type: 'live', id: '101' }, ctx(), T0);
    expect(live).toMatchObject({ protocol: 'hls' });
    expect(live.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\/[^/]+\/index\.m3u8$/);
    expect(live.playUrl).not.toMatch(/cli-user-xyz|cli-pass-secret/);
    const movie = await player.play(device, { type: 'movie', id: '201' }, ctx(), T0);
    expect(movie.protocol).toBe('progressive'); expect(movie.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/m\/[^/]+\/video\.mkv$/);
    expect(movie.playUrl).not.toMatch(/cli-user-xyz|cli-pass-secret/);
    const web = await player.play(device, { type: 'live', id: '101' }, ctx('web'), T0);
    expect(web.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\/[^/]+\/index\.m3u8$/);
    expect(web.playUrl).not.toMatch(/cli-user-xyz|cli-pass-secret/);

    const m3u = await connections.create(ADMIN, { name: 'M3U directe', kind: 'm3u', url: `${server()}/m3u/list.m3u`, delivery: 'direct', confirmSourceAuthorized: true });
    const m3uDevice = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: m3uDevice.id, connectionId: m3u.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const m3uItem = (await catalog.items(m3u.id, 'live', null, {})).items[0]!;
    const m3uPlay = await player.play(m3uDevice, { type: 'live', id: m3uItem.id }, ctx(), T0);
    expect(m3uPlay.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\/[^/]+\/index\.m3u8$/);
    expect(m3uPlay.playUrl).not.toMatch(/127\.0\.0\.1|cli-user-xyz|cli-pass-secret/);
  });

  it('5a-bis. Profil de source : chiffré avec les identifiants, jamais affiché au client ; relayé ; entrée invalide refusée', async () => {
    const profile = { userAgent: 'Agent/7', referer: 'https://portail.test/', headers: { Cookie: 'sess=COOKIE-SECRET', 'X-Token': 'tok-secret' }, maxConcurrent: 2 };
    await expect(xtream({ profile: { userAgent: 'x\r\nEvil: 1' } })).rejects.toThrow(/Profil de source/);
    await expect(xtream({ profile: { headers: { Host: 'autre' } } })).rejects.toThrow(/Profil de source/);
    const direct = await xtream({ delivery: 'direct', profile });
    const enc = String(db.tables.iptv_connections!.find((r) => r.id === direct.id)!.secret_enc);
    for (const s of ['Agent/7', 'COOKIE-SECRET', 'tok-secret', 'portail.test']) expect(enc).not.toContain(s);   // chiffré avec les identifiants
    expect(JSON.stringify(await connections.list())).not.toMatch(/Agent\/7|COOKIE-SECRET|tok-secret|portail\.test|profile/);
    expect(JSON.stringify(direct)).not.toMatch(/Agent\/7|COOKIE-SECRET|profile/);
    const { device } = await newDevice();
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: direct.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const live = await player.play(device, { type: 'live', id: '101' }, ctx(), T0);
    expect(live.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\//);
    expect(JSON.stringify(live)).not.toMatch(/Agent\/7|portail\.test|COOKIE-SECRET|tok-secret|Cookie|X-Token/i); // profil conservé côté serveur uniquement
    // Sans profil : aucune clé « headers » dans la réponse (comportement inchangé).
    const plain = await xtream({ name: 'Sans profil', delivery: 'direct' });
    const d2 = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: d2.id, connectionId: plain.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const plainPlay = await player.play(d2, { type: 'live', id: '101' }, ctx(), T0);
    expect(plainPlay.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\//);
    expect(JSON.stringify(plainPlay)).not.toMatch(/cli-user-xyz|cli-pass-secret/);
    // Relais : le contexte de lecture porte le profil (User-Agent, Referer, en-têtes, limite) pour chaque requête vers le fournisseur.
    const relayed = await xtream({ name: 'Relayée', delivery: 'relay', profile });
    const d3 = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: d3.id, connectionId: relayed.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const via = await player.play(d3, { type: 'live', id: '101' }, ctx(), T0);
    const v = relay.verify(tokenOf(via.playUrl)); expect(v.ok).toBe(true);
    const c = await relay.contextFor((v as { ok: true; claims: never }).claims);
    expect(c?.profile).toEqual(profile); expect(c?.key).toBe(relayed.id);
  });

  it('5a-ter. M3U : guide XMLTV compressé lu via tvg-id (en cours + suivant) ; sans tvg-id ou guide absent = « non disponible » ; chargements simultanés = un seul téléchargement', async () => {
    const c = await connections.create(ADMIN, { name: 'M3U avec guide', kind: 'm3u', url: `${server()}/m3u/epg.m3u`, confirmSourceAuthorized: true } as never);
    m3uHits = 0;
    const [a, b, d] = await Promise.all([catalog.items(c.id, 'live', null, {}), catalog.items(c.id, 'live', null, {}), catalog.categories(c.id, 'live', null)]);
    expect(m3uHits).toBe(1);                                  // trois demandes simultanées, une seule lecture de la playlist
    expect(a.total).toBe(3); expect(b.total).toBe(3); expect(d.map((x) => x.name)).toEqual(['TV']);
    const id = (name: string) => a.items.find((i) => i.name === name)!.id;
    const g = await catalog.epg(c.id, id('TF1 M3U'));
    expect(g.available).toBe(true);
    expect(g.programs.map((p) => p.title)).toEqual(['En cours', 'Ensuite']);                  // « Déjà fini » est écarté
    expect(g.programs[0]).toMatchObject({ description: 'Description de En cours' });
    expect(await catalog.epg(c.id, id('Sans identifiant'))).toEqual({ available: false, programs: [] });   // jamais inventé
    expect(await catalog.epg(c.id, id('Hors guide'))).toEqual({ available: false, programs: [] });
    expect(await catalog.epg(c.id, 'inexistant')).toEqual({ available: false, programs: [] });
    const bad = await connections.create(ADMIN, { name: 'Guide absent', kind: 'm3u', url: `${server()}/m3u/badguide.m3u`, confirmSourceAuthorized: true } as never);
    const t = (await catalog.items(bad.id, 'live', null, {})).items[0]!.id;
    expect(await catalog.epg(bad.id, t)).toEqual({ available: false, programs: [] });                         // guide introuvable : pas d'erreur
  });

  it('5a-quater. M3U : un MPD classé par métadonnées est lu via le relais DASH ; les entrées ambiguës restent unknown', async () => {
    const content = `#EXTM3U\n#EXTINF:-1 tvg-id="dash-live" group-title="Live TV",DASH direct\nhttps://provider.test/manifest.mpd?token=secret-query\n#EXTINF:-1 group-title="Sport",À classer\nhttps://provider.test/no-extension?token=other-secret\n#EXTINF:-1 group-title="Movies",Film classé\nhttps://provider.test/movie/12.mp4?token=movie-secret\n#EXTINF:-1 group-title="Series",Série classée\nhttps://provider.test/series/13.mkv?token=series-secret\n`;
    const c = await connections.create(ADMIN, { name: 'M3U DASH', kind: 'm3u', content, confirmSourceAuthorized: true });
    const live = await catalog.items(c.id, 'live', null, {});
    const movies = await catalog.items(c.id, 'movie', null, {});
    const series = await catalog.items(c.id, 'series', null, {});
    const unknown = await catalog.items(c.id, 'unknown', null, {});
    expect(live.items).toMatchObject([{ name: 'DASH direct', type: 'live' }]);
    expect(await catalog.m3uEntry(c.id, live.items[0]!.id)).toMatchObject({ type: 'live', ext: 'mpd' });
    expect(movies.items).toMatchObject([{ name: 'Film classé', type: 'movie' }]);
    expect(series.items).toMatchObject([{ name: 'Série classée', type: 'series' }]);
    expect(unknown.items).toMatchObject([{ name: 'À classer', type: 'unknown' }]);
    expect(await connections.test(ADMIN, c.id)).toMatchObject({ ok: true, details: { items: 4, live: 1, movies: 1, series: 1, unknown: 1 } });
    db.seed('bouquets', [{ id: 'm3u-bouquet', code: 'M3U_TYPES', name: 'M3U_TYPES', is_active: true, category_filter: { live: ['Live TV'], movie: ['Movies'], series: ['Series'] } }]);
    expect((await catalog.items(c.id, 'live', 'm3u-bouquet', {})).items.map((i) => i.name)).toEqual(['DASH direct']);
    expect((await catalog.items(c.id, 'movie', 'm3u-bouquet', {})).items.map((i) => i.name)).toEqual(['Film classé']);
    expect((await catalog.items(c.id, 'series', 'm3u-bouquet', {})).items.map((i) => i.name)).toEqual(['Série classée']);
    n++;
    const registered = await devices.register({ deviceId: `diag-test-${String(n).padStart(4, '0')}`, platform: 'android' }, '1.2.3.4', T0);
    const device = registered.device;
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000), endsAt: at(30 * DAY) }, T0);
    const playerController = new PlayerController(devices, activations, catalog, player);
    const apiUnknown = await playerController.items({ type: 'unknown', page: '1', pageSize: '60' }, { headers: { 'x-device-id': device.device_id, 'x-device-secret': registered.secret }, ip: '1.2.3.4' });
    expect(apiUnknown).toMatchObject({ items: [{ name: 'À classer', type: 'unknown' }], total: 1 });
    await expect(player.play(device, { type: 'live', id: unknown.items[0]!.id }, ctx(), T0)).rejects.toThrow(/introuvable/);
    const xtreamConnection = await xtream();
    expect(await catalog.items(xtreamConnection.id, 'unknown', null, {})).toMatchObject({ total: 0, items: [] });
    const play = await player.play(device, { type: 'live', id: live.items[0]!.id }, ctx(), T0);
    expect(play.protocol).toBe('dash'); expect(play.playUrl).toMatch(/^https:\/\/api\.test\/v1\/iptv\/play\/[^/]+\/index\.mpd$/);
    expect(play.playUrl).not.toContain('secret-query'); expect(play.playUrl).not.toContain('other-secret');
    const verdict = relay.verify(tokenOf(play.playUrl));
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect((await relay.contextFor(verdict.claims))?.url).toBe('https://provider.test/manifest.mpd?token=secret-query');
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

  // ───────── Offres IPTV unifiées : essai automatique, paiement, activation manuelle sur le même moteur
  const paidOffer = (c: { id: string }, over: Record<string, unknown> = {}) => offers.create(ADMIN, { code: 'mensuel', name: 'Mensuel', kind: 'paid', connectionId: c.id, durationDays: 30, priceCents: 5000, currency: 'XOF', maxDevices: 1, features: ['Direct', 'Films'], isActive: true, sortOrder: 0, ...over } as never);
  const trialOffer = (parent: { id: string }, over: Record<string, unknown> = {}) => offers.create(ADMIN, { code: 'essai', name: 'Essai', kind: 'trial', inheritsFrom: parent.id, durationDays: 2, priceCents: 0, currency: 'XOF', maxDevices: 1, features: [], isActive: true, sortOrder: 0, ...over } as never);
  const enableTrial = (offerId: string) => activations.saveTrialSettings(ADMIN, { enabled: true, days: 1, connectionId: null, bouquetId: null, offerId });

  it('A. Essai automatique via une offre : activation créée, accès immédiat, même connexion que l’offre payante, sans administrateur', async () => {
    const c = await xtream(); const paid = await paidOffer(c); const trial = await trialOffer(paid);
    await enableTrial(trial.id);
    const { device } = await newDevice();
    expect(await activations.trialOffer()).toEqual({ offered: true, days: 2 });
    const t = await activations.startTrial(device, '5.5.5.5', T0);
    expect(t.started).toBe(true); expect(t.entitlement.status).toBe('trial_active');
    expect(t.entitlement.connectionId).toBe(c.id);                                  // héritage : mêmes chaînes que l'offre payante
    const row = db.tables.device_activations![0]!;
    expect(row.source).toBe('trial_auto'); expect(row.offer_id).toBe(trial.id); expect(row.created_by).toBeNull();
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), T0)).playUrl).toContain('/play/');   // regarde tout de suite
    expect((await activations.entitlementFor(device, at(2 * DAY - 1000))).entitled).toBe(true);
    expect((await activations.entitlementFor(device, at(2 * DAY + 1000))).status).toBe('trial_expired');     // expire seul
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), at(2 * DAY + 1000))).rejects.toMatchObject({ response: { reason: 'no_access' } });
    expect((await activations.startTrial(device, '5.5.5.5', at(3 * DAY))).denied?.reason).toBe('already_had_trial');
  });

  it('A2. Essai : jamais proposé si l’offre est inactive, sans connexion active, ou non configurée ; un essai explicite peut avoir sa propre connexion', async () => {
    const c = await xtream(); const paid = await paidOffer(c);
    expect(await activations.trialOffer()).toMatchObject({ offered: false });
    const trial = await trialOffer(paid, { isActive: false });
    await expect(enableTrial(trial.id)).rejects.toThrow(/offre d.essai active/);
    await offers.update(ADMIN, trial.id, { name: 'Essai', kind: 'trial', inheritsFrom: paid.id, durationDays: 2, priceCents: 0, currency: 'XOF', maxDevices: 1, features: [], isActive: true, sortOrder: 0 } as never);
    await enableTrial(trial.id);
    expect((await activations.trialOffer()).offered).toBe(true);
    await connections.update(ADMIN, c.id, { isActive: false });
    expect((await activations.trialOffer()).offered).toBe(false);                     // connexion coupée : pas d'essai vendu pour rien
    const c2 = await xtream({ name: 'Autre' });
    const own = await offers.create(ADMIN, { code: 'essai_autre', name: 'Essai autre', kind: 'trial', connectionId: c2.id, durationDays: 1, priceCents: 0, currency: 'XOF', maxDevices: 1, features: [], isActive: true, sortOrder: 1 } as never);
    await enableTrial(own.id);
    const { device } = await newDevice();
    expect((await activations.startTrial(device, null, T0)).entitlement.connectionId).toBe(c2.id);
  });

  it('B. Paiement confirmé → activation automatique ; échec ou attente → aucun accès ; idempotent ; jamais de prix venant du client', async () => {
    const c = await xtream(); await paidOffer(c);
    const { device } = await newDevice();
    const co = await purchases.checkout(device, 'mensuel');
    expect(co).toMatchObject({ amountCents: 5000, currency: 'XOF' });
    expect((await activations.entitlementFor(device, T0)).entitled).toBe(false);       // paiement en attente : rien d'ouvert
    expect((await purchases.status(device, co.paymentId))).toMatchObject({ status: 'pending', activated: false });
    const failed = await purchases.checkout(device, 'mensuel');
    expect((await purchases.simulate(device, failed.paymentId, 'failure')).status).toBe('failed');
    expect((await activations.entitlementFor(device, T0)).entitled).toBe(false);
    const ok = await purchases.simulate(device, co.paymentId, 'success');
    expect(ok).toMatchObject({ status: 'paid', activated: true });
    const e = await activations.entitlementFor(device, new Date());
    expect(e.status).toBe('subscription_active'); expect(e.connectionId).toBe(c.id);
    const act = db.tables.device_activations![0]!;
    expect(act.source).toBe('payment'); expect(act.payment_id).toBe(co.paymentId); expect(act.created_by).toBeNull();
    expect(db.tables.payments!.find((p) => p.id === co.paymentId)!.activation_id).toBe(act.id);
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    // double confirmation (webhook rejoué) : aucune seconde activation
    expect(await activations.activateFromPayment(co.paymentId)).toMatchObject({ activated: false });
    expect(db.tables.device_activations!.length).toBe(1);
    // un autre appareil ne peut ni consulter ni confirmer ce paiement
    const other = (await newDevice()).device;
    await expect(purchases.status(other, co.paymentId)).rejects.toThrow(); await expect(purchases.simulate(other, co.paymentId, 'success')).rejects.toThrow();
  });

  it('B2. Renouvellement par paiement : repart de la fin actuelle ; un essai en cours est remplacé par l’abonnement', async () => {
    const c = await xtream(); const paid = await paidOffer(c); const trial = await trialOffer(paid); await enableTrial(trial.id);
    const { device } = await newDevice();
    await activations.startTrial(device, null, new Date());
    expect((await activations.entitlementFor(device, new Date())).status).toBe('trial_active');
    const p1 = await purchases.checkout(device, 'mensuel'); await purchases.simulate(device, p1.paymentId, 'success');
    const e1 = await activations.entitlementFor(device, new Date());
    expect(e1.status).toBe('subscription_active'); expect(db.tables.device_activations!.filter((a) => a.source === 'payment').length).toBe(1);
    const p2 = await purchases.checkout(device, 'mensuel'); await purchases.simulate(device, p2.paymentId, 'success');
    const e2 = await activations.entitlementFor(device, new Date());
    expect(Date.parse(e2.endsAt!) - Date.parse(e1.endsAt!)).toBe(30 * DAY);            // aucun jour perdu
    expect(db.tables.device_activations!.filter((a) => a.source === 'payment').length).toBe(1);
    const kinds = db.tables.activation_events!.map((x) => x.action);
    expect(kinds).toEqual(expect.arrayContaining(['trial', 'purchase', 'renew']));       // tout est historisé dans le même journal
  });

  it('B3. Garde-fous d’achat : offre inactive, essai, appareil bloqué, paiement désactivé ; l’offre publique ne montre aucun identifiant', async () => {
    const c = await xtream(); const paid = await paidOffer(c); await paidOffer(c, { code: 'cache', name: 'Cachée', isActive: false }); await trialOffer(paid);
    const { device } = await newDevice();
    await expect(purchases.checkout(device, 'cache')).rejects.toThrow(/introuvable/);
    await expect(purchases.checkout(device, 'essai')).rejects.toThrow(/introuvable/);        // un essai ne s'achète pas
    const cat = await offers.catalogue();
    expect(cat.map((o) => o.code)).toEqual(['mensuel']);
    const dump = JSON.stringify(cat); expect(dump).not.toContain(XPASS); expect(dump).not.toContain(XUSER); expect(dump).not.toContain(server());
    await devices.setBlocked(ADMIN, device.id, true);
    await expect(purchases.checkout((await devices.byId(device.id))!, 'mensuel')).rejects.toThrow(/bloqué/);
    await devices.setBlocked(ADMIN, device.id, false);
    process.env.PAYMENTS_MODE = 'off';
    await expect(purchases.checkout(device, 'mensuel')).rejects.toThrow(/pas encore activé/);
  });

  it('C. Activation manuelle par l’administrateur : indépendante de l’essai et du paiement, sur le même moteur', async () => {
    const c = await xtream();                                                          // aucune offre, aucun essai configuré
    const { device } = await newDevice();
    expect((await activations.startTrial(device, null, T0)).denied?.reason).toBe('disabled');
    await activations.activate(ADMIN, { deviceUuid: device.id, connectionId: c.id, kind: 'yearly', startsAt: at(-1000) }, T0);
    expect((await activations.entitlementFor(device, T0)).status).toBe('subscription_active');
    expect(db.tables.device_activations![0]).toMatchObject({ source: 'admin', created_by: ADMIN, offer_id: null, payment_id: null });
    expect(db.tables.payments ?? []).toEqual([]);                                      // aucun paiement créé
    await activations.suspend(ADMIN, db.tables.device_activations![0]!.id as string, 'test', T0);
    expect((await activations.entitlementFor(device, T0)).entitled).toBe(false);
  });

  // ───────── Activation directe d'une playlist externe (3e parcours) : rien dans le catalogue des connexions
  const xt = (over: Record<string, unknown> = {}) => ({ kind: 'xtream' as const, server: server(), username: XUSER, password: XPASS, confirmSourceAuthorized: true as const, ...over });
  const direct = (device: { device_id: string }, over: Record<string, unknown> = {}) => ({ ...xt(), device: { deviceId: device.device_id }, plan: 'monthly' as const, ...over });

  it('D1. Xtream collé depuis le panel : activé avec le seul Device ID (MAC non obligatoire), rien créé dans le catalogue, tout visible tout de suite', async () => {
    const { device } = await newDevice();
    expect((await external.validate(xt())).ok).toBe(true);                                // validation avant activation, sans stockage
    expect(db.tables.external_playlists ?? []).toEqual([]);
    const v = await external.activate(ADMIN, direct(device) as never, new Date());
    expect(v).toMatchObject({ status: 'subscription_active', entitled: true });
    expect(await connections.list()).toEqual([]);                                          // le catalogue des connexions reste vide
    expect(db.tables.iptv_connections ?? []).toEqual([]);
    const ext = db.tables.external_playlists![0]!;
    expect(ext.kind).toBe('xtream'); expect(String(ext.secret_enc)).not.toContain(XPASS); expect(String(ext.secret_enc).length).toBeGreaterThan(40);   // chiffré
    expect(db.tables.device_activations![0]).toMatchObject({ source: 'external', connection_id: null, external_playlist_id: ext.id });
    const e = await activations.entitlementFor(device, new Date());
    expect(e.connectionId).toBe(ext.id);
    const cats = await catalog.categories(e.connectionId!, 'live', null);                 // chaînes et catégories récupérées chez le panel
    expect(cats.map((c) => c.name)).toEqual(expect.arrayContaining(['Sport']));
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');   // le client regarde
    const dump = JSON.stringify([db.tables, await external.list('')]);
    expect(dump).not.toContain(XPASS); expect(dump).not.toContain(XUSER);                 // ni en base (hors chiffré), ni dans les listes, ni dans l'audit
  });

  it('D2. Playlist invalide ou injoignable : refusée avant tout enregistrement ; chaque identifiant exigé ; confirmation de source obligatoire', async () => {
    const { device } = await newDevice();
    await expect(external.activate(ADMIN, direct(device, { password: 'mauvais' }) as never)).rejects.toThrow(/ne répond pas/);
    await expect(external.activate(ADMIN, direct(device, { server: 'http://127.0.0.1:1' }) as never)).rejects.toThrow();
    await expect(external.activate(ADMIN, direct(device, { confirmSourceAuthorized: false }) as never)).rejects.toThrow(/autorisée/);
    await expect(external.activate(ADMIN, direct(device, { username: undefined }) as never)).rejects.toThrow();
    expect(db.tables.external_playlists ?? []).toEqual([]); expect(db.tables.device_activations ?? []).toEqual([]);     // rien d'enregistré
    expect((await external.validate(xt({ password: 'mauvais' }))).ok).toBe(false);
  });

  it('D3. M3U par URL et par fichier importé', async () => {
    const a = (await newDevice()).device, b = (await newDevice()).device;
    await external.activate(ADMIN, { kind: 'm3u', url: `${server()}/m3u/list.m3u`, confirmSourceAuthorized: true, device: { deviceId: a.device_id }, plan: 'monthly' } as never);
    const content = `#EXTM3U\n#EXTINF:-1 group-title="Sport",Sport M3U\nhttp://127.0.0.1:${port}/live/${XUSER}/${XPASS}/101.m3u8\n`;
    await external.activate(ADMIN, { kind: 'm3u', content, confirmSourceAuthorized: true, device: { deviceId: b.device_id }, plan: 'trial', days: 1 } as never);
    for (const d of [a, b]) {
      const e = await activations.entitlementFor(d, new Date());
      expect(e.entitled).toBe(true);
      const items = await catalog.items(e.connectionId!, 'live', null, {});
      expect(items.total).toBeGreaterThan(0);
    }
    expect(await connections.list()).toEqual([]);
    expect((await external.list('')).map((x) => x.playlist?.kind).sort()).toEqual(['m3u', 'm3u']);
  });

  it('D4. Identification de l’appareil : Device ID, code court ou MAC (un seul suffit) ; inconnu, contradictoire, bloqué ou déjà actif = refusé', async () => {
    const { device } = await newDevice(); const other = (await newDevice()).device;
    await expect(external.activate(ADMIN, { ...xt(), device: {}, plan: 'monthly' } as never)).rejects.toThrow(/Device ID/);
    await expect(external.activate(ADMIN, { ...xt(), device: { deviceId: 'inconnu-0000' }, plan: 'monthly' } as never)).rejects.toThrow(/Aucun appareil/);
    await expect(external.activate(ADMIN, { ...xt(), device: { deviceId: device.device_id, activationCode: other.activation_code }, plan: 'monthly' } as never)).rejects.toThrow(/différents/);
    await devices.setBlocked(ADMIN, other.id, true);
    await expect(external.activate(ADMIN, { ...xt(), device: { activationCode: other.activation_code }, plan: 'monthly' } as never)).rejects.toThrow(/bloqué/);
    await devices.setMac(ADMIN, device.id, 'aa-bb-cc-dd-ee-02');
    await external.activate(ADMIN, { ...xt(), device: { mac: 'AA:BB:CC:DD:EE:02' }, plan: 'monthly' } as never);          // par MAC seule
    await expect(external.activate(ADMIN, { ...xt(), device: { activationCode: device.activation_code.toLowerCase() }, plan: 'monthly' } as never)).rejects.toThrow(/déjà une activation/);
    expect(db.tables.external_playlists!.length).toBe(1);
  });

  it('D5. Gestion : liste et recherche (MAC, Device ID), prolonger, renouveler, suspendre/réactiver, remplacer, transférer, révoquer + historique ; identifiants effacés à la révocation', async () => {
    const { device } = await newDevice(); const to = (await newDevice()).device;
    await devices.setMac(ADMIN, device.id, 'aa-bb-cc-dd-ee-03');
    await external.activate(ADMIN, direct(device) as never, new Date());
    const act = db.tables.device_activations![0]!; const id = act.id as string;
    expect((await external.list('aa:bb:cc:dd:ee:03')).length).toBe(1); expect((await external.list(device.device_id)).length).toBe(1); expect((await external.list('zzz')).length).toBe(0);
    const row = (await external.list(''))[0]!;
    expect(row).toMatchObject({ plan: 'monthly', status: 'subscription_active', playlist: { kind: 'xtream' }, device: { mac: 'AA:BB:CC:DD:EE:03' } });
    const end0 = Date.parse(String(act.ends_at));
    await external.extend(ADMIN, id, { days: 10 }); expect(Date.parse(String(db.tables.device_activations![0]!.ends_at)) - end0).toBe(10 * DAY);
    await external.renew(ADMIN, id, { kind: 'yearly' });
    await external.suspend(ADMIN, id, 'test');
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).rejects.toMatchObject({ response: { reason: 'no_access' } });
    await external.reactivate(ADMIN, id);
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    // remplacement de la playlist : l'ancienne est effacée, la nouvelle fonctionne
    const oldId = String(db.tables.device_activations![0]!.external_playlist_id);
    await external.replace(ADMIN, id, xt({ label: 'Nouvelle ligne' }));
    const now = db.tables.external_playlists!;
    expect(now.find((p) => p.id === oldId)).toMatchObject({ secret_enc: '' }); expect(now.length).toBe(2);
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    // transfert vers un autre appareil
    await external.transfer(ADMIN, id, device.id, to.id);
    await expect(player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).rejects.toThrow();
    expect((await player.play(to, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    // révocation : accès coupé immédiatement, identifiants effacés
    const url = (await player.play(to, { type: 'live', id: '101' }, ctx(), new Date())).playUrl; const tok = tokenOf(url);
    await external.revoke(ADMIN, id, 'fin');
    await expect(player.play(to, { type: 'live', id: '101' }, ctx(), new Date())).rejects.toThrow();
    await expect(ctl.play(tok, asRes(fakeRes()))).rejects.toThrow();                      // le jeton déjà émis est coupé aussi
    expect(db.tables.external_playlists!.every((p) => p.secret_enc === '' && p.wiped_at)).toBe(true);
    const actions = (await external.history(id)).map((h) => h.action);
    expect(actions).toEqual(expect.arrayContaining(['activate_external', 'extend', 'renew', 'suspend', 'reactivate', 'replace_playlist', 'transfer', 'revoke']));
    expect(JSON.stringify(db.tables.audit_logs)).not.toContain(XPASS);
  });

  it('D6. Indépendance : les opérations « activation directe » refusent une activation d’un autre parcours, et l’activation par connexion enregistrée refuse de changer la playlist d’une activation directe', async () => {
    const c = await xtream(); const reg = (await newDevice()).device; const ext = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: reg.id, connectionId: c.id, kind: 'monthly', startsAt: at(-1000) }, T0);
    const regAct = db.tables.device_activations![0]!.id as string;
    await expect(external.suspend(ADMIN, regAct)).rejects.toThrow(/Activations IPTV/);   // parcours B non touché par C
    await expect(external.revoke(ADMIN, regAct, undefined)).rejects.toThrow();
    await external.activate(ADMIN, direct(ext) as never, new Date());
    const extAct = db.tables.device_activations!.find((a) => a.source === 'external')!.id as string;
    await expect(activations.edit(ADMIN, extAct, { connectionId: c.id })).rejects.toThrow(/playlist externe/);
    expect(await connections.list()).toHaveLength(1);                                      // seule la connexion enregistrée du parcours B existe
    expect((await activations.entitlementFor(reg, T0)).entitled).toBe(true);
  });

  it('D8. M3U : l’erreur du fournisseur est expliquée (HTTP refusé, réponse qui n’est pas une playlist) au lieu de « vide ou illisible »', async () => {
    const r = await external.validate({ kind: 'm3u', url: `${server()}/m3u/forbidden.m3u`, confirmSourceAuthorized: true });
    expect(r.ok).toBe(false); expect(r.message).toMatch(/HTTP 403/);
    const r2 = await external.validate({ kind: 'm3u', url: `${server()}/panel/dev_api.php?api_key=x`, confirmSourceAuthorized: true });
    expect(r2.ok).toBe(false); expect(r2.message).toMatch(/pas renvoyé une playlist/);
    expect((await external.validate({ kind: 'm3u', url: `${server()}/m3u/list.m3u`, confirmSourceAuthorized: true })).ok).toBe(true);
  });

  it('D7. Sécurité réseau : une adresse interne (SSRF) est refusée, sans rien enregistrer', async () => {
    (relay as unknown as { allowPrivate: boolean }).allowPrivate = false;   // comme en production : aucune adresse interne
    const { device } = await newDevice();
    for (const bad of [server(), 'http://169.254.169.254', 'http://10.0.0.5:8080', 'http://[::1]:80']) {
      expect((await external.validate(xt({ server: bad }))).ok).toBe(false);
      await expect(external.activate(ADMIN, direct(device, { server: bad }) as never)).rejects.toThrow();
    }
    expect((await external.validate({ kind: 'm3u', url: 'http://192.168.1.10/list.m3u', confirmSourceAuthorized: true })).ok).toBe(false);
    expect(db.tables.external_playlists ?? []).toEqual([]);
  });

  // ── Activation par code unique (code affiché sur l'appareil, consommé à l'activation)
  const byCode = (code: string, over: Record<string, unknown> = {}) => ({ ...xt(), device: { activationCode: code }, plan: 'monthly' as const, ...over });
  const syncOf = async (device: { device_id: string }, secret: string) => {
    const ctlDev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    return ctlDev.sync({ headers: { 'x-device-id': device.device_id, 'x-device-secret': secret }, ip: '1.2.3.4' } as never) as Promise<Record<string, unknown>>;
  };

  it('E1. Le code est aléatoire, sans expiration, lié à un appareil, jamais partagé ; la recherche admin montre l’appareil sans consommer le code', async () => {
    const a = await newDevice(), b = await newDevice();
    expect(a.device.activation_code).not.toBe(b.device.activation_code);
    expect(a.device.activation_code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(a.device.code_expires_at).toBeNull();                                                // jamais d'expiration
    const info = await external.codeInfo(a.device.activation_code.toLowerCase(), T0);
    expect(info).toMatchObject({ code: a.device.activation_code, deviceId: a.device.device_id, platform: 'android', status: 'new', alreadyActive: false, mac: null });
    expect(info.firstSeenAt).toBeTruthy();
    expect((await external.codeInfo(a.device.activation_code, T0)).code).toBe(a.device.activation_code);   // la consultation ne consomme rien
  });

  it('E2. Activation par code : playlist externe + abonnement, code consommé, masqué sur l’appareil, jamais réutilisable', async () => {
    const { device, secret } = await newDevice();
    const before = await syncOf(device, secret);
    expect(before).toMatchObject({ status: 'new', activationCode: device.activation_code });    // « Appareil non activé » + code visible
    const v = await external.activate(ADMIN, byCode(device.activation_code) as never, new Date());
    expect(v).toMatchObject({ status: 'subscription_active', entitled: true });
    expect(await connections.list()).toEqual([]);                                                // sans catalogue de connexions
    const after = await syncOf(device, secret);
    expect(after).toMatchObject({ status: 'subscription_active', entitled: true, activationCode: null });   // le code disparaît de l'écran
    const ent = await activations.entitlementFor((await devices.byId(device.id))!, new Date());
    expect((await catalog.categories(ent.connectionId!, 'live', null)).length).toBeGreaterThan(0);          // chaînes disponibles sans rien saisir
    // l'ancien code ne désigne plus rien
    await expect(external.codeInfo(device.activation_code)).rejects.toThrow(/déjà utilisé/);
    const other = await xtream();
    await expect(external.activate(ADMIN, byCode(device.activation_code) as never)).rejects.toThrow(/déjà utilisé/);
    await expect(external.activate(ADMIN, { ...byCode(device.activation_code), device: { activationCode: device.activation_code, deviceId: device.device_id } } as never)).rejects.toThrow(/déjà utilisé/);
    expect(other).toBeTruthy();
    expect((await devices.byId(device.id))!.activation_code).not.toBe(device.activation_code);
    // trace dans l'historique, sans code réutilisable
    const hist = await activations.activationHistory(ent.activation!.id);
    const used = hist.find((h) => h.action === 'code_used')!;
    expect(used).toBeTruthy(); expect(JSON.stringify(used)).not.toContain(device.activation_code);
    expect(JSON.stringify(used.detail)).toContain(device.activation_code.slice(-4));
  });

  it('E3. Après révocation ou expiration, l’ancien code reste inutilisable ; l’appareil reçoit un NOUVEAU code', async () => {
    const { device, secret } = await newDevice();
    const first = device.activation_code;
    await external.activate(ADMIN, byCode(first) as never, new Date());
    const a = (await external.list(''))[0]!;
    await external.revoke(ADMIN, a.activationId, 'fin');
    const s = await syncOf(device, secret);
    expect(s).toMatchObject({ entitled: false }); expect(s.activationCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/); expect(s.activationCode).not.toBe(first);
    await expect(external.activate(ADMIN, byCode(first) as never)).rejects.toThrow(/déjà utilisé/);
    expect((await external.codeInfo(s.activationCode as string)).deviceId).toBe(device.device_id);        // le nouveau code fonctionne
  });

  it('E4. Erreurs claires : introuvable, jamais expiré, déjà actif, playlist invalide ; aucune ne consomme le code', async () => {
    const { device, secret } = await newDevice();
    await expect(external.codeInfo('ZZZZ-ZZZZ')).rejects.toThrow(/introuvable/);
    await expect(external.activate(ADMIN, byCode('ZZZZ-ZZZZ') as never)).rejects.toThrow(/introuvable/);
    await expect(external.activate(ADMIN, byCode(device.activation_code, { password: 'mauvais' }) as never)).rejects.toThrow(/ne répond pas/);
    await expect(external.activate(ADMIN, byCode(device.activation_code, { server: 'http://127.0.0.1:1' }) as never)).rejects.toThrow();
    await expect(external.activate(ADMIN, byCode(device.activation_code, { plan: 'custom' }) as never)).rejects.toThrow();     // échec APRÈS stockage : annulé
    expect((await devices.byId(device.id))!.activation_code).toBe(device.activation_code);                         // code intact
    expect(db.tables.external_playlists ?? []).toEqual([]); expect(db.tables.retired_activation_codes ?? []).toEqual([]);
    // aucune expiration : même bien plus tard, le code reste celui de l'appareil et la synchronisation ne le change pas
    const late = new Date(T0.getTime() + 400 * 86_400_000);
    expect((await external.codeInfo(device.activation_code, late)).deviceId).toBe(device.device_id);
    expect((await syncOf(device, secret)).activationCode).toBe(device.activation_code);
    const fresh = (await devices.byId(device.id))!;
    // appareil déjà actif
    await external.activate(ADMIN, byCode(fresh.activation_code) as never, late);
    await expect(external.activate(ADMIN, { ...xt(), device: { deviceId: device.device_id }, plan: 'monthly' } as never, late)).rejects.toThrow(/déjà une activation/);
    expect((await syncOf(device, secret)).activationCode).toBeNull();
  });

  it('E4b. Identité permanente : resynchronisations et ré-enregistrement ne changent pas le code ; code consommé par un test puis expiré = aucun nouvel essai', async () => {
    const { device, secret } = await newDevice();
    for (let i = 0; i < 3; i++) expect((await syncOf(device, secret)).activationCode).toBe(device.activation_code);
    await expect(devices.register({ deviceId: device.device_id }, null)).rejects.toMatchObject({ response: { code: 'device_exists' } });   // pas de second enregistrement ni de nouveau code
    expect((await devices.byId(device.id))!.activation_code).toBe(device.activation_code);
    await external.activate(ADMIN, byCode(device.activation_code, { plan: 'trial', days: 1 }) as never, T0);
    const after = (await devices.byId(device.id))!;
    expect(after.activation_code).not.toBe(device.activation_code);                                  // l'ancien code est consommé pour toujours
    await expect(external.codeInfo(device.activation_code)).rejects.toThrow(/déjà utilisé/);
    const later = new Date(T0.getTime() + 10 * 86_400_000);
    expect((await activations.entitlementFor(after, later)).entitled).toBe(false);               // essai terminé
    const t = await activations.trialStatus(after, '9.9.9.9', later);
    expect(t.state).not.toBe('available');                                                         // le nouveau code ne donne pas un deuxième essai
    expect(device.device_id).toBe(after.device_id);                                                 // même appareil
  });

  // ── Réinstallation, transferts et essais : l'historique suit le matériel (empreinte), pas le Device ID
  describe('Empreinte matérielle et essais', () => {
    const FP = 'win:3f2a9c1e-7b44-4d0e-9a51-0c6d2e8b7f10';
    const setup = async () => {
      const c = await xtream();
      await activations.saveTrialSettings(ADMIN, { enabled: true, days: 1, connectionId: c.id, bouquetId: null, ipDailyCap: 1 });
      return c;
    };
    const dev = async (fingerprint: string | null, platform = 'windows', ip = '8.8.8.8') => { n++; return (await devices.register({ deviceId: `device-fp-${String(n).padStart(4, '0')}`, platform, fingerprint }, ip, T0)).device; };

    it('F1. Empreinte : seul un HMAC est stocké ; valeurs factices ou absentes ignorées', async () => {
      const d = await dev(FP);
      expect(d.fingerprint).toMatch(/^[0-9a-f]{64}$/); expect(d.fingerprint).not.toContain('3f2a9c1e');
      for (const bad of [null, '', 'unknown', 'android:9774d56d682e549c', 'and:0000000000000000', 'x']) expect((await dev(bad)).fingerprint).toBeNull();
    });

    it('F2. Réinstallation (nouveau Device ID, même empreinte) : pas de second essai ; liaison visible par l’admin ; ancien appareil non repris', async () => {
      await setup();
      const first = await dev(FP);
      expect((await activations.startTrial(first, '8.8.8.8', T0)).started).toBe(true);
      const again = await dev(FP);
      expect(again.id).not.toBe(first.id); expect(again.reinstall_of).toBe(first.id); expect(again.activation_code).not.toBe(first.activation_code);
      const later = new Date(T0.getTime() + 5 * 86_400_000);                                         // l'essai de 1 jour est terminé
      expect((await activations.trialStatus(again, '8.8.8.8', later)).state).toBe('used');
      expect((await activations.startTrial(again, '8.8.8.8', later)).denied?.reason).toBe('already_had_trial');
      expect((await external.codeInfo(again.activation_code, later)).reinstallOf).toMatchObject({ deviceId: first.device_id });
    });

    it('F3. Même après suppression de l’ancien appareil, le registre des essais garde la trace', async () => {
      await setup();
      const first = await dev(FP);
      await activations.startTrial(first, '8.8.8.8', T0);
      db.tables.device_registry = db.tables.device_registry!.filter((r) => r.id !== first.id);       // ancien appareil effacé
      const again = await dev(FP);
      expect((await activations.trialStatus(again, '8.8.8.8', T0)).state).toBe('used');
    });

    it('F4. Ancienne installation sans empreinte : elle est rattachée une seule fois, puis jamais remplacée', async () => {
      await setup();
      const legacy = await dev(null);
      expect(legacy.fingerprint).toBeNull();
      await devices.bindFingerprint(legacy, FP); expect(legacy.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      const kept = legacy.fingerprint;
      await devices.bindFingerprint(legacy, 'win:another-machine-guid-123456');
      expect(legacy.fingerprint).toBe(kept); expect((await devices.byId(legacy.id))!.fingerprint).toBe(kept);
    });

    it('F5. Transfert : l’abonnement change d’appareil, l’historique d’essai est conservé ; le nouvel appareil n’obtient pas de second essai', async () => {
      const c = await setup();
      const oldD = await dev('and:ffeeddccbbaa9988'), newD = await dev('and:1122334455667788', 'android', '9.9.9.9');
      expect((await activations.startTrial(oldD, '8.8.8.8', T0)).started).toBe(true);
      const act = (await activations.entitlementFor(oldD, T0)).activation!;
      await activations.transfer(ADMIN, act.id, oldD.id, newD.id, T0);
      expect((await activations.entitlementFor(newD, T0)).entitled).toBe(true);
      expect((await activations.entitlementFor(oldD, T0)).entitled).toBe(false);
      const later = new Date(T0.getTime() + 5 * 86_400_000);
      expect((await activations.trialStatus(oldD, '8.8.8.8', later)).state).toBe('used');           // l'ancien appareil ne rejoue pas
      expect((await activations.trialStatus(newD, '9.9.9.9', later)).state).toBe('used');           // le nouveau non plus
      expect(c).toBeTruthy();
    });

    it('F6. Deux appareils différents derrière la même IP restent éligibles ; sans empreinte, le plafond d’IP s’applique encore', async () => {
      await setup();
      const a = await dev('win:aaaaaaaa-1111-2222-3333-444444444444'), b = await dev('win:bbbbbbbb-1111-2222-3333-444444444444');
      expect((await activations.startTrial(a, '7.7.7.7', T0)).started).toBe(true);
      expect((await activations.trialStatus(b, '7.7.7.7', T0)).state).toBe('available');
      expect((await activations.startTrial(b, '7.7.7.7', T0)).started).toBe(true);
      const x = await dev(null, 'android', '6.6.6.6'), y = await dev(null, 'android', '6.6.6.6');
      expect((await activations.startTrial(x, '6.6.6.6', T0)).started).toBe(true);
      expect((await activations.trialStatus(y, '6.6.6.6', T0)).state).toBe('ip_limit');
    });

    it('F7. Navigateur : pas d’essai automatique', async () => {
      await setup();
      const w = await dev(null, 'web', '5.5.5.5');
      const t = await activations.trialStatus(w, '5.5.5.5', T0);
      expect(t.state).not.toBe('available'); expect(t.reason).toBe('web_unsupported');
      expect((await activations.startTrial(w, '5.5.5.5', T0)).started).toBe(false);
    });
  });

  it('E5. Deux activations simultanées avec le même code : une seule réussit (opération atomique)', async () => {
    const { device } = await newDevice();
    const res = await Promise.allSettled([external.activate(ADMIN, byCode(device.activation_code) as never, new Date()), external.activate(ADMIN, byCode(device.activation_code) as never, new Date())]);
    expect(res.filter((r) => r.status === 'fulfilled').length).toBe(1);
    expect(db.tables.device_activations!.length).toBe(1);
    expect((db.tables.retired_activation_codes ?? []).length).toBe(1);
    expect(db.tables.external_playlists!.length).toBe(1);          // la playlist de la requête perdante est supprimée
  });

  it('E6. Indépendance : test automatique, activation par Device ID et connexions enregistrées n’utilisent ni ne consomment le code', async () => {
    const a = (await newDevice()).device;
    await external.activate(ADMIN, direct(a) as never);             // par Device ID seul
    expect(db.tables.retired_activation_codes ?? []).toEqual([]);
    const c = await xtream();
    const b = (await newDevice()).device;
    await activations.activate(ADMIN, { deviceUuid: b.id, connectionId: c.id, kind: 'monthly' } as never, new Date());
    expect(db.tables.retired_activation_codes ?? []).toEqual([]);
    expect((await devices.byId(b.id))!.activation_code).toBe(b.activation_code);
  });

  // ── Bouton « Obtenir mon test gratuit » : éligibilité décidée par le serveur
  it('F1. Test gratuit en un clic : éligibilité, activation, chaînes visibles, code du revendeur intact, essai remplaçable par le revendeur', async () => {
    const dev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    const hdr = (d: { device_id: string }, secret: string) => ({ headers: { 'x-device-id': d.device_id, 'x-device-secret': secret }, ip: '5.6.7.8' } as never);
    const { device, secret } = await newDevice();
    // Rien de configuré : message explicite, pas de bouton
    const none = await dev.offersList(hdr(device, secret)) as { trial: { offered: boolean; state: string; message: string } };
    expect(none.trial).toMatchObject({ offered: false, state: 'not_configured' }); expect(none.trial.message).toBeTruthy();
    expect((await activations.startTrial(device, null)).started).toBe(false);
    // L'administrateur configure l'essai (connexion réelle + bouquet)
    const c = await xtream();
    await activations.saveTrialSettings(ADMIN, { enabled: true, days: 2, connectionId: c.id, bouquetId: null });
    const ok = await dev.offersList(hdr(device, secret)) as { trial: { offered: boolean; state: string; days: number } };
    expect(ok.trial).toMatchObject({ offered: true, state: 'available', days: 2 });          // le bouton s'affiche
    const before = await dev.sync(hdr(device, secret)) as { trial: { state: string }; activationCode: string };
    expect(before.trial.state).toBe('available'); expect(before.activationCode).toBe(device.activation_code);
    // Clic : essai créé, accès actif, chaînes visibles — sans MAC, sans compte, sans paiement
    const r = await dev.trial(hdr(device, secret)) as { status: string; entitled: boolean; trialStarted: boolean; activationCode: string; secondsLeft: number };
    expect(r).toMatchObject({ status: 'trial_active', entitled: true, trialStarted: true });
    expect(r.secondsLeft).toBeGreaterThan(2 * 86_400 - 60);
    expect(db.tables.device_activations![0]).toMatchObject({ kind: 'trial', source: 'trial_auto', connection_id: c.id });
    expect(db.tables.payments ?? []).toEqual([]);
    const ent = await activations.entitlementFor((await devices.byId(device.id))!, new Date());
    expect((await catalog.categories(ent.connectionId!, 'live', null)).length).toBeGreaterThan(0);
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    // Le code du revendeur n'est pas consommé par le test automatique et reste affiché
    expect(r.activationCode).toBe(device.activation_code);
    expect((await devices.byId(device.id))!.activation_code).toBe(device.activation_code);
    expect(db.tables.retired_activation_codes ?? []).toEqual([]);
    // Le revendeur peut encore activer manuellement avec ce code : l'essai est remplacé par l'abonnement
    const v = await external.activate(ADMIN, { ...xt(), device: { activationCode: device.activation_code }, plan: 'monthly' } as never, new Date());
    expect(v).toMatchObject({ status: 'subscription_active' });
    await expect(external.codeInfo(device.activation_code)).rejects.toThrow(/déjà utilisé/);
  });

  it('F2. Essai déjà utilisé : message « déjà utilisée », plus de bouton, refus serveur ; appareil bloqué refusé', async () => {
    const dev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    const hdr = (d: { device_id: string }, secret: string) => ({ headers: { 'x-device-id': d.device_id, 'x-device-secret': secret }, ip: '5.6.7.9' } as never);
    const c = await xtream();
    await activations.saveTrialSettings(ADMIN, { enabled: true, days: 1, connectionId: c.id, bouquetId: null });
    const { device, secret } = await newDevice();
    await dev.trial(hdr(device, secret));
    const acts = db.tables.device_activations!; acts[0]!.ends_at = new Date(Date.now() - 1000).toISOString(); acts[0]!.starts_at = new Date(Date.now() - 86_400_000).toISOString();   // essai terminé
    const o = await dev.offersList(hdr(device, secret)) as { trial: { offered: boolean; state: string } };
    expect(o.trial).toMatchObject({ offered: false, state: 'used' });
    const again = await dev.trial(hdr(device, secret)) as { trialStarted: boolean; trialDenied: { reason: string } };
    expect(again.trialStarted).toBe(false); expect(again.trialDenied.reason).toBe('already_had_trial');
    expect(db.tables.device_activations!.length).toBe(1);
    const b = await newDevice(); await devices.setBlocked(ADMIN, b.device.id, true);
    expect(((await dev.offersList(hdr(b.device, b.secret))) as { trial: { state: string } }).trial.state).toBe('blocked');
  });

  // ── Test gratuit fourni par le panel : une ligne de 24 h créée à la demande
  const panelCfg = { enabled: true, days: 1, connectionId: null, bouquetId: null, source: 'panel' as const, panelPackageId: '101', panelTemplateId: '1028', panelCountry: null };
  const hdrOf = (d: { device_id: string }, secret: string, ip = '7.7.7.7') => ({ headers: { 'x-device-id': d.device_id, 'x-device-secret': secret }, ip } as never);

  it('G1. Clic « Obtenir mon test gratuit » : ligne de 24 h créée au panel, chiffrée, activée, chaînes visibles, code revendeur intact, une seule ligne par appareil', async () => {
    const dev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    const { device, secret } = await newDevice();
    expect(((await dev.offersList(hdrOf(device, secret))) as { trial: { state: string } }).trial.state).toBe('not_configured');
    await activations.saveTrialSettings(ADMIN, panelCfg);
    expect(((await dev.offersList(hdrOf(device, secret))) as { trial: { state: string; offered: boolean } }).trial).toMatchObject({ state: 'available', offered: true });   // le bouton s'affiche
    expect(panelCalls.length).toBe(0);                                                            // consulter l'offre ne crée rien chez le panel
    const r = await dev.trial(hdrOf(device, secret)) as { status: string; entitled: boolean; trialStarted: boolean; activationCode: string; secondsLeft: number };
    expect(r).toMatchObject({ status: 'trial_active', entitled: true, trialStarted: true });
    expect(r.secondsLeft).toBeGreaterThan(86_400 - 60); expect(r.secondsLeft).toBeLessThanOrEqual(86_400);
    expect(panelCalls.length).toBe(1);
    expect(panelCalls[0]!.get('package_id')).toBe('101'); expect(panelCalls[0]!.get('template_id')).toBe('1028');
    expect(db.tables.device_activations![0]).toMatchObject({ kind: 'trial', source: 'trial_auto', connection_id: null });
    expect(await connections.list()).toEqual([]);                                                 // pas de connexion permanente
    expect(db.tables.payments ?? []).toEqual([]);
    const ent = await activations.entitlementFor((await devices.byId(device.id))!, new Date());
    expect((await catalog.categories(ent.connectionId!, 'live', null)).length).toBeGreaterThan(0);
    expect((await player.play(device, { type: 'live', id: '101' }, ctx(), new Date())).playUrl).toContain('/play/');
    const ext = db.tables.external_playlists![0]!;
    expect(String(ext.secret_enc)).not.toContain(XPASS); expect(String(ext.secret_enc).length).toBeGreaterThan(40);
    const dump = JSON.stringify([db.tables, r]);
    expect(dump).not.toContain(XPASS); expect(dump).not.toContain('test-key');                     // ni mot de passe ni clé API
    expect(r.activationCode).toBe(device.activation_code); expect(db.tables.retired_activation_codes ?? []).toEqual([]);   // code du revendeur intact
    // un second clic ne crée pas une seconde ligne
    const again = await dev.trial(hdrOf(device, secret)) as { trialStarted: boolean };
    expect(again.trialStarted).toBe(false); expect(panelCalls.length).toBe(1);
  });

  it('G2. Panel en échec : message clair, aucun test consommé, rien d’enregistré ; le client peut réessayer ; double clic = une seule ligne', async () => {
    const dev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    await activations.saveTrialSettings(ADMIN, panelCfg);
    const { device, secret } = await newDevice();
    for (const mode of ['refuse', 'down'] as const) {
      panelMode = mode;
      const r = await dev.trial(hdrOf(device, secret)) as { trialStarted: boolean; trialDenied: { reason: string; message: string } };
      expect(r.trialStarted).toBe(false); expect(r.trialDenied.reason).toBe('panel_error'); expect(r.trialDenied.message).not.toContain('test-key');
    }
    expect(db.tables.device_activations ?? []).toEqual([]); expect(db.tables.external_playlists ?? []).toEqual([]);
    expect(((await dev.offersList(hdrOf(device, secret))) as { trial: { state: string } }).trial.state).toBe('available');   // toujours éligible
    panelMode = 'ok'; panelCalls.length = 0;
    const both = await Promise.all([dev.trial(hdrOf(device, secret)), dev.trial(hdrOf(device, secret))]) as { trialStarted: boolean }[];
    expect(both.filter((x) => x.trialStarted).length).toBe(1); expect(panelCalls.length).toBe(1);
    expect(db.tables.device_activations!.length).toBe(1);
  });

  it('G3. Clé API absente côté serveur : configuration refusée, état « non configuré » (pas de bouton) ; packages listés sans exposer la clé', async () => {
    const panel = new PanelService();
    expect((await panel.packages()).find((p) => p.id === '101')).toMatchObject({ name: 'EAGLE_24HOURS', credits: 0 });
    expect((await panel.templates())[0]).toMatchObject({ id: '1028', title: 'EAGLE_LITE' });
    await activations.saveTrialSettings(ADMIN, panelCfg);
    delete process.env.ELG_API_KEY;
    const { device, secret } = await newDevice();
    const dev = new DeviceController(devices, activations, connections, offers, purchases, panelTrial);
    expect(((await dev.offersList(hdrOf(device, secret))) as { trial: { state: string; offered: boolean } }).trial).toMatchObject({ state: 'not_configured', offered: false });
    await expect(activations.saveTrialSettings(ADMIN, panelCfg)).rejects.toThrow(/clé API/);
    await expect(panel.packages()).rejects.toThrow(/pas configuré/);
    process.env.ELG_API_KEY = 'test-key';
  });
});
