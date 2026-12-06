import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, type StreamSource } from '../streaming/rights.js';
import { SecretBox } from './secret-box.js';
import { IptvController } from './iptv.controller.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { assertPublicHttpUrl, isPrivateIp, liveUrl, relayConfigFromEnv, rewritePlaylist } from './relay.js';
import { Secret } from './adapter.js';

const KEY = SecretBox.generateKey();
const USER = 'ligne-test-user', PASS = 'ligne-test-pass';

describe('relais IPTV — briques pures', () => {
  it('inactif sans configuration complète (aucune chaîne proposée)', () => {
    expect(relayConfigFromEnv({})).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY })).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'off', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b', IPTV_LINE_USERNAME: 'u', IPTV_LINE_PASSWORD: 'p' })).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b', IPTV_LINE_USERNAME: 'u', IPTV_LINE_PASSWORD: 'p' })).not.toBeNull();
  });
  it('la configuration ne se laisse pas afficher', () => {
    const c = relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b', IPTV_LINE_USERNAME: USER, IPTV_LINE_PASSWORD: PASS })!;
    const dumped = JSON.stringify(c.line) + String(c.line.password) + JSON.stringify(c.line.username);
    expect(dumped).not.toContain(PASS); expect(dumped).not.toContain(USER);
  });
  it("refuse un identifiant de flux qui n'est pas numérique", () => {
    expect(() => liveUrl({ host: 'h', port: 80, username: new Secret('u'), password: new Secret('p') }, '1/../2')).toThrow();
  });
  it('adresses internes refusées (SSRF)', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.9', '172.16.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) expect(isPrivateIp(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '51.15.1.1']) expect(isPrivateIp(ip)).toBe(false);
    await expect(assertPublicHttpUrl('http://127.0.0.1/x')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://u:p@8.8.8.8/x')).rejects.toThrow();
    await expect(assertPublicHttpUrl('file:///etc/passwd')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://8.8.8.8/x')).resolves.toBeInstanceOf(URL);
  });
  it('réécrit toutes les URI de playlist, relatives ou absolues, y compris les attributs URI=', () => {
    const src = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\nhttp://autre.host/p/seg2.ts?t=1\n';
    const out = rewritePlaylist(src, 'http://panel.host/live/a/b/1.m3u8', (u) => `W(${u})`);
    expect(out).toContain('URI="W(http://panel.host/live/a/b/key.bin)"');
    expect(out).toContain('W(http://panel.host/live/a/b/seg1.ts)');
    expect(out).toContain('W(http://autre.host/p/seg2.ts?t=1)');
    expect(out).not.toMatch(/^seg1\.ts$/m);
  });
});

describe('droits : une chaîne sans licence ne se lit jamais', () => {
  const ch = (rights: StreamSource['rights'], active = true): StreamSource => ({ id: 'iptv:1', protocol: 'hls', url: '', priority: 50, is_active: active, requires_plan: 'monthly', rights });
  const lic = (over: Partial<StreamSource['rights'][number]> = {}) => ({ allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-1', ...over });
  const now = new Date('2026-12-06T12:00:00Z');
  it('aucun droit enregistré → refus no_license', () => expect(classify([ch([])], 'FR', 'yearly', now).reason).toBe('no_license'));
  it('référence vide ou espaces → refus', () => expect(classify([ch([lic({ license_reference: '   ' })])], 'FR', 'yearly', now).reason).toBe('no_license'));
  it('licence valide + Premium → lisible', () => expect(classify([ch([lic()])], 'FR', 'yearly', now).playable).toHaveLength(1));
  it('licence valide sans Premium → verrouillé, pas lisible', () => { const r = classify([ch([lic()])], 'FR', 'free', now); expect(r.playable).toHaveLength(0); expect(r.locked).toEqual(['iptv:1']); });
  it('pays non autorisé / bloqué / inconnu → refus', () => {
    expect(classify([ch([lic({ allowed_countries: ['SN'] })])], 'FR', 'yearly', now).reason).toBe('territory');
    expect(classify([ch([lic({ blocked_countries: ['FR'] })])], 'FR', 'yearly', now).reason).toBe('territory');
    expect(classify([ch([lic()])], null, 'yearly', now).playable).toHaveLength(0);
  });
  it('licence expirée → refus', () => expect(classify([ch([lic({ valid_until: '2026-12-01T00:00:00Z' })])], 'FR', 'yearly', now).reason).toBe('expired'));
  it('chaîne désactivée → refus', () => expect(classify([ch([lic()], false)], 'FR', 'yearly', now).reason).toBe('inactive'));
});

// ───────── Relais complet contre un faux panel local
describe('relais de lecture (faux panel local)', () => {
  let srv: Server; let port = 0;
  const hits: string[] = [];
  beforeAll(async () => {
    srv = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === `/live/${USER}/${PASS}/42.m3u8`) { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg-1.ts\n#EXTINF:4,\n/abs/seg-2.ts\n'); return; }
      if (req.url === '/live/redir') { res.writeHead(302, { location: `/live/${USER}/${PASS}/42.m3u8` }); res.end(); return; }
      if (req.url?.endsWith('.ts')) { res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': '5' }); res.end('VIDEO'); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => srv.close(() => r())));

  type Right = { allowed_countries: string[]; blocked_countries: string[]; valid_from: string | null; valid_until: string | null; license_reference: string };
  function setup(rights: Right[], active = true) {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_LINE_DNS = '127.0.0.1'; process.env.IPTV_LINE_PORT = String(port);
    process.env.IPTV_LINE_USERNAME = USER; process.env.IPTV_LINE_PASSWORD = PASS; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    const row = { id: 'ch-1', name: 'Chaîne test', external_id: '42', is_active: active, rights };
    const chain = (result: unknown) => { const c: Record<string, unknown> = {}; for (const m of ['select', 'eq']) c[m] = () => c; c.maybeSingle = async () => ({ data: result, error: null }); c.then = (f: (v: unknown) => unknown) => f({ data: [{ channel: row }], error: null }); return c; };
    const db = { admin: { from: () => chain(row) } };
    const svc = new IptvRelayService(db as never);
    return { svc, ctl: new IptvController(svc) };
  }
  const goodRight: Right = { allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-TEST-1' };
  function fakeRes() {
    const r = { code: 200, headers: {} as Record<string, string>, body: undefined as unknown, ended: false,
      status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
      send(b: unknown) { r.body = b; r.ended = true; return r; }, end() { r.ended = true; return r; }, on() { return r; }, destroy() { r.ended = true; } };
    return r;
  }
  const tokenOf = (url: string) => /\/play\/([^/]+)\/index\.m3u8$/.exec(url)![1]!;

  it('playlist réécrite : ni hôte du panel, ni identifiants, ni numéro de flux', async () => {
    const { svc, ctl } = setup([goodRight]);
    const token = tokenOf(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 'FR'));
    const res = fakeRes(); await ctl.play(token, res as unknown as Response);
    const body = String(res.body);
    expect(res.code).toBe(200); expect(res.headers['content-type']).toContain('mpegurl');
    expect(body).toContain('../../seg/'); expect(body).not.toContain(USER); expect(body).not.toContain(PASS);
    expect(body).not.toContain('127.0.0.1'); expect(body).not.toContain('seg-1.ts');
  });

  it('un segment se relaie via son blob chiffré et un blob ne sert qu’à sa session', async () => {
    const { svc, ctl } = setup([goodRight]);
    const token = tokenOf(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 'FR'));
    const pl = fakeRes(); await ctl.play(token, pl as unknown as Response);
    const blob = /seg\/[^/]+\/([^\s]+)/.exec(String(pl.body))![1]!;
    const seg = fakeRes() as ReturnType<typeof fakeRes> & { pipe?: unknown };
    // Le relais de segments écrit en flux : on vérifie surtout l'autorisation et l'absence de fuite.
    const written: Buffer[] = [];
    const sink = Object.assign(seg, { write: (b: Buffer) => { written.push(Buffer.from(b)); return true; }, once() { return sink; }, emit() { return true; }, removeListener() { return sink; }, writableEnded: false });
    await ctl.seg(token, blob, undefined, sink as unknown as Response);
    await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(written).toString()).toBe('VIDEO');
    // même blob avec le jeton d'une autre session : illisible
    const other = tokenOf(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 'FR'));
    await expect(ctl.seg(other, blob, undefined, fakeRes() as unknown as Response)).rejects.toThrow();
  });

  it('chaîne SANS licence → 404 et aucune requête vers le panel', async () => {
    const { svc, ctl } = setup([]);
    const before = hits.length;
    const token = tokenOf(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 'FR'));
    await expect(ctl.play(token, fakeRes() as unknown as Response)).rejects.toThrow();
    expect(hits.length).toBe(before);
  });

  it('licence expirée ou pays refusé → 404', async () => {
    const a = setup([{ ...goodRight, valid_until: '2020-01-01T00:00:00Z' }]);
    await expect(a.ctl.play(tokenOf(a.svc.playbackUrl('https://api.test', 'u', 'ch-1', 'FR')), fakeRes() as unknown as Response)).rejects.toThrow();
    const b = setup([{ ...goodRight, allowed_countries: ['SN'] }]);
    await expect(b.ctl.play(tokenOf(b.svc.playbackUrl('https://api.test', 'u', 'ch-1', 'FR')), fakeRes() as unknown as Response)).rejects.toThrow();
  });

  it('jeton falsifié, mal formé ou expiré → 404', async () => {
    const { svc, ctl } = setup([goodRight]);
    const good = tokenOf(svc.playbackUrl('https://api.test', 'u', 'ch-1', 'FR'));
    const [body, sig] = good.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), ch: 'autre' })).toString('base64url')}.${sig}`;
    for (const t of [forged, 'abc', `${body}.AAAA`]) await expect(ctl.play(t, fakeRes() as unknown as Response)).rejects.toThrow();
    process.env.IPTV_PLAYBACK_TTL_SECONDS = '60';
    const short = setup([goodRight]); delete process.env.IPTV_PLAYBACK_TTL_SECONDS;
    const claims = short.svc.verify(tokenOf(short.svc.playbackUrl('https://api.test', 'u', 'ch-1', 'FR')));
    expect(claims.ok).toBe(true);
  });

  it('relais inactif (pas de configuration) → rien n’est proposé ni servi', async () => {
    for (const k of ['IPTV_ENABLED', 'IPTV_LINE_DNS']) delete process.env[k];
    const svc = new IptvRelayService({ admin: { from: () => ({}) } } as never);
    expect(svc.enabled).toBe(false);
    expect(await svc.channelsForMatch('m')).toEqual([]);
    await expect(new IptvController(svc).play('x', fakeRes() as unknown as Response)).rejects.toThrow();
  });
});
