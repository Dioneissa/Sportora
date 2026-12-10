import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeDb } from '../tv/testing/fake-db.js';
import { SecretBox } from './secret-box.js';
import { IptvController } from './iptv.controller.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { isGenericContentType, mediaContentType, readBounded, startsLikePlaylist } from './relay.js';

const LIMIT = 2_000_000;
const KEY = SecretBox.generateKey();
const stream = (chunks: Array<Uint8Array | Error>) => {
  let i = 0, cancelled = false;
  const s = new ReadableStream<Uint8Array>({
    pull(c) { const x = chunks[i++]; if (x === undefined) { c.close(); return; } if (x instanceof Error) { c.error(x); return; } c.enqueue(x); },
    cancel() { cancelled = true; },
  });
  return { stream: s, reader: s.getReader(), wasCancelled: () => cancelled, pulled: () => i };
};
const bytes = (n: number, fill = 0x41) => new Uint8Array(n).fill(fill);

describe('D1 — lecture bornée d’un flux (readBounded)', () => {
  it('playlist inférieure à la limite : lue en entier, libérée', async () => {
    const { reader, stream: rs } = stream([Buffer.from('#EXTM3U\n'), Buffer.from('seg.ts\n')]);
    const r = await readBounded(reader, LIMIT);
    expect(r).toMatchObject({ ok: true }); expect(r.ok && r.buf.toString()).toBe('#EXTM3U\nseg.ts\n');
    expect(rs.locked).toBe(false);   // verrou libéré
  });
  it('exactement à la limite : acceptée ; un octet de plus : refusée', async () => {
    expect((await readBounded(stream([bytes(1_000_000), bytes(1_000_000)]).reader, LIMIT)).ok).toBe(true);
    expect(await readBounded(stream([bytes(1_000_000), bytes(1_000_001)]).reader, LIMIT)).toEqual({ ok: false, reason: 'too_large' });
  });
  it('au-delà de la limite : le flux est annulé et le reste n’est pas lu (même sans Content-Length, flux chunked)', async () => {
    const chunks = Array.from({ length: 200 }, () => bytes(100_000));   // 20 Mo annoncés par la source, jamais lus
    const s = stream(chunks);
    expect(await readBounded(s.reader, LIMIT)).toEqual({ ok: false, reason: 'too_large' });
    expect(s.wasCancelled()).toBe(true); expect(s.pulled()).toBeLessThan(30);
  });
  it('octets déjà prélevés comptés dans la limite', async () => {
    const r = await readBounded(stream([bytes(10)]).reader, LIMIT, [Buffer.alloc(LIMIT - 5)]);
    expect(r).toEqual({ ok: false, reason: 'too_large' });
  });
  it('annulation demandée (client parti) : flux annulé, aucune suite lue', async () => {
    const s = stream(Array.from({ length: 50 }, () => bytes(1000)));
    let reads = 0;
    const r = await readBounded(s.reader, LIMIT, [], () => ++reads > 3);
    expect(r).toEqual({ ok: false, reason: 'cancelled' }); expect(s.wasCancelled()).toBe(true); expect(s.pulled()).toBeLessThan(10);
  });
  it('erreur réseau amont : propagée, flux annulé', async () => {
    const s = stream([bytes(10), new Error('terminated')]);
    await expect(readBounded(s.reader, LIMIT)).rejects.toThrow('terminated');
  });
  it('détection : en-tête #EXTM3U avec BOM et espaces ; types génériques ; binaire refusé', () => {
    expect(startsLikePlaylist(Buffer.from('﻿ \r\n#EXTM3U\n'))).toBe(true);
    expect(startsLikePlaylist(Buffer.from([0x47, 0x40, 0x00, 0x10]))).toBe(false);
    expect(startsLikePlaylist(Buffer.from('<html>'))).toBe(false);
    for (const t of [null, '', 'application/octet-stream', 'Binary/Octet-Stream; charset=x']) expect(isGenericContentType(t)).toBe(true);
    for (const t of ['video/mp2t', 'video/mp4', 'application/vnd.apple.mpegurl', 'text/plain']) expect(isGenericContentType(t)).toBe(false);
  });
});

describe('D1 — relais HLS (faux fournisseur local)', () => {
  let srv: Server; let port = 0;
  let endlessBytes = 0; let endlessClosed = false; let overClosed = false;
  const sent: Record<string, number> = {};
  const ts = Buffer.alloc(188 * 40); for (let i = 0; i < ts.length; i++) ts[i] = i % 188 === 0 ? 0x47 : (i * 7) & 0xff;   // faux segment TS binaire
  const pad = (head: string, total: number) => { const b = Buffer.alloc(total, 0x0a); Buffer.from(head).copy(b); b.fill('#', head.length, total - 1); b[total - 1] = 0x0a; return b; };

  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = (req.url ?? '').split('?')[0]!;
      const m3u = { 'content-type': 'application/vnd.apple.mpegurl' };
      if (u === '/hls/small.m3u8') { res.writeHead(200, m3u).end('#EXTM3U\n#EXTINF:4,\nseg-1.ts\n'); return; }
      if (u === '/hls/exact.m3u8') { res.writeHead(200, { ...m3u, 'content-length': String(LIMIT) }).end(pad('#EXTM3U\n', LIMIT)); return; }
      if (u === '/hls/over.m3u8') { res.writeHead(200, { ...m3u, 'content-length': String(LIMIT + 1) }).end(pad('#EXTM3U\n', LIMIT + 1)); return; }
      if (u === '/hls/over-chunked.m3u8') {   // sans Content-Length, trop gros
        res.writeHead(200, m3u); let n = 0; const chunk = pad('#EXTM3U\n', 100_000); res.on('close', () => { overClosed = true; });
        const tick = () => { if (res.destroyed) { return; } if (n++ >= 60) { res.end(); return; } sent['over-chunked'] = n; res.write(chunk, tick); };
        tick(); return;
      }
      if (u === '/hls/chunked.m3u8') { res.writeHead(200, m3u); res.write('#EXTM3U\n#EXTINF:4,\n'); setTimeout(() => res.end('seg-chunk.ts\n'), 20); return; }
      if (u === '/hls/lying-small.m3u8') {   // Content-Length annoncé trop grand puis flux coupé : erreur réseau
        res.writeHead(200, { ...m3u, 'content-length': '5000' }); res.write('#EXTM3U\n#EXTINF:4,\n'); setTimeout(() => res.socket?.destroy(), 20); return;
      }
      if (u === '/hls/endless.m3u8') {
        res.writeHead(200, m3u); res.write('#EXTM3U\n');
        const t = setInterval(() => { if (res.destroyed) return; endlessBytes += 10_000; res.write(pad('#', 10_000)); }, 5);
        res.on('close', () => { endlessClosed = true; clearInterval(t); }); return;
      }
      if (u === '/hls/master.m3u8') { res.writeHead(200, m3u).end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nsub/media.m3u8\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio/a.m3u8"\n'); return; }
      if (u === '/hls/sub/media.m3u8') { res.writeHead(200, m3u).end('#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\nseg1.ts\n#EXTINF:4,\n../seg2.ts\n'); return; }
      if (u === '/hls/sub/key.bin') { res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('0123456789abcdef'); return; }
      if (u === '/stream/noext') { res.writeHead(200, { 'content-type': 'application/octet-stream' }).end('#EXTM3U\n#EXTINF:4,\nsegment-x.ts\n'); return; }
      if (u === '/stream/noext-bom') { res.writeHead(200).end('﻿#EXTM3U\n#EXTINF:4,\nsegment-y.ts\n'); return; }
      if (u === '/stream/binary') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(ts.length) }).end(ts); return; }
      if (u === '/stream/binary-tiny') { res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.from([0x47, 0x40, 0x11])); return; }
      if (u === '/stream/binary-trickle') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.write(ts.subarray(0, 3)); setTimeout(() => { res.write(ts.subarray(3, 500)); res.end(ts.subarray(500)); }, 30); return; }
      if (u.endsWith('.ts')) { res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': String(ts.length) }).end(ts); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(async () => { srv.closeAllConnections?.(); await new Promise<void>((r) => srv.close(() => r())); });

  function setup(path: string) {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    const right = { source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-D1' };
    const sources = [{ id: 's1', kind: 'url', protocol: 'hls', priority: 100, is_active: true, requires_plan: null, drm_scheme: null, url: `http://127.0.0.1:${port}${path}` }];
    const db = new FakeDb().seed('iptv_channels', [{ id: 'ch-1', name: 'Chaîne', external_id: '42', is_active: true, is_demo: false, requires_plan: 'free', sources, rights: [right] }]);
    const svc = new IptvRelayService(db as never);
    const token = /\/play\/([^/]+)\/index\.m3u8$/.exec(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 's1', 'FR', 'hls'))![1]!;
    return { svc, ctl: new IptvController(svc), token };
  }
  function fakeRes() {
    const handlers = new Map<string, Array<(...a: unknown[]) => void>>();
    const written: Buffer[] = []; let resolveDone: () => void = () => undefined;
    const r = {
      code: 200, headers: {} as Record<string, string>, body: undefined as unknown, written, sends: 0, ended: false, destroyed: false, headersSent: false, writableEnded: false,
      done: new Promise<void>((ok) => { resolveDone = ok; }),
      status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
      send(b: unknown) { r.sends++; r.body = b; r.headersSent = true; r.writableEnded = true; r.ended = true; resolveDone(); return r; },
      end() { r.sends += r.ended ? 0 : 1; r.ended = true; r.writableEnded = true; resolveDone(); return r; },
      on(e: string, f: (...a: unknown[]) => void) { handlers.set(e, [...(handlers.get(e) ?? []), f]); return r; },
      once(e: string, f: (...a: unknown[]) => void) { return r.on(e, f); },
      off(e: string, f: (...a: unknown[]) => void) { handlers.set(e, (handlers.get(e) ?? []).filter((x) => x !== f)); return r; },
      removeListener(e: string, f: (...a: unknown[]) => void) { return r.off(e, f); },
      emit(e: string, ...a: unknown[]) { (handlers.get(e) ?? []).forEach((f) => f(...a)); return true; },
      listeners: (e: string) => (handlers.get(e) ?? []).length,
      destroy() { r.destroyed = true; resolveDone(); },
      write(b: Buffer) { written.push(Buffer.from(b)); return true; },
      closeFromClient() { r.destroyed = true; r.emit('close'); },
    };
    return r;
  }
  const asRes = (r: unknown) => r as unknown as Response;
  const wait = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); expect(cond()).toBe(true); };
  const play = async (path: string) => { const { ctl, token } = setup(path); const res = fakeRes(); await ctl.play(token, asRes(res)); return { res, ctl, token }; };

  it('playlist inférieure à 2 Mo, fin normale : réécrite, écouteur « close » retiré', async () => {
    const { res } = await play('/hls/small.m3u8');
    expect(res.code).toBe(200); expect(res.sends).toBe(1);
    expect(String(res.body)).toContain('../../seg/'); expect(String(res.body)).not.toContain('seg-1.ts'); expect(String(res.body)).not.toContain('127.0.0.1');
    expect(res.listeners('close')).toBe(0);
  });
  it('playlist exactement à 2 Mo : acceptée ; à 2 Mo + 1 octet : 502 (Content-Length annoncé)', async () => {
    expect((await play('/hls/exact.m3u8')).res.code).toBe(200);
    const over = (await play('/hls/over.m3u8')).res; expect(over.code).toBe(502); expect(over.sends).toBe(1);
  });
  it('sans Content-Length (chunked) et trop volumineuse : 502, flux amont annulé avant la fin', async () => {
    overClosed = false; sent['over-chunked'] = 0;
    const { res } = await play('/hls/over-chunked.m3u8');
    expect(res.code).toBe(502);
    await wait(() => overClosed);                                // la connexion amont a été coupée par le relais
    expect(sent['over-chunked']).toBeLessThan(60);               // 6 Mo annoncés : le flux n'a pas été lu jusqu'au bout
  });
  it('réponse chunked sans Content-Length : lue complètement', async () => {
    const { res } = await play('/hls/chunked.m3u8'); expect(res.code).toBe(200); expect(String(res.body)).toContain('../../seg/');
  });
  it('erreur réseau amont pendant la lecture (Content-Length trompeur, connexion coupée) : 502 provider_error, une seule réponse', async () => {
    const { res } = await play('/hls/lying-small.m3u8');
    expect(res.code).toBe(502); expect(res.sends).toBe(1); expect(String(res.body)).toMatch(/^provider_error:/); expect(res.listeners('close')).toBe(0);
  });
  it('client déconnecté pendant la lecture : lecture amont annulée, aucune réponse envoyée, aucune double réponse', async () => {
    endlessClosed = false; endlessBytes = 0;
    const { ctl, token } = setup('/hls/endless.m3u8');
    const res = fakeRes(); const p = ctl.play(token, asRes(res));
    await wait(() => endlessBytes > 20_000);
    res.closeFromClient();
    await p;
    expect(res.sends).toBe(0); expect(res.body).toBeUndefined();
    await wait(() => endlessClosed);                                      // la requête amont est bien annulée
    const at = endlessBytes; await new Promise((r) => setTimeout(r, 100)); expect(endlessBytes).toBeLessThanOrEqual(at + 10_000);
    expect(res.listeners('close')).toBe(0);
  });
  it('requêtes concurrentes : refus, déconnexion et lectures normales n’interfèrent pas', async () => {
    const ok = Array.from({ length: 6 }, () => play('/hls/small.m3u8'));
    const big = play('/hls/over.m3u8');
    endlessClosed = false; endlessBytes = 0;
    const { ctl, token } = setup('/hls/endless.m3u8'); const gone = fakeRes(); const pg = ctl.play(token, asRes(gone));
    await wait(() => endlessBytes > 10_000); gone.closeFromClient();
    const results = await Promise.all(ok); await pg; const b = await big;
    for (const r of results) { expect(r.res.code).toBe(200); expect(r.res.sends).toBe(1); }
    expect(b.res.code).toBe(502); expect(gone.sends).toBe(0);
  });
  it('playlist Master : sous-playlists et attributs URI réécrits (relatives résolues, secrets amont absents) ; sous-playlist avec clé, MAP et segments', async () => {
    const m = await play('/hls/master.m3u8'); const body = String(m.res.body);
    expect(m.res.code).toBe(200); expect(body).toContain('#EXT-X-STREAM-INF:BANDWIDTH=1000'); expect(body).toMatch(/URI="\.\.\/\.\.\/seg\/[^"]+"/);
    expect(body).not.toContain('sub/media.m3u8'); expect(body).not.toContain('audio/a.m3u8'); expect(body).not.toContain('127.0.0.1');
    const line = body.split('\n').find((l) => l.startsWith('../../seg/'))!;
    const sub = fakeRes(); await m.ctl.seg(m.token, line.split('/').pop()!, undefined, asRes(sub));
    const sb = String(sub.body);
    expect(sub.code).toBe(200); expect(sb.match(/\.\.\/\.\.\/seg\//g)!.length).toBe(4);   // MAP + KEY + 2 segments
    expect(sb).not.toContain('key.bin'); expect(sb).not.toContain('seg1.ts'); expect(sb).not.toContain('init.mp4');
    const key = /EXT-X-KEY:METHOD=AES-128,URI="\.\.\/\.\.\/seg\/[^/]+\/([^"]+)"/.exec(sb)![1]!;
    const k = fakeRes(); await m.ctl.seg(m.token, key, undefined, asRes(k)); await k.done;
    expect(Buffer.concat(k.written).toString()).toBe('0123456789abcdef');   // la clé reste servie telle quelle (flux binaire)
  });
  it('playlist sans extension, type MIME générique : détectée par prélecture et réécrite (BOM toléré)', async () => {
    for (const p of ['/stream/noext', '/stream/noext-bom']) {
      const { res } = await play(p); expect(res.code).toBe(200); expect(res.headers['content-type']).toContain('mpegurl');
      expect(String(res.body)).toContain('../../seg/'); expect(String(res.body)).not.toMatch(/segment-[xy]\.ts/);
    }
  });
  it('contenu binaire non-HLS au type générique : octets préservés intégralement (prélecture rejouée), y compris très court ou arrivant par petits morceaux', async () => {
    for (const [p, expected] of [['/stream/binary', ts], ['/stream/binary-tiny', Buffer.from([0x47, 0x40, 0x11])], ['/stream/binary-trickle', ts]] as const) {
      const { res } = await play(p); await res.done;
      expect(res.code).toBe(200); expect(Buffer.concat(res.written).equals(expected)).toBe(true); expect(res.sends).toBeLessThanOrEqual(1);
    }
  });
  it('un segment typé (video/mp2t) n’est jamais prélu ni mis en mémoire : relayé en flux', async () => {
    const { ctl, token } = await play('/hls/small.m3u8');
    const pl = (await play('/hls/small.m3u8')); const blob = /seg\/[^/]+\/([^\s]+)/.exec(String(pl.res.body))![1]!;
    const seg = fakeRes(); await pl.ctl.seg(pl.token, blob, undefined, asRes(seg)); await seg.done;
    expect(Buffer.concat(seg.written).equals(ts)).toBe(true); expect(seg.headers['content-type']).toBe('video/mp2t');
    expect(ctl).toBeTruthy(); expect(token).toBeTruthy();
  });
});

describe('D2 — manifeste DASH : lecture bornée et annulation', () => {
  let srv: Server; let port = 0;
  let endlessBytes = 0; let endlessClosed = false; let overClosed = false;
  const mpd = '<MPD><BaseURL>media/</BaseURL><Period><SegmentList><SegmentURL media="one.m4s"/></SegmentList></Period></MPD>';
  const dash = { 'content-type': 'application/dash+xml' };
  const pad = (total: number) => { const head = '<MPD>'; const b = Buffer.alloc(total, 0x20); Buffer.from(head).copy(b); return b; };

  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = (req.url ?? '').split('?')[0]!;
      if (u === '/d/small.mpd') { res.writeHead(200, dash).end(mpd); return; }
      if (u === '/d/over.mpd') { res.writeHead(200, { ...dash, 'content-length': String(LIMIT + 1) }).end(pad(LIMIT + 1)); return; }
      if (u === '/d/over-chunked.mpd') {
        res.writeHead(200, dash); res.on('close', () => { overClosed = true; });
        let n = 0; const chunk = pad(100_000);
        const tick = () => { if (res.destroyed) return; if (n++ >= 60) { res.end(); return; } res.write(chunk, tick); };
        tick(); return;
      }
      if (u === '/d/lying.mpd') { res.writeHead(200, { ...dash, 'content-length': '5000' }); res.write('<MPD>'); setTimeout(() => res.socket?.destroy(), 20); return; }
      if (u === '/d/endless.mpd') {
        res.writeHead(200, dash); res.write('<MPD>');
        const t = setInterval(() => { if (res.destroyed) return; endlessBytes += 10_000; res.write(' '.repeat(10_000)); }, 5);
        res.on('close', () => { endlessClosed = true; clearInterval(t); }); return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    port = (srv.address() as AddressInfo).port;
  });
  afterAll(async () => { srv.closeAllConnections?.(); await new Promise<void>((r) => srv.close(() => r())); });

  function setup(path: string) {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    const right = { source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-D2' };
    const sources = [{ id: 's1', kind: 'url', protocol: 'dash', priority: 100, is_active: true, requires_plan: null, drm_scheme: null, url: `http://127.0.0.1:${port}${path}` }];
    const db = new FakeDb().seed('iptv_channels', [{ id: 'ch-1', name: 'Chaîne', external_id: '42', is_active: true, is_demo: false, requires_plan: 'free', sources, rights: [right] }]);
    const svc = new IptvRelayService(db as never);
    const token = /\/play\/([^/]+)\/index\.mpd$/.exec(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 's1', 'FR', 'dash'))![1]!;
    return { ctl: new IptvController(svc), token };
  }
  function fakeRes() {
    const handlers = new Map<string, Array<(...a: unknown[]) => void>>();
    const r = {
      code: 200, headers: {} as Record<string, string>, body: undefined as unknown, sends: 0, writableEnded: false, destroyed: false,
      status(c: number) { r.code = c; return r; }, setHeader(k: string, v: string) { r.headers[k.toLowerCase()] = v; return r; },
      send(b: unknown) { r.sends++; r.body = b; r.writableEnded = true; return r; },
      on(e: string, f: (...a: unknown[]) => void) { handlers.set(e, [...(handlers.get(e) ?? []), f]); return r; },
      off(e: string, f: (...a: unknown[]) => void) { handlers.set(e, (handlers.get(e) ?? []).filter((x) => x !== f)); return r; },
      listeners: (e: string) => (handlers.get(e) ?? []).length,
      closeFromClient() { r.destroyed = true; (handlers.get('close') ?? []).forEach((f) => f()); },
    };
    return r;
  }
  const asRes = (r: unknown) => r as unknown as Response;
  const wait = async (cond: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10)); expect(cond()).toBe(true); };
  const play = async (path: string) => { const { ctl, token } = setup(path); const res = fakeRes(); await ctl.playDash(token, asRes(res)); return res; };

  it('manifeste normal : servi, écouteur « close » retiré', async () => {
    const res = await play('/d/small.mpd');
    expect(res.code).toBe(200); expect(res.sends).toBe(1); expect(res.headers['content-type']).toBe('application/dash+xml');
    expect(String(res.body)).not.toContain('127.0.0.1'); expect(res.listeners('close')).toBe(0);
  });
  it('Content-Length annoncé > 2 Mo : 502 manifest_too_large, une seule réponse', async () => {
    const res = await play('/d/over.mpd'); expect(res.code).toBe(502); expect(res.sends).toBe(1); expect(String(res.body)).toBe('relay_error:manifest_too_large');
  });
  it('sans Content-Length et trop volumineux : 502, connexion amont coupée avant la fin', async () => {
    overClosed = false;
    const res = await play('/d/over-chunked.mpd');
    expect(res.code).toBe(502); expect(String(res.body)).toBe('relay_error:manifest_too_large'); await wait(() => overClosed);
  });
  it('erreur réseau pendant la lecture : 502 provider_error, une seule réponse', async () => {
    const res = await play('/d/lying.mpd');
    expect(res.code).toBe(502); expect(res.sends).toBe(1); expect(String(res.body)).toMatch(/^provider_error:/); expect(res.listeners('close')).toBe(0);
  });
  it('client déconnecté pendant la lecture : requête amont annulée, aucune réponse', async () => {
    endlessClosed = false; endlessBytes = 0;
    const { ctl, token } = setup('/d/endless.mpd'); const res = fakeRes(); const p = ctl.playDash(token, asRes(res));
    await wait(() => endlessBytes > 20_000); res.closeFromClient(); await p;
    expect(res.sends).toBe(0); expect(res.body).toBeUndefined(); await wait(() => endlessClosed); expect(res.listeners('close')).toBe(0);
  });
});

describe('D3 — type MIME des médias relayés', () => {
  it('type précis du fournisseur conservé, même si l’extension dit autre chose', () => {
    expect(mediaContentType('video/mp4', 'https://h/a.ts')).toBe('video/mp4');
    expect(mediaContentType('Video/MP2T; charset=x', 'https://h/a.m4s')).toBe('Video/MP2T; charset=x');
  });
  it('type absent ou générique : déduit de l’extension du chemin, jamais de la query', () => {
    for (const [url, t] of [['https://h/a/s1.m4s', 'video/mp4'], ['https://h/init.mp4?x=1', 'video/mp4'], ['https://h/a.cmfa', 'audio/mp4'], ['https://h/a.AAC', 'audio/aac'], ['https://h/s.vtt', 'text/vtt'], ['https://h/s.ts', 'video/mp2t']] as const) {
      expect(mediaContentType(null, url)).toBe(t); expect(mediaContentType('application/octet-stream', url)).toBe(t);
    }
    expect(mediaContentType(null, 'https://h/seg?file=a.m4s', undefined, 'video/mp2t')).toBe('video/mp2t');
  });
  it('sans extension : octet de synchro MPEG-TS, sinon type du fournisseur, sinon valeur par défaut', () => {
    expect(mediaContentType('application/octet-stream', 'https://h/seg/12', Buffer.from([0x47, 0x40]))).toBe('video/mp2t');
    expect(mediaContentType('application/octet-stream', 'https://h/seg/12', Buffer.from([0x00, 0x00]))).toBe('application/octet-stream');
    expect(mediaContentType(null, 'https://h/seg/12', undefined, 'video/mp2t')).toBe('video/mp2t');
    expect(mediaContentType(null, 'not a url')).toBeNull();
  });
});

describe('D3 — relais : segments sans type précis', () => {
  let srv: Server; let port = 0;
  const frag = Buffer.from('....moof....mdat', 'latin1');
  beforeAll(async () => {
    srv = createServer((req, res) => {
      const u = (req.url ?? '').split('?')[0]!;
      if (u === '/hls/p.m3u8') { res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end('#EXTM3U\n#EXTINF:4,\nseg/a.m4s\n#EXTINF:4,\nseg/b.m4s\n#EXTINF:4,\nseg/c.ts\n'); return; }
      if (u === '/hls/seg/a.m4s') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(frag.length), 'accept-ranges': 'bytes' }).end(frag); return; }
      if (u === '/hls/seg/b.m4s') { res.writeHead(206, { 'content-range': `bytes 0-${frag.length - 1}/${frag.length}`, 'content-length': String(frag.length) }).end(frag); return; }
      if (u === '/hls/seg/c.ts') { res.writeHead(200, { 'content-type': 'video/mp4' }).end(frag); return; }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as AddressInfo).port;
  });
  afterAll(async () => { srv.closeAllConnections?.(); await new Promise<void>((r) => srv.close(() => r())); });

  async function segments() {
    process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = KEY; process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on';
    for (const k of ['IPTV_LINE_DNS', 'IPTV_LINE_PORT', 'IPTV_LINE_USERNAME', 'IPTV_LINE_PASSWORD']) delete process.env[k];
    const right = { source_id: null, allowed_countries: [], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'REF-D3' };
    const sources = [{ id: 's1', kind: 'url', protocol: 'hls', priority: 100, is_active: true, requires_plan: null, drm_scheme: null, url: `http://127.0.0.1:${port}/hls/p.m3u8` }];
    const db = new FakeDb().seed('iptv_channels', [{ id: 'ch-1', name: 'C', external_id: '1', is_active: true, is_demo: false, requires_plan: 'free', sources, rights: [right] }]);
    const svc = new IptvRelayService(db as never); const ctl = new IptvController(svc);
    const token = /\/play\/([^/]+)\/index\.m3u8$/.exec(svc.playbackUrl('https://api.test', 'user-1', 'ch-1', 's1', 'FR', 'hls'))![1]!;
    const pl = { code: 200, body: '' as unknown, setHeader() { return pl; }, status() { return pl; }, send(b: unknown) { pl.body = b; return pl; }, on() { return pl; }, off() { return pl; }, writableEnded: false };
    await ctl.play(token, pl as never);
    const blobs = [...String(pl.body).matchAll(/seg\/[^/]+\/(\S+)/g)].map((m) => m[1]!);
    const get = async (blob: string, range?: string) => {
      const out = { code: 200, headers: {} as Record<string, string>, chunks: [] as Buffer[], done: undefined as unknown as Promise<void> } as any;
      let fin: () => void = () => undefined; out.done = new Promise<void>((r) => { fin = r; });
      Object.assign(out, { status(c: number) { out.code = c; return out; }, setHeader(k: string, v: string) { out.headers[k.toLowerCase()] = v; return out; }, write(b: Buffer) { out.chunks.push(Buffer.from(b)); return true; }, end(b?: Buffer) { if (b) out.chunks.push(Buffer.from(b)); fin(); return out; }, send() { fin(); return out; }, on() { return out; }, once() { return out; }, off() { return out; }, emit() { return true; }, removeListener() { return out; } });
      await ctl.seg(token, blob, range, out as never); await out.done; return out;
    };
    return { blobs, get };
  }
  it('segment .m4s servi en octet-stream : annoncé video/mp4, octets, Accept-Ranges et nosniff préservés', async () => {
    const { blobs, get } = await segments(); const r = await get(blobs[0]!);
    expect(r.headers['content-type']).toBe('video/mp4'); expect(r.headers['accept-ranges']).toBe('bytes'); expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.concat(r.chunks).equals(frag)).toBe(true);
  });
  it('lecture partielle sans type : 206 + Content-Range préservés, type déduit', async () => {
    const { blobs, get } = await segments(); const r = await get(blobs[1]!, 'bytes=0-9');
    expect(r.code).toBe(206); expect(r.headers['content-range']).toBe(`bytes 0-${frag.length - 1}/${frag.length}`); expect(r.headers['content-type']).toBe('video/mp4');
  });
  it('type précis du fournisseur jamais écrasé par l’extension', async () => {
    const { blobs, get } = await segments(); const r = await get(blobs[2]!);
    expect(r.headers['content-type']).toBe('video/mp4');
  });
});
