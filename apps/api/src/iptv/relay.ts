import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { Secret } from './adapter.js';
import { SecretBox } from './secret-box.js';

/** Ligne du panel utilisée par le relais. Lue UNIQUEMENT dans l'environnement du serveur : jamais en base, jamais renvoyée. */
export interface LineConfig { host: string; port: number; username: Secret; password: Secret }
/** `line` est facultative : sans ligne de panel, seules les sources par URL (fournisseurs) sont relayées. */
export interface RelayConfig { line: LineConfig | null; box: SecretBox; hmacSecret: string; ttlSeconds: number }

/** Renvoie null (module inactif) si la configuration est absente ou incomplète : aucun flux n'est alors proposé. */
export function relayConfigFromEnv(env: Record<string, string | undefined> = process.env): RelayConfig | null {
  if (env.IPTV_ENABLED !== 'on') return null;
  const { IPTV_SECRET_KEY: key, IPTV_LINE_DNS: host, IPTV_LINE_USERNAME: u, IPTV_LINE_PASSWORD: p } = env;
  if (!key) return null;
  // Ligne du panel : tout ou rien. Une ligne à moitié renseignée désactive le relais (configuration douteuse).
  const anyLine = !!(host || u || p);
  if (anyLine && !(host && u && p)) return null;
  if (host && !/^[a-z0-9.-]+$/i.test(host)) return null;
  const port = Number(env.IPTV_LINE_PORT ?? '80');
  if (anyLine && (!Number.isInteger(port) || port < 1 || port > 65535)) return null;
  const box = new SecretBox(key); // lève si la clé n'a pas 32 octets
  const hmacSecret = createHmac('sha256', Buffer.from(key, 'base64')).update('sportora-iptv-playback-v1').digest('base64');
  const ttl = Number(env.IPTV_PLAYBACK_TTL_SECONDS ?? '7200');
  return { line: anyLine ? { host: host!, port, username: new Secret(u!), password: new Secret(p!) } : null, box, hmacSecret, ttlSeconds: Number.isFinite(ttl) && ttl >= 60 ? ttl : 7200 };
}

/** URL de flux d'une chaîne chez le panel (format Xtream standard, vérifié sur la ligne de test pour les catégories). */
export function liveUrl(line: LineConfig, externalId: string): string {
  if (!/^\d{1,12}$/.test(externalId)) throw new Error('identifiant de flux invalide');
  return `http://${line.host}:${line.port}/live/${encodeURIComponent(line.username.reveal())}/${encodeURIComponent(line.password.reveal())}/${externalId}.m3u8`;
}

// ───────── Garde contre les adresses internes (SSRF) : le contenu du panel est une entrée non fiable.
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l === '::1' || l === '::') return true;
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
    if (m) return isPrivateIp(m[1]!);
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l);
  }
  return true;
}

export async function assertPublicHttpUrl(raw: string, allowPrivate = false): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('URL amont invalide'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocole amont refusé');
  if (u.username || u.password) throw new Error('URL amont avec identifiants refusée');
  if (allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) throw new Error('adresse amont interne refusée');
  return u;
}

// ───────── Playlists HLS
export function looksLikePlaylist(contentType: string | null, url: string, head: string): boolean {
  if (head.trimStart().startsWith('#EXTM3U')) return true;
  return /mpegurl/i.test(contentType ?? '') || /\.m3u8?(\?|$)/i.test(url);
}

/** Types MIME génériques : ils ne disent pas ce que contient la réponse, un début de flux peut être examiné. */
export function isGenericContentType(contentType: string | null | undefined): boolean {
  const t = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
  return t === '' || t === 'application/octet-stream' || t === 'binary/octet-stream' || t === 'application/x-octet-stream' || t === 'application/unknown';
}

const MEDIA_BY_EXT: Record<string, string> = {
  ts: 'video/mp2t', m2ts: 'video/mp2t', mts: 'video/mp2t', m4s: 'video/mp4', mp4: 'video/mp4', m4v: 'video/mp4', cmfv: 'video/mp4',
  m4a: 'audio/mp4', cmfa: 'audio/mp4', aac: 'audio/aac', mp3: 'audio/mpeg', ac3: 'audio/ac3', ec3: 'audio/eac3',
  vtt: 'text/vtt', webvtt: 'text/vtt', mpd: 'application/dash+xml', webm: 'video/webm',
};

/**
 * Type MIME à annoncer pour un média relayé. Un type précis du fournisseur est conservé ; absent ou générique,
 * il est déduit de l'extension du chemin (jamais de la query), puis de l'octet de synchro MPEG-TS, sinon `fallback`.
 */
export function mediaContentType(contentType: string | null | undefined, url: string, head?: Buffer, fallback: string | null = null): string | null {
  if (!isGenericContentType(contentType)) return contentType ?? null;
  let ext = '';
  try { ext = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase() ?? ''; } catch { /* URL illisible : pas d'extension */ }
  const byExt = MEDIA_BY_EXT[ext];
  if (byExt) return byExt;
  if (head && head.length >= 1 && head[0] === 0x47) return 'video/mp2t';
  return contentType?.trim() ? contentType : fallback;
}

/** Un début de flux annonce-t-il une playlist HLS ? (BOM UTF-8 et espaces initiaux tolérés.) */
export function startsLikePlaylist(head: Buffer): boolean {
  let i = 0;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) i = 3;
  while (i < head.length && (head[i] === 0x20 || head[i] === 0x09 || head[i] === 0x0a || head[i] === 0x0d)) i++;
  return head.subarray(i, i + 7).toString('latin1') === '#EXTM3U';
}

export type BoundedRead = { ok: true; buf: Buffer } | { ok: false; reason: 'too_large' | 'cancelled' };

/**
 * Lit un flux en comptant les octets REELLEMENT reçus (Content-Length absent, faux ou flux chunked inclus) et s'arrête dès que `limit` est dépassé :
 * le reste n'est jamais téléchargé (le flux amont est annulé). `initial` = octets déjà prélevés, comptés dans la limite.
 * `cancelled()` est interrogé avant chaque lecture (client parti) : le flux est alors annulé immédiatement.
 * Le reader est toujours libéré. Une erreur réseau amont est propagée à l'appelant après annulation du flux.
 */
export async function readBounded(reader: ReadableStreamDefaultReader<Uint8Array>, limit: number, initial: Buffer[] = [], cancelled: () => boolean = () => false): Promise<BoundedRead> {
  const chunks = [...initial];
  let size = chunks.reduce((n, c) => n + c.length, 0);
  const stop = async () => { try { await reader.cancel(); } catch { /* flux déjà terminé ou en erreur */ } };
  try {
    if (size > limit) { await stop(); return { ok: false, reason: 'too_large' }; }
    while (true) {
      if (cancelled()) { await stop(); return { ok: false, reason: 'cancelled' }; }
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await stop(); return { ok: false, reason: 'too_large' }; }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    if (cancelled()) return { ok: false, reason: 'cancelled' };
    return { ok: true, buf: Buffer.concat(chunks, size) };
  } catch (e) {
    await stop();
    throw e;
  } finally {
    try { reader.releaseLock(); } catch { /* lecture encore en attente après annulation : le verrou se libère avec le flux */ }
  }
}

/** Réécrit toutes les URI (lignes de média et attributs URI="…") : le lecteur ne voit jamais une adresse du panel. */
export function rewritePlaylist(text: string, base: string, wrap: (absoluteUrl: string, kind: 'uri' | 'media') => string): string {
  const abs = (u: string) => new URL(u, base).href;
  return text.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (t === '') return line;
    if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_m, u: string) => `URI="${wrap(abs(u), 'uri')}"`);
    return wrap(abs(t), 'media');
  }).join('\n');
}

/** Un segment peut-il être servi directement par le fournisseur au lecteur ? Jamais s'il contient un identifiant, ni une playlist imbriquée,
 *  ni une clé ; en HTTP clair seulement si le déploiement l'autorise (les applications mobiles refusent le HTTP clair par défaut). */
export function canGoDirect(abs: string, secrets: string[], allowCleartext: boolean): boolean {
  let u: URL;
  try { u = new URL(abs); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === 'http:' && !allowCleartext) return false;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (/\.m3u8?(\?|$)/i.test(u.pathname + u.search)) return false;
  // Une query ou un fragment peut porter un jeton à nom non standard. Par prudence,
  // ces URL restent au relais au lieu d'être publiées dans la playlist réécrite.
  if (u.search || u.hash) return false;
  let flat: string;
  try { flat = decodeURIComponent(abs.replace(/%(?![0-9a-f]{2})/gi, '%25')); } catch { return false; }
  return !secrets.some((s) => s.length >= 3 && (abs.includes(s) || flat.includes(s) || abs.includes(encodeURIComponent(s))));
}
