import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseM3u } from '../player/m3u.js';
import { FakeDb } from '../tv/testing/fake-db.js';
import { SecretBox } from './secret-box.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { DEFAULT_USER_AGENT, headersFor, Limiter, mergeProfiles, ProfileError, publicHeaders, sanitizeProfile } from './source-profile.js';

describe('profil de source — validation', () => {
  it('accepte User-Agent, Referer, en-têtes et limite ; renvoie null si rien d\'utile', () => {
    expect(sanitizeProfile(undefined)).toBeNull();
    expect(sanitizeProfile({})).toBeNull();
    expect(sanitizeProfile({ userAgent: '  ', referer: '' })).toBeNull();
    expect(sanitizeProfile({ userAgent: 'MonLecteur/1.0', referer: 'https://portail.exemple/', headers: { 'Accept-Language': 'fr', Origin: 'https://portail.exemple' }, allowedOrigins: ['https://cdn.exemple/'], maxConcurrent: 2 }))
      .toEqual({ userAgent: 'MonLecteur/1.0', referer: 'https://portail.exemple/', headers: { 'Accept-Language': 'fr', Origin: 'https://portail.exemple' }, allowedOrigins: ['https://cdn.exemple'], maxConcurrent: 2 });
  });
  it('refuse l\'injection d\'en-têtes, les en-têtes non modifiables et les valeurs hors limites', () => {
    expect(() => sanitizeProfile({ userAgent: 'x\r\nX-Evil: 1' })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ headers: { 'X-A': 'a\nb' } })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ headers: { Host: 'autre' } })).toThrow(/non modifiable/);
    expect(() => sanitizeProfile({ headers: { 'Content-Length': '1' } })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ headers: { 'Bad Name': 'x' } })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ referer: 'ftp://x/' })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ referer: 'pas une url' })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ maxConcurrent: 0 })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ maxConcurrent: 21 })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ maxConcurrent: 1.5 })).toThrow(ProfileError);
    expect(() => sanitizeProfile({ headers: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`X-H${i}`, 'v'])) })).toThrow(/10 en-têtes/);
    expect(() => sanitizeProfile({ allowedOrigins: ['https://cdn.test/path'] })).toThrow(/origine http\(s\) exacte/);
    expect(() => sanitizeProfile({ allowedOrigins: ['https://user:pass@cdn.test'] })).toThrow(/origine http\(s\) exacte/);
    expect(() => sanitizeProfile({ allowedOrigins: Array.from({ length: 11 }, (_, i) => `https://cdn${i}.test`) })).toThrow(/10 origines/);
    expect(() => sanitizeProfile('texte')).toThrow(ProfileError);
  });
  it('fusion : l\'option propre à une chaîne l\'emporte, les en-têtes se complètent', () => {
    expect(mergeProfiles(null, null)).toBeNull();
    expect(mergeProfiles({ userAgent: 'A', headers: { X: '1' }, maxConcurrent: 2 }, { userAgent: 'B', headers: { Y: '2' } })).toEqual({ userAgent: 'B', headers: { X: '1', Y: '2' }, maxConcurrent: 2 });
  });
  it('l\'application ne reçoit que User-Agent et Referer, jamais Cookie ni Authorization', () => {
    const p = sanitizeProfile({ userAgent: 'UA', referer: 'https://r/', headers: { Cookie: 'session=SECRET', Authorization: 'Bearer SECRET' } });
    expect(publicHeaders(p)).toEqual({ 'User-Agent': 'UA', Referer: 'https://r/' });
    expect(JSON.stringify(publicHeaders(p))).not.toContain('SECRET');
    expect(publicHeaders(null)).toEqual({});
  });
  it('en-têtes fournisseur limités à l’origine initiale ou à un CDN explicitement autorisé', () => {
    expect(headersFor(null, 'http://a.test/x', 'http://a.test')).toEqual({ 'User-Agent': DEFAULT_USER_AGENT });
    const p = sanitizeProfile({ referer: 'https://r/', headers: { Cookie: 'c=1', Authorization: 'Bearer a', 'X-Token': 't', 'X-Api-Key': 'k', 'X-Region': 'FR' } })!;
    expect(headersFor(p, 'http://a.test/x', 'http://a.test', 'bytes=0-9')).toEqual({ 'User-Agent': DEFAULT_USER_AGENT, Referer: 'https://r/', Cookie: 'c=1', Authorization: 'Bearer a', 'X-Token': 't', 'X-Api-Key': 'k', 'X-Region': 'FR', Range: 'bytes=0-9' });
    const cross = headersFor(p, 'http://cdn.autre/x', 'http://a.test');
    expect(cross).toEqual({ 'User-Agent': DEFAULT_USER_AGENT });
    const allowed = sanitizeProfile({ ...p, allowedOrigins: ['http://cdn.autre'] })!;
    expect(headersFor(allowed, 'http://cdn.autre/x', 'http://a.test')).toEqual({ 'User-Agent': DEFAULT_USER_AGENT, Referer: 'https://r/', Cookie: 'c=1', Authorization: 'Bearer a', 'X-Token': 't', 'X-Api-Key': 'k', 'X-Region': 'FR' });
  });
});

describe('profil de source — limite de requêtes simultanées', () => {
  it('ne dépasse jamais la limite, sert tout le monde, et sans limite ne retient personne', async () => {
    const lim = new Limiter(5_000);
    let active = 0, peak = 0;
    const job = async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 15)); active--; return 1; };
    const res = await Promise.all(Array.from({ length: 8 }, () => lim.run('c1', 2, job)));
    expect(res.length).toBe(8); expect(peak).toBe(2);
    active = 0; peak = 0;
    await Promise.all(Array.from({ length: 5 }, () => lim.run('c1', undefined, job)));
    expect(peak).toBe(5);
  });
  it('les clés sont indépendantes ; une erreur libère sa place ; l\'attente est bornée', async () => {
    const lim = new Limiter(60);
    await expect(lim.run('k', 1, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    await expect(lim.run('k', 1, async () => 'ok')).resolves.toBe('ok');
    let release!: () => void; const hold = new Promise<void>((r) => { release = r; });
    const first = lim.run('k', 1, () => hold);
    const t0 = Date.now();
    await expect(lim.run('k', 1, async () => 'passe quand même')).resolves.toBe('passe quand même'); // attente max dépassée : la lecture n'est pas bloquée
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
    await expect(lim.run('autre', 1, async () => 'libre')).resolves.toBe('libre');
    release(); await first;
  });
});

describe('M3U — options de lecture embarquées', () => {
  const id = (u: string) => u.slice(-6);
  it('lit #EXTVLCOPT (User-Agent, Referer) pour la chaîne qui suit uniquement', () => {
    const r = parseM3u('#EXTM3U\n#EXTINF:-1 group-title="A",Une\n#EXTVLCOPT:http-user-agent=Agent/1.0\n#EXTVLCOPT:http-referrer=https://site.exemple/\nhttp://h.test/a.m3u8\n#EXTINF:-1,Deux\nhttp://h.test/b.m3u8\n', id);
    expect(r.entries[0]!.profile).toEqual({ userAgent: 'Agent/1.0', referer: 'https://site.exemple/' });
    expect(r.entries[1]!.profile).toBeUndefined();
  });
  it('lit #KODIPROP et le suffixe « |User-Agent=… » sans le laisser dans l\'URL', () => {
    const r = parseM3u('#EXTM3U\n#EXTINF:-1,K\n#KODIPROP:inputstream.adaptive.stream_headers=User-Agent=Kodi%2F1&Referer=https%3A%2F%2Fr.test%2F\nhttp://h.test/k.m3u8\n#EXTINF:-1,P\nhttp://h.test/p.m3u8|User-Agent=Pipe%2F2&Referer=https%3A%2F%2Fp.test%2F\n', id);
    expect(r.entries[0]!.profile).toEqual({ userAgent: 'Kodi/1', referer: 'https://r.test/' });
    expect(r.entries[1]!.url).toBe('http://h.test/p.m3u8');
    expect(r.entries[1]!.profile).toEqual({ userAgent: 'Pipe/2', referer: 'https://p.test/' });
  });
  it('un « | » qui n\'est pas une option reste dans l\'URL ; une valeur douteuse n\'applique rien', () => {
    const r = parseM3u('#EXTM3U\n#EXTINF:-1,A\nhttp://h.test/a?x=1|2\n#EXTINF:-1,B\n#EXTVLCOPT:http-referrer=ftp://non\nhttp://h.test/b.m3u8\n', id);
    expect(r.entries[0]!.url).toBe('http://h.test/a?x=1|2');
    expect(r.entries[1]!.profile).toBeUndefined();
  });
});

describe('profil de source — requêtes réelles vers un faux fournisseur', () => {
  const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
  let a: Server, b: Server, pa = 0, pb = 0;
  beforeAll(async () => {
    b = createServer((req, res) => { seen.push({ path: `B${req.url}`, headers: req.headers }); if (req.url === '/hop') { res.writeHead(302, { location: '/final' }).end(); return; } res.writeHead(200).end('ok'); });
    await new Promise<void>((r) => b.listen(0, '127.0.0.1', r)); pb = (b.address() as AddressInfo).port;
    a = createServer((req, res) => {
      seen.push({ path: `A${req.url}`, headers: req.headers });
      if (req.url === '/redir') { res.writeHead(302, { location: `http://127.0.0.1:${pb}/final` }).end(); return; }
      if (req.url === '/redir2') { res.writeHead(302, { location: `http://127.0.0.1:${pb}/hop` }).end(); return; }
      res.writeHead(200).end('ok');
    });
    await new Promise<void>((r) => a.listen(0, '127.0.0.1', r)); pa = (a.address() as AddressInfo).port;
  });
  afterAll(async () => { await new Promise<void>((r) => a.close(() => r())); await new Promise<void>((r) => b.close(() => r())); });
  const svc = () => { process.env.IPTV_ENABLED = 'on'; process.env.IPTV_SECRET_KEY = SecretBox.generateKey(); process.env.IPTV_ALLOW_PRIVATE_UPSTREAM = 'on'; return new IptvRelayService(new FakeDb() as never); };

  it('sans profil : même requête qu\'avant (User-Agent VLC, rien d\'autre)', async () => {
    seen.length = 0;
    await svc().fetchUpstream(`http://127.0.0.1:${pa}/plain`);
    expect(seen[0]!.headers['user-agent']).toBe(DEFAULT_USER_AGENT);
    expect(seen[0]!.headers.referer).toBeUndefined();
    expect(seen[0]!.headers.cookie).toBeUndefined();
  });
  it('avec profil : les en-têtes sensibles, y compris Authorization et X-Region, ne suivent pas une redirection inter-origine', async () => {
    seen.length = 0;
    const profile = sanitizeProfile({ userAgent: 'Agent/9', referer: 'https://portail.test/', headers: { Cookie: 'sess=abc', Authorization: 'Bearer auth-secret', 'X-Token': 'tok', 'X-Api-Key': 'api-secret', 'X-Region': 'FR' } });
    await svc().fetchUpstream(`http://127.0.0.1:${pa}/redir`, 'bytes=0-1', { profile, key: 'c1' });
    const first = seen.find((s) => s.path === 'A/redir')!.headers, last = seen.find((s) => s.path === 'B/final')!.headers;
    expect(first['user-agent']).toBe('Agent/9'); expect(first.referer).toBe('https://portail.test/'); expect(first.cookie).toBe('sess=abc'); expect(first.authorization).toBe('Bearer auth-secret'); expect(first['x-token']).toBe('tok'); expect(first['x-api-key']).toBe('api-secret'); expect(first['x-region']).toBe('FR'); expect(first.range).toBe('bytes=0-1');
    expect(last['user-agent']).toBe(DEFAULT_USER_AGENT); expect(last.referer).toBeUndefined();
    for (const h of ['cookie', 'authorization', 'x-token', 'x-api-key', 'x-region']) expect(last[h]).toBeUndefined();
    expect(JSON.stringify(last)).not.toContain('auth-secret'); expect(JSON.stringify(last)).not.toContain('api-secret');
  });
  it('suit plusieurs redirections tout en conservant la frontière de l’origine initiale', async () => {
    seen.length = 0;
    const profile = sanitizeProfile({ headers: { Authorization: 'Bearer auth-secret', Cookie: 'sess=abc', 'X-Token': 'tok', 'X-Api-Key': 'api-secret', 'X-Region': 'FR' } });
    await svc().fetchUpstream(`http://127.0.0.1:${pa}/redir2`, undefined, { profile, key: 'c1' });
    expect(seen.map((s) => s.path)).toEqual(['A/redir2', 'B/hop', 'B/final']);
    for (const hop of seen.slice(1)) for (const h of ['authorization', 'cookie', 'x-token', 'x-api-key', 'x-region']) expect(hop.headers[h]).toBeUndefined();
    for (const hop of seen.slice(1)) expect(hop.headers.referer).toBeUndefined();
  });
  it('une redirection vers un CDN explicitement autorisé peut recevoir le profil', async () => {
    seen.length = 0;
    const cdnOrigin = `http://127.0.0.1:${pb}`;
    const profile = sanitizeProfile({ referer: 'https://portail.test/', allowedOrigins: [cdnOrigin], headers: { Authorization: 'Bearer auth-secret', Cookie: 'sess=abc', 'X-Token': 'tok' } });
    await svc().fetchUpstream(`http://127.0.0.1:${pa}/redir`, undefined, { profile, key: 'cdn', sourceOrigin: `http://127.0.0.1:${pa}` });
    const first = seen.find((s) => s.path === 'A/redir')!.headers, cdn = seen.find((s) => s.path === 'B/final')!.headers;
    expect(first.authorization).toBe('Bearer auth-secret'); expect(first.referer).toBe('https://portail.test/');
    expect(cdn.authorization).toBe('Bearer auth-secret'); expect(cdn.cookie).toBe('sess=abc'); expect(cdn['x-token']).toBe('tok'); expect(cdn.referer).toBe('https://portail.test/');
  });
});
