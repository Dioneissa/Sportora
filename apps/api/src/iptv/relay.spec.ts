import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { IncomingHttpHeaders } from 'node:http';
import type { Response } from 'express';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeDb } from '../tv/testing/fake-db.js';
import { SecretBox } from './secret-box.js';
import { IptvController } from './iptv.controller.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { assertPublicHttpUrl, isPrivateIp, liveUrl, relayConfigFromEnv, rewritePlaylist } from './relay.js';
import { Secret } from './adapter.js';

const KEY = SecretBox.generateKey();
const USER = 'ligne-test-user', PASS = 'ligne-test-pass';

describe('relais IPTV — briques pures', () => {
  it('inactif sans clé ; ligne de panel facultative mais tout-ou-rien', () => {
    expect(relayConfigFromEnv({})).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'off', IPTV_SECRET_KEY: KEY })).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'on' })).toBeNull();
    const urlOnly = relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY });
    expect(urlOnly).not.toBeNull(); expect(urlOnly!.line).toBeNull();
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b' })).toBeNull(); // ligne à moitié renseignée
    expect(relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b', IPTV_LINE_USERNAME: 'u', IPTV_LINE_PASSWORD: 'p' })!.line).not.toBeNull();
  });
  it('la configuration ne se laisse pas afficher', () => {
    const c = relayConfigFromEnv({ IPTV_ENABLED: 'on', IPTV_SECRET_KEY: KEY, IPTV_LINE_DNS: 'a.b', IPTV_LINE_USERNAME: USER, IPTV_LINE_PASSWORD: PASS })!;
    const dumped = JSON.stringify(c.line) + String(c.line!.password) + JSON.stringify(c.line!.username);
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
  });
});

// ───────── Relais complet contre un faux fournisseur local (HLS, DASH, panneau)
describe('relais de lecture (faux fournisseur local)', () => {
  let srv: Server; let port = 0; let cdnSrv: Server; let cdnPort = 0; let strangerSrv: Server; let strangerPort = 0;
  const hits: string[] = [];
  const cdnHits: { path: string; headers: IncomingHttpHeaders }[] = [];
  const strangerHits: { path: string; headers: IncomingHttpHeaders }[] = [];
  let dashProfileHeaders: Record<string, string | string[] | undefined> = {};
  let hlsOriginHeaders: IncomingHttpHeaders = {};
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = req.url ?? ''; hits.push(u);
      if (u.startsWith('/v1/iptv/play/synthetic-playback-token/index.m3u8')) { res.writeHead(456).end('provider refusal'); return; }
      if (u === '/dash/redirect.mpd') { res.writeHead(302, { location: '/cdn/account/manifest.mpd?manifest_token=synthetic-dash-token' }).end(); return; }
      if (u === '/dash/redirect-signed.mpd') { res.writeHead(302, { location: '/cdn/account/signed-manifest.mpd?manifest_token=synthetic-dash-token' }).end(); return; }
      if (u === '/cdn/account/signed-manifest.mpd?manifest_token=synthetic-dash-token') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>media/?token=synthetic-base-token</BaseURL><Period><AdaptationSet><SegmentTemplate timescale="1" media="template/$Number$-$Time$.m4s" initialization="template/init.mp4"><SegmentTimeline><S t="10" d="5" r="1"/></SegmentTimeline></SegmentTemplate></AdaptationSet><AdaptationSet><SegmentList><Initialization sourceURL="list/init.mp4"/><SegmentURL media="list/one.m4s"/><SegmentURL media="list/two.m4s"/></SegmentList></AdaptationSet></Period></MPD>'); return; }
      if (u === '/dash/signed-segment.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>media/</BaseURL><Period><SegmentList><SegmentURL media="signed/one.m4s?token=synthetic-resource-token"/></SegmentList></Period></MPD>'); return; }
      if (u === '/dash/signed-template.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>media/</BaseURL><Period><SegmentTemplate media="template/$Number$-$Time$.m4s?token=synthetic-template-token"><SegmentTimeline><S t="10" d="5" r="1"/></SegmentTimeline></SegmentTemplate></Period></MPD>'); return; }
      if (u.startsWith('/dash/media/signed/one.m4s?token=synthetic-resource-token')) { res.writeHead(200, { 'content-type': 'video/mp4' }).end('SIGNED-SEGMENT'); return; }
      if (u === '/dash/media/template/1-10.m4s?token=synthetic-template-token') { res.writeHead(200, { 'content-type': 'video/mp4' }).end('SIGNED-TEMPLATE'); return; }
      if (u === '/cdn/account/manifest.mpd?manifest_token=synthetic-dash-token') {
        res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>media/</BaseURL><Period><AdaptationSet><SegmentTemplate timescale="1" media="template/$Number$-$Time$.m4s" initialization="template/init.mp4"><SegmentTimeline><S t="10" d="5" r="1"/></SegmentTimeline></SegmentTemplate></AdaptationSet><AdaptationSet><SegmentList><Initialization sourceURL="list/init.mp4"/><SegmentURL media="list/one.m4s"/><SegmentURL media="list/two.m4s"/></SegmentList></AdaptationSet></Period></MPD>'); return;
      }
      if (u.startsWith('/cdn/account/media/')) { res.writeHead(200, { 'content-type': 'video/mp4' }).end(`DASH:${u}`); return; }
      if (u === '/hls/cross-origin.m3u8') {
        hlsOriginHeaders = req.headers;
        res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' });
        res.end(`#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="http://127.0.0.1:${cdnPort}/key.bin"\n#EXTINF:4,\nhttp://127.0.0.1:${cdnPort}/segment.ts\n#EXTINF:4,\nhttp://127.0.0.1:${cdnPort}/redirect.ts\n`); return;
      }
      if (u === '/dash/profile.mpd') { dashProfileHeaders = req.headers; res.writeHead(200, { 'content-type': 'application/dash+xml' }); res.end('<MPD><Period/></MPD>'); return; }
      if (u === '/dash/refused.mpd') { res.writeHead(456).end('provider refusal'); return; }
      if (u === '/dash/empty.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end(); return; }
      if (u === '/dash/malformed.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><Period></MPD>'); return; }
      if (u === '/dash/malformed-attrs.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD id=><Period/></MPD>'); return; }
      if (u === '/dash/malformed-entity.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><Period id="a&bogus;"/></MPD>'); return; }
      if (u === '/dash/multiple-roots.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD/><MPD/>'); return; }
      if (u === '/dash/fake-root.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<FakeMPD><Period/></FakeMPD>'); return; }
      if (u === '/dash/representative.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static"><!-- fixture représentative --><Period id="p0"><AdaptationSet><Representation id="v1" bandwidth="100000"><BaseURL>video/</BaseURL><SegmentTemplate media="$Number$.m4s" initialization="init.mp4"/><SupplementalProperty schemeIdUri="urn:test" value="fixture"/></Representation><EventStream><Event><![CDATA[marker]]></Event></EventStream></AdaptationSet></Period></MPD>'); return; }
      if (u === '/dash/segments.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>v/</BaseURL><Period><SegmentTemplate media="$Number$.m4s" initialization="init.mp4"/><SegmentList><SegmentURL media="one.m4s"/></SegmentList></Period></MPD>'); return; }
      if (u === `/live/${USER}/${PASS}/42.m3u8`) { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg-1.ts\n#EXTINF:4,\n/abs/seg-2.ts\n'); return; }
      if (u === '/hls/ok.m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }); res.end('#EXTM3U\n#EXTINF:4,\nseg-9.ts\n'); return; }
      if (u === '/hls/broken.m3u8') { res.writeHead(500).end(); return; }
      if (u === '/dash/manifest.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }); res.end('<MPD><Period><AdaptationSet><SegmentTemplate media="v/$Number$.m4s" initialization="v/init.mp4"/></AdaptationSet></Period></MPD>'); return; }
      if (u === '/dash/abs.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }); res.end('<MPD><BaseURL>https://cdn.autre/x/</BaseURL></MPD>'); return; }
      if (u === '/dash/abs-encoded.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><x:BaseURL xmlns:x="urn:test">https&#58;&#47;&#47;cdn.autre/x/</x:BaseURL></MPD>'); return; }
      if (u === '/dash/abs-http.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><BaseURL>http://cdn.autre/x/</BaseURL></MPD>'); return; }
      if (u === '/dash/abs-cdata.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><x:BaseURL xmlns:x="urn:test"><![CDATA[https://cdn.autre/x/]]></x:BaseURL></MPD>'); return; }
      if (u === '/dash/absolute-segment.mpd') { res.writeHead(200, { 'content-type': 'application/dash+xml' }).end('<MPD><Period><SegmentList><SegmentURL media="https&#58;&#47;&#47;cdn.autre/segment.m4s?token=synthetic-secret"/></SegmentList></Period></MPD>'); return; }
      if (u.startsWith('/dash/v/')) { res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '5' }); res.end('DASH1'); return; }
      if (u.endsWith('.ts')) { res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': '5' }); res.end('VIDEO'); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
    strangerSrv = createServer((req, res) => { strangerHits.push({ path: req.url ?? '', headers: req.headers }); res.writeHead(200, { 'content-type': 'video/mp2t' }).end('CDN'); });
    await new Promise<void>((r) => strangerSrv.listen(0, '127.0.0.1', r));
    strangerPort = (strangerSrv.address() as AddressInfo).port;
    cdnSrv = createServer((req, res) => {
      const path = req.url ?? ''; cdnHits.push({ path, headers: req.headers });
      if (path === '/redirect.ts') { res.writeHead(302, { location: `http://127.0.0.1:${strangerPort}/final.ts` }).end(); return; }
      res.writeHead(200, { 'content-type': path === '/key.bin' ? 'application/octet-stream' : 'video/mp2t' }).end(path === '/key.bin' ? '0123456789abcdef' : 'CDN');
    });
    await new Promise<void>((r) => cdnSrv.listen(0, '127.0.0.1', r));
    cdnPort = (cdnSrv.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await Promise.all([srv, cdnSrv, strangerSrv].map((s) => new Promise<void>((r) => s.close(() => r()))));
  });

  type Right = { source_id: string | null; allowed_countries: string[]; blocked_countries: string[]; valid_from: string | null; valid_until: string | null; license_reference: string };
  const goodRight: Right = { source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-TEST-1' };
  const src = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'url', protocol: 'hls', priority: 100, is_active: true, requires_plan: null, drm_scheme: null, url: null, ...over });

  function setup(rights: Right[], sources: ReturnType<typeof src>[], opts: { active?: boolean; line?: boolean; privateUpstream?: boolean } = {}) {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = opts.privateUpstream === false ? 'off' : 'on';
    if (opts.line) { process.env.IPTV_LINE_DNS = '127.0.0.1'; process.env.IPTV_LINE_PORT = String(port); process.env.IPTV_LINE_USERNAME = USER; process.env.IPTV_LINE_PASSWORD = PASS; }
    else for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    const db = new FakeDb().seed('iptv_channels', [{ id: 'ch-1', name: 'Chaîne test', external_id: '42', is_active: opts.active ?? true, is_demo: false, requires_plan: 'free', sources, rights }]);
    const svc = new IptvRelayService(db as never);
    return { svc, ctl: new IptvController(svc) };
  }
  function fakeRes() {
    const written: Buffer[] = [];
    const r = { code: 200, headers: {} as Record<string, string>, body: undefined as unknown, written,
      status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
      send(b: unknown) { r.body = b; return r; }, end() { return r; }, on() { return r; }, once() { return r; }, emit() { return true; }, removeListener() { return r; }, destroy() {},
      write(b: Buffer) { written.push(Buffer.from(b)); return true; }, writableEnded: false };
    return r;
  }
  const asRes = (r: unknown) => r as unknown as Response;
  const tokenOf = (url: string) => /\/play\/([^/]+)\/index\.(?:m3u8|mpd)$/.exec(url)![1]!;
  const url = (p: string) => `http://127.0.0.1:${port}${p}`;
  const link = (svc: IptvRelayService, sid: string, proto: 'hls' | 'dash' = 'hls', cc = 'FR') => svc.playbackUrl('https://api.test', 'user-1', 'ch-1', sid, cc, proto);

  it('HLS par URL : playlist réécrite, ni hôte du fournisseur ni son chemin', async () => {
    const { svc, ctl } = setup([goodRight], [src('s1', { url: url('/hls/ok.m3u8') })]);
    const res = fakeRes(); await ctl.play(tokenOf(link(svc, 's1')), asRes(res));
    const body = String(res.body);
    expect(res.code).toBe(200); expect(res.headers['content-type']).toContain('mpegurl');
    expect(body).toContain('../../seg/'); expect(body).not.toContain('127.0.0.1'); expect(body).not.toContain('seg-9.ts'); expect(body).not.toContain('/hls/');
  });

  it('source du panel : identifiants et numéro de flux jamais visibles', async () => {
    const { svc, ctl } = setup([goodRight], [src('s1', { kind: 'panel', url: null })], { line: true });
    const res = fakeRes(); await ctl.play(tokenOf(link(svc, 's1')), asRes(res));
    const body = String(res.body);
    expect(res.code).toBe(200); expect(body).not.toContain(USER); expect(body).not.toContain(PASS); expect(body).not.toMatch(/42\.m3u8|\/42(?![A-Za-z0-9_-])/);
  });

  it('les logs du relais ne contiennent ni jeton de lecture ni paramètre sensible', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const upstream = url('/v1/iptv/play/synthetic-playback-token/index.m3u8?access_token=synthetic-query-secret');
      const { svc, ctl } = setup([goodRight], [src('s1', { url: upstream })]);
      const result = fakeRes(); await ctl.play(tokenOf(link(svc, 's1')), asRes(result));
      expect(result.code).toBe(502);
      const emitted = warn.mock.calls.map(([message]) => String(message)).join('\n');
      expect(emitted).toContain('http_456');
      expect(emitted).not.toContain('synthetic-playback-token');
      expect(emitted).not.toContain('synthetic-query-secret');
    } finally { warn.mockRestore(); }
  });

  it('un segment se relaie via son blob chiffré ; un blob ne sert qu’à sa session', async () => {
    const { svc, ctl } = setup([goodRight], [src('s1', { url: url('/hls/ok.m3u8') })]);
    const token = tokenOf(link(svc, 's1'));
    const pl = fakeRes(); await ctl.play(token, asRes(pl));
    const blob = /seg\/[^/]+\/([^\s]+)/.exec(String(pl.body))![1]!;
    const seg = fakeRes(); await ctl.seg(token, blob, undefined, asRes(seg));
    await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(seg.written).toString()).toBe('VIDEO');
    await expect(ctl.seg(tokenOf(link(svc, 's1')), blob, undefined, asRes(fakeRes()))).rejects.toThrow();
  });

  it('HLS conserve l’origine source : segments et clés CDN, autorisés explicitement ou sans secrets ; redirection contrôlée', async () => {
    const secrets = ['hls-auth-secret', 'hls-cookie-secret', 'hls-token-secret'];
    const run = async (allowedOrigins: string[]) => {
      cdnHits.length = 0; strangerHits.length = 0; hlsOriginHeaders = {};
      const { svc, ctl } = setup([goodRight], []);
      svc.registerConnectionResolver(async () => ({
        url: url('/hls/cross-origin.m3u8'), secrets, direct: false, key: 'connection-hls',
        profile: { referer: 'https://portal.provider.test/authenticated', allowedOrigins, headers: { Authorization: `Bearer ${secrets[0]}`, Cookie: `session=${secrets[1]}`, 'X-Token': secrets[2], 'X-Region': 'FR' } },
      }));
      const token = svc.mintToken({ sub: 'dev:test', ch: 'cn:connection-hls', cn: 'connection-hls', it: 'live:42' });
      const pl = fakeRes(); await ctl.play(token, asRes(pl));
      const body = String(pl.body);
      const blobs = [...body.matchAll(/(?:URI="|\n)\.\.\/\.\.\/seg\/[^/]+\/([^"\r\n]+)/g)].map((m) => m[1]!);
      expect(blobs).toHaveLength(3); expect(body).not.toContain(secrets[0]);
      for (const blob of blobs) { const r = fakeRes(); await ctl.seg(token, blob, undefined, asRes(r)); }
      await new Promise((r) => setTimeout(r, 100));
      expect(hlsOriginHeaders.authorization).toBe(`Bearer ${secrets[0]}`);
      return { cdn: [...cdnHits], stranger: [...strangerHits] };
    };

    const untrusted = await run([]);
    expect(untrusted.cdn.map((x) => x.path)).toEqual(['/key.bin', '/segment.ts', '/redirect.ts']);
    for (const request of [...untrusted.cdn, ...untrusted.stranger]) {
      for (const h of ['authorization', 'cookie', 'x-token', 'x-region', 'referer']) expect(request.headers[h]).toBeUndefined();
      expect(JSON.stringify(request.headers)).not.toMatch(/hls-auth-secret|hls-cookie-secret|hls-token-secret/);
    }

    const trusted = await run([`http://127.0.0.1:${cdnPort}`]);
    expect(trusted.cdn).toHaveLength(3);
    for (const request of trusted.cdn) {
      expect(request.headers.authorization).toBe(`Bearer ${secrets[0]}`);
      expect(request.headers.cookie).toBe(`session=${secrets[1]}`);
      expect(request.headers['x-token']).toBe(secrets[2]);
      expect(request.headers.referer).toBe('https://portal.provider.test/authenticated');
    }
    expect(trusted.stranger).toHaveLength(1);
    for (const h of ['authorization', 'cookie', 'x-token', 'x-region', 'referer']) expect(trusted.stranger[0]!.headers[h]).toBeUndefined();
    expect(JSON.stringify(trusted.stranger[0]!.headers)).not.toMatch(/hls-auth-secret|hls-cookie-secret|hls-token-secret/);
  });

  it('bascule : la 1re source en panne répond 502, la 2e (priorité suivante) lit', async () => {
    const { svc, ctl } = setup([goodRight], [src('s1', { priority: 1, url: url('/hls/broken.m3u8') }), src('s2', { priority: 2, url: url('/hls/ok.m3u8') })]);
    const first = fakeRes(); await ctl.play(tokenOf(link(svc, 's1')), asRes(first)); expect(first.code).toBe(502);
    const second = fakeRes(); await ctl.play(tokenOf(link(svc, 's2')), asRes(second)); expect(second.code).toBe(200);
  });

  it('diagnostic : refus du fournisseur → code HTTP ; serveur injoignable → code fermé, sans adresse ni identifiant', async () => {
    const a = setup([goodRight], [src('s1', { url: url('/hls/broken.m3u8') })]);
    const refused = fakeRes(); await a.ctl.play(tokenOf(link(a.svc, 's1')), asRes(refused));
    expect(refused.code).toBe(502); expect(String(refused.body)).toMatch(/^provider_refused:\d{3}$/);
    const closed = await new Promise<number>((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); }); }); // port libre puis fermé
    const b = setup([goodRight], [src('s1', { url: `http://127.0.0.1:${closed}/x.m3u8` })]);
    const down = fakeRes(); await b.ctl.play(tokenOf(link(b.svc, 's1')), asRes(down));
    expect(down.code).toBe(502); expect(String(down.body)).toBe('provider_error:connexion_refusee');
    expect(String(down.body)).not.toMatch(/127\.0\.0\.1|x\.m3u8/);
  });

  it('DASH : manifeste relayé, segments relatifs servis, traversée de chemin refusée', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/manifest.mpd') })]);
    const token = tokenOf(link(svc, 'd1', 'dash'));
    const m = fakeRes(); await ctl.playDash(token, asRes(m));
    expect(m.code).toBe(200); expect(m.headers['content-type']).toContain('dash+xml'); expect(String(m.body)).toContain('SegmentTemplate');
    const s = fakeRes(); await ctl.dashFile(token, ['v', '1.m4s'], undefined, asRes(s));
    await new Promise((r) => setTimeout(r, 150));
    expect(Buffer.concat(s.written).toString()).toBe('DASH1');
    for (const bad of [['..', 'live', 'x'], ['v', '..%2f..%2fx'], ['v', '..'], ['']]) await expect(ctl.dashFile(token, bad, undefined, asRes(fakeRes()))).rejects.toThrow();
  });

  it('DASH redirigé : résout BaseURL, Template, Timeline, List, Initialization et query contre le MPD final', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/redirect-signed.mpd') })]);
    const token = tokenOf(link(svc, 'd1', 'dash'));
    const manifest = fakeRes(); await ctl.playDash(token, asRes(manifest));
    const xml = String(manifest.body);
    expect(manifest.code).toBe(200);
    expect(xml).toMatch(/<BaseURL>\/v1\/iptv\/dashbase\/[^/]+\/[^/]+\/\s*<\/BaseURL>/);
    expect(xml).not.toContain('synthetic-base-token');
    expect(xml).not.toContain('synthetic-dash-token');
    expect(xml).toContain('media="template/$Number$-$Time$.m4s"');
    expect(xml).toContain('<SegmentTimeline><S t="10" d="5" r="1"/></SegmentTimeline>');
    expect(xml).toContain('<SegmentURL media="list/one.m4s"/>');
    expect(xml).not.toContain('synthetic-dash-token');

    const baseBlob = /<BaseURL>\/v1\/iptv\/dashbase\/[^/]+\/([^/]+)\/\s*<\/BaseURL>/.exec(xml)?.[1];
    expect(baseBlob).toBeTruthy();
    const resources = [
      ['template', '1-10.m4s'], ['template', 'template', 'init.mp4'],
      ['list', 'init.mp4'], ['list', 'one.m4s'], ['list', 'two.m4s'],
    ];
    for (const path of resources) {
      const response = fakeRes();
      await ctl.dashBase(token, baseBlob!, path, undefined, asRes(response), path.at(-1) === '1-10.m4s' ? { rendition: 'main' } : {});
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(Buffer.concat(response.written).toString()).toContain('DASH:/cdn/account/media/');
    }
    for (const path of [
      '/cdn/account/media/template/1-10.m4s?token=synthetic-base-token&manifest_token=synthetic-dash-token&rendition=main',
      '/cdn/account/media/template/template/init.mp4?token=synthetic-base-token&manifest_token=synthetic-dash-token',
      '/cdn/account/media/list/init.mp4?token=synthetic-base-token&manifest_token=synthetic-dash-token',
      '/cdn/account/media/list/one.m4s?token=synthetic-base-token&manifest_token=synthetic-dash-token',
      '/cdn/account/media/list/two.m4s?token=synthetic-base-token&manifest_token=synthetic-dash-token',
    ]) expect(hits).toContain(path);
    expect(xml).not.toContain('/cdn/account/');
  });

  it('DASH masque le jeton d’une SegmentURL signée et transmet le paramètre au fournisseur', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/signed-segment.mpd') })]);
    const token = tokenOf(link(svc, 'd1', 'dash'));
    const manifest = fakeRes(); await ctl.playDash(token, asRes(manifest));
    const xml = String(manifest.body);
    expect(manifest.code).toBe(200);
    expect(xml).not.toContain('synthetic-resource-token');
    const blob = /<SegmentURL media="\/v1\/iptv\/dashasset\/[^/]+\/([^"/]+)"\/>/.exec(xml)?.[1];
    expect(blob).toBeTruthy();
    const segment = fakeRes(); await ctl.dashAsset(token, blob!, undefined, asRes(segment));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(Buffer.concat(segment.written).toString()).toBe('SIGNED-SEGMENT');
    expect(hits).toContain('/dash/media/signed/one.m4s?token=synthetic-resource-token');
  });

  it('DASH masque les paramètres d’un SegmentTemplate tout en substituant Number et Time', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/signed-template.mpd') })]);
    const token = tokenOf(link(svc, 'd1', 'dash'));
    const manifest = fakeRes(); await ctl.playDash(token, asRes(manifest));
    const xml = String(manifest.body);
    expect(manifest.code).toBe(200);
    expect(xml).not.toContain('synthetic-template-token');
    const route = /media="(\/v1\/iptv\/dashtemplate\/[^\"]+)"/.exec(xml)?.[1]?.replace(/&amp;/g, '&');
    expect(route).toBeTruthy();
    const blob = new URL(route!, 'https://sportora.test').pathname.split('/').at(-1)!;
    const segment = fakeRes(); await ctl.dashTemplate(token, blob, undefined, asRes(segment), { v0: '1', v1: '10' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(Buffer.concat(segment.written).toString()).toBe('SIGNED-TEMPLATE');
    expect(hits).toContain('/dash/media/template/1-10.m4s?token=synthetic-template-token');
  });

  it('DASH refuse une redirection vers une origine privée avant la seconde requête', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: 'https://8.8.8.8/manifest.mpd' })], { privateUpstream: false });
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret.mpd' } }));
    try {
      const manifest = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(manifest));
      expect(manifest.code).toBe(502);
      expect(String(manifest.body)).toBe('relay_error:adresse_refusee');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(String(manifest.body)).not.toContain('secret.mpd');
    } finally { fetch.mockRestore(); }
  });

  it('DASH valide le XML, refuse un manifeste vide ou mal formé, et normalise UTF-16 en UTF-8', async () => {
    for (const path of ['/dash/empty.mpd', '/dash/malformed.mpd', '/dash/malformed-attrs.mpd', '/dash/malformed-entity.mpd', '/dash/multiple-roots.mpd', '/dash/fake-root.mpd']) {
      const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url(path) })]);
      const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
      expect(m.code).toBe(502); expect(String(m.body)).toBe('relay_error:invalid_manifest');
    }
    const representative = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/representative.mpd') })]);
    const fixture = fakeRes(); await representative.ctl.playDash(tokenOf(link(representative.svc, 'd1', 'dash')), asRes(fixture));
    expect(fixture.code).toBe(200); expect(String(fixture.body)).toContain('xmlns="urn:mpeg:dash:schema:mpd:2011"'); expect(String(fixture.body)).toContain('<![CDATA[marker]]>');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<?xml version="1.0" encoding="UTF-16"?><MPD><Period/></MPD>', 'utf16le')]);
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/utf16.mpd') })]);
    const original = svc.fetchUpstream.bind(svc);
    svc.fetchUpstream = async () => ({ finalUrl: url('/dash/utf16.mpd'), res: new Response(utf16, { headers: { 'content-type': 'application/dash+xml' } }) });
    const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
    expect(m.code).toBe(200); expect(String(m.body)).toContain('<MPD>'); expect(String(m.body)).toContain('encoding="UTF-8"');
    svc.fetchUpstream = original;

    const badUtf8 = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/manifest.mpd') })]);
    badUtf8.svc.fetchUpstream = async () => ({ finalUrl: url('/dash/manifest.mpd'), res: new Response(new Uint8Array([0x3c, 0x4d, 0x50, 0x44, 0x3e, 0xff, 0x3c, 0x2f, 0x4d, 0x50, 0x44, 0x3e])) });
    const invalid = fakeRes(); await badUtf8.ctl.playDash(tokenOf(link(badUtf8.svc, 'd1', 'dash')), asRes(invalid));
    expect(invalid.code).toBe(502); expect(String(invalid.body)).toBe('relay_error:invalid_manifest_encoding');
  });

  it('DASH limite la lecture du manifeste et libère le flux quand il dépasse le maximum', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/manifest.mpd') })]);
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(2_000_001)); },
      cancel() { cancelled = true; },
    });
    svc.fetchUpstream = async () => ({ finalUrl: url('/dash/manifest.mpd'), res: new Response(stream, { status: 200 }) });
    const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
    expect(m.code).toBe(502); expect(String(m.body)).toBe('relay_error:manifest_too_large'); expect(cancelled).toBe(true); expect(stream.locked).toBe(false);
  });

  it('DASH distingue une erreur de lecture du corps de manifeste', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/manifest.mpd') })]);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(Object.assign(new Error('socket dropped'), { code: 'ECONNRESET' })); },
    });
    svc.fetchUpstream = async () => ({ finalUrl: url('/dash/manifest.mpd'), res: new Response(stream) });
    const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
    expect(m.code).toBe(502); expect(String(m.body)).toBe('provider_error:reseau'); expect(stream.locked).toBe(false);
  });

  it('DASH conserve les URI SegmentTemplate et SegmentURL sous le chemin du jeton', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/segments.mpd') })]);
    const token = tokenOf(link(svc, 'd1', 'dash'));
    const m = fakeRes(); await ctl.playDash(token, asRes(m));
    expect(m.code).toBe(200);
    const templateUrl = new URL('v/12.m4s', `https://sportora.test/iptv/play/${token}/index.mpd`);
    const segmentUrl = new URL('v/one.m4s', `https://sportora.test/iptv/play/${token}/index.mpd`);
    expect(templateUrl.pathname).toContain(`/iptv/play/${token}/v/12.m4s`);
    expect(segmentUrl.pathname).toContain(`/iptv/play/${token}/v/one.m4s`);
    const seg = fakeRes(); await ctl.dashFile(token, ['v', 'one.m4s'], undefined, asRes(seg));
    const templated = fakeRes(); await ctl.dashFile(token, ['v', '12.m4s'], undefined, asRes(templated));
    await new Promise((r) => setTimeout(r, 100)); expect(Buffer.concat(seg.written).toString()).toBe('DASH1'); expect(Buffer.concat(templated.written).toString()).toBe('DASH1');
  });

  it('DASH à BaseURL absolue : refusé (il contournerait le relais)', async () => {
    for (const path of ['/dash/abs.mpd', '/dash/abs-http.mpd', '/dash/abs-encoded.mpd', '/dash/abs-cdata.mpd']) {
      const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url(path) })]);
      const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m)); expect(m.code).toBe(502);
      expect(String(m.body)).toBe('relay_error:absolute_base_url');
    }
  });

  it('DASH refuse les URI de segments absolues, y compris encodées, sans renvoyer le jeton', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/absolute-segment.mpd') })]);
    const manifest = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(manifest));
    expect(manifest.code).toBe(502);
    expect(String(manifest.body)).toBe('relay_error:absolute_resource_url');
    expect(String(manifest.body)).not.toContain('synthetic-secret');
    expect(hits).not.toContain('/segment.m4s?token=synthetic-secret');
  });

  it('DASH connexion appareil : applique le profil fournisseur au manifeste et conserve le jeton de session', async () => {
    const { svc, ctl } = setup([goodRight], []);
    svc.registerConnectionResolver(async () => ({
      url: url('/dash/profile.mpd'), secrets: ['session-secret'], direct: false, key: 'connection-1',
      profile: { userAgent: 'SPORTORA-DASH-Test/1.0', headers: { Authorization: 'Bearer session-secret', Cookie: 'session=cookie-secret', 'X-Token': 'token-secret', 'X-Api-Key': 'api-key-secret', 'X-Region': 'FR' } },
    }));
    const token = svc.mintToken({ sub: 'dev:test', ch: 'cn:connection-1', cn: 'connection-1', it: 'live:42' });
    const m = fakeRes(); await ctl.playDash(token, asRes(m));
    expect(m.code).toBe(200);
    expect(dashProfileHeaders['user-agent']).toBe('SPORTORA-DASH-Test/1.0');
    expect(dashProfileHeaders.authorization).toBe('Bearer session-secret');
    expect(dashProfileHeaders.cookie).toBe('session=cookie-secret');
    expect(dashProfileHeaders['x-token']).toBe('token-secret');
    expect(dashProfileHeaders['x-api-key']).toBe('api-key-secret');
    expect(dashProfileHeaders['x-region']).toBe('FR');
    for (const secret of ['session-secret', 'cookie-secret', 'token-secret', 'api-key-secret']) expect(String(m.body)).not.toContain(secret);
  });

  it('DASH distingue un refus fournisseur HTTP 456 du refus interne de BaseURL', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: url('/dash/refused.mpd') })]);
    const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
    expect(m.code).toBe(502);
    expect(String(m.body)).toBe('provider_refused:456');
    expect(String(m.body)).not.toContain('provider refusal');
    for (const secret of [USER, PASS, 'session-secret', 'token-secret']) expect(String(m.body)).not.toContain(secret);
  });

  it('DASH identifie un protocole refusé par la garde SSRF comme erreur interne SPORTORA', async () => {
    const { svc, ctl } = setup([goodRight], [src('d1', { protocol: 'dash', url: 'ftp://example.test/manifest.mpd' })]);
    const m = fakeRes(); await ctl.playDash(tokenOf(link(svc, 'd1', 'dash')), asRes(m));
    expect(m.code).toBe(502);
    expect(String(m.body)).toBe('relay_error:adresse_refusee');
    expect(String(m.body)).not.toContain('provider_error');
  });

  it('DASH conserve le contrôle de connexion et refuse une activation devenue indisponible', async () => {
    const { svc, ctl } = setup([goodRight], []);
    svc.registerConnectionResolver(async () => null);
    const token = svc.mintToken({ sub: 'dev:test', ch: 'cn:connection-1', cn: 'connection-1', it: 'live:42' });
    const before = hits.length;
    await expect(ctl.playDash(token, asRes(fakeRes()))).rejects.toThrow();
    expect(hits.length).toBe(before);
  });

  it('DASH refuse un jeton expiré et une activation révoquée avant la requête de segment suivante', async () => {
    const { svc, ctl } = setup([goodRight], []);
    const expired = svc.mintToken({ sub: 'dev:test', ch: 'cn:connection-1', cn: 'connection-1', it: 'live:42' }, -1);
    await expect(ctl.playDash(expired, asRes(fakeRes()))).rejects.toThrow();

    let activated = true;
    svc.connRecheckMs = 0;
    svc.registerConnectionResolver(async () => activated ? ({ url: url('/dash/manifest.mpd'), secrets: [], direct: false }) : null);
    const token = svc.mintToken({ sub: 'dev:test', ch: 'cn:connection-1', cn: 'connection-1', it: 'live:42' });
    const manifest = fakeRes(); await ctl.playDash(token, asRes(manifest)); expect(manifest.code).toBe(200);
    activated = false;
    await expect(ctl.dashFile(token, ['v', '1.m4s'], undefined, asRes(fakeRes()))).rejects.toThrow();
  });

  it('chaîne SANS licence → 404 et aucune requête vers le fournisseur', async () => {
    const { svc, ctl } = setup([], [src('s1', { url: url('/hls/ok.m3u8') })]);
    const before = hits.length;
    await expect(ctl.play(tokenOf(link(svc, 's1')), asRes(fakeRes()))).rejects.toThrow();
    expect(hits.length).toBe(before);
  });

  it('licence expirée, pays refusé ou chaîne désactivée → 404', async () => {
    const a = setup([{ ...goodRight, valid_until: '2020-01-01T00:00:00Z' }], [src('s1', { url: url('/hls/ok.m3u8') })]);
    await expect(a.ctl.play(tokenOf(link(a.svc, 's1')), asRes(fakeRes()))).rejects.toThrow();
    const b = setup([{ ...goodRight, allowed_countries: ['SN'] }], [src('s1', { url: url('/hls/ok.m3u8') })]);
    await expect(b.ctl.play(tokenOf(link(b.svc, 's1')), asRes(fakeRes()))).rejects.toThrow();
    const c = setup([goodRight], [src('s1', { url: url('/hls/ok.m3u8') })], { active: false });
    await expect(c.ctl.play(tokenOf(link(c.svc, 's1')), asRes(fakeRes()))).rejects.toThrow();
  });

  it('un droit visant une AUTRE source ne couvre pas celle-ci', async () => {
    const { svc, ctl } = setup([{ ...goodRight, source_id: 'autre' }], [src('s1', { url: url('/hls/ok.m3u8') })]);
    await expect(ctl.play(tokenOf(link(svc, 's1')), asRes(fakeRes()))).rejects.toThrow();
  });

  it('jeton falsifié ou mal formé → 404', async () => {
    const { svc, ctl } = setup([goodRight], [src('s1', { url: url('/hls/ok.m3u8') })]);
    const good = tokenOf(link(svc, 's1')); const [body, sig] = good.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), ch: 'autre' })).toString('base64url')}.${sig}`;
    for (const t of [forged, 'abc', `${body}.AAAA`]) await expect(ctl.play(t, asRes(fakeRes()))).rejects.toThrow();
  });

  it('relais inactif → rien n’est servi', async () => {
    delete process.env.IPTV_ENABLED;
    const svc = new IptvRelayService(new FakeDb() as never);
    expect(svc.enabled).toBe(false);
    await expect(new IptvController(svc).play('x', asRes(fakeRes()))).rejects.toThrow();
  });
});
