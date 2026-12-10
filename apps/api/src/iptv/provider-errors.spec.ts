import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDb } from '../tv/testing/fake-db.js';
import { SecretBox } from './secret-box.js';
import { IptvController } from './iptv.controller.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { diagnoseStatus } from './diagnose.js';

const KEY = SecretBox.generateKey();

/** Classification des échecs : un refus du FOURNISSEUR (code amont) n'est jamais confondu avec une erreur interne du relais. */
describe('Refus fournisseur et erreurs du relais (faux fournisseur local, réponses synthétiques)', () => {
  let srv: Server; let port = 0;
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = (req.url ?? '').split('?')[0]!;
      const m = /^\/refuse\/(\d{3})\.m3u8$/.exec(u);
      if (m) { res.writeHead(Number(m[1]), { 'content-type': 'text/plain' }).end('corps du fournisseur : identifiants=secret-user:secret-pass'); return; }
      if (u === '/ok.m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXTINF:4,\nseg-1.ts\n'); return; }
      if (u === '/drop.m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl', 'content-length': '900' }); res.write('#EXTM3U\n'); setTimeout(() => res.socket?.destroy(), 15); return; }
      if (u === '/reset.m3u8') { req.socket.destroy(); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as AddressInfo).port;
  });
  afterAll(async () => { srv.closeAllConnections?.(); await new Promise<void>((r) => srv.close(() => r())); });

  function setup(path: string) {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    const right = { source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-ERR' };
    const sources = [{ id: 's1', kind: 'url', protocol: 'hls', priority: 100, is_active: true, requires_plan: null, drm_scheme: null, url: `http://127.0.0.1:${port}${path}` }];
    const db = new FakeDb().seed('iptv_channels', [{ id: 'ch-1', name: 'Chaîne', external_id: '42', is_active: true, is_demo: false, requires_plan: 'free', sources, rights: [right] }]);
    const svc = new IptvRelayService(db as never);
    const token = /\/play\/([^/]+)\/index\.m3u8$/.exec(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 's1', 'FR', 'hls'))![1]!;
    return { ctl: new IptvController(svc), token, svc };
  }
  function fakeRes() {
    const r = {
      code: 200, headers: {} as Record<string, string>, body: undefined as unknown, sends: 0, writableEnded: false,
      status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
      send(b: unknown) { r.sends++; r.body = b; r.writableEnded = true; return r; }, end() { r.sends++; r.writableEnded = true; return r; },
      on() { return r; }, off() { return r; },
    };
    return r;
  }
  const run = async (path: string) => { const { ctl, token } = setup(path); const res = fakeRes(); await ctl.play(token, res as unknown as Response); return res; };

  it('HTTP 456 renvoyé par le fournisseur : 502 provider_refused:456 (jamais un 456 fabriqué, jamais le corps du fournisseur)', async () => {
    const res = await run('/refuse/456.m3u8');
    expect(res.code).toBe(502); expect(res.sends).toBe(1); expect(String(res.body)).toBe('provider_refused:456');
    expect(String(res.body)).not.toContain('secret'); expect(res.code).not.toBe(456);
  });
  it.each([401, 403, 429, 503])('HTTP %i du fournisseur : code amont conservé, distinct d’une erreur du relais', async (status) => {
    const res = await run(`/refuse/${status}.m3u8`);
    expect(res.code).toBe(502); expect(String(res.body)).toBe(`provider_refused:${status}`); expect(String(res.body)).not.toMatch(/relay_error/);
  });
  it('HTTP 404 du fournisseur : 404 nu (le relais répond pareil quand l’accès est retiré)', async () => {
    const res = await run('/refuse/404.m3u8'); expect(res.code).toBe(404);
  });
  it('déconnexion pendant le chargement de la playlist : provider_error, pas provider_refused', async () => {
    const res = await run('/drop.m3u8'); expect(res.code).toBe(502); expect(String(res.body)).toMatch(/^provider_error:/); expect(String(res.body)).not.toMatch(/refused/);
  });
  it('connexion réinitialisée par le fournisseur : provider_error', async () => {
    const res = await run('/reset.m3u8'); expect(res.code).toBe(502); expect(String(res.body)).toMatch(/^provider_error:/);
  });
  it('jeton invalide ou relais refusé : erreur du relais (404), aucun code fournisseur inventé', async () => {
    const { ctl } = setup('/ok.m3u8'); const res = fakeRes();
    await expect(ctl.play('jeton-invalide', res as unknown as Response)).rejects.toBeTruthy();
    expect(res.sends).toBe(0);
  });
  it('le backend ne produit jamais lui-même un 456 : seul le statut amont est classé http_456', () => {
    expect(diagnoseStatus(456)).toBe('http_456'); expect(diagnoseStatus(502)).toBe('http_5xx'); expect(diagnoseStatus(429)).toBe('http_429'); expect(diagnoseStatus(418)).toBe('http_autre');
  });
});
