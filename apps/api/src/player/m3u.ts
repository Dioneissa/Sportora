/** Lecture d'une playlist M3U. Pure : aucune requête réseau. Le M3U ne distingue pas toujours films et séries : on le déduit prudemment. */
import { sanitizeProfile, type SourceProfile } from '../iptv/source-profile.js';

export type ItemType = 'live' | 'movie' | 'series';
export interface M3uEntry {
  id: string; name: string; group: string; logo: string | null; url: string; tvgId: string | null; type: ItemType; ext: string | null;
  /** Numéro de chaîne (tvg-chno / channel-number) quand la playlist le donne. */
  chno?: number;
  profile?: SourceProfile;
}
/** `epgUrl` = première adresse XMLTV annoncée ; `epgUrls` = toutes (la balise peut en contenir plusieurs, séparées par des virgules). */
export interface M3uResult { entries: M3uEntry[]; epgUrl: string | null; epgUrls: string[]; skipped: number }

const VIDEO_EXT = /\.(mp4|mkv|avi|mov|webm|m4v|wmv|flv)(\?|$)/i;

export function classifyUrl(url: string): ItemType {
  const path = (() => { try { return new URL(url).pathname; } catch { return url; } })();
  if (/\/movie\//i.test(path)) return 'movie';
  if (/\/series\//i.test(path)) return 'series';
  if (VIDEO_EXT.test(path)) return 'movie';
  return 'live';
}

export function extensionOf(url: string): string | null {
  try { const m = /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname); return m ? m[1]!.toLowerCase() : null; } catch { return null; }
}

/**
 * Attributs « clé=valeur » d'une ligne : valeurs entre guillemets doubles, entre apostrophes ou sans guillemets. Clés en minuscules.
 * La clé doit commencer après un espace (ou le début) : « tvg-id » n'est pas lu dans « xtvg-id ».
 */
const ATTR = /(?:^|[\s:])([A-Za-z][A-Za-z0-9_-]*)=(?:"([^"]*)"|'([^']*)'|([^\s",]+))/g;
function attrsOf(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  ATTR.lastIndex = 0;
  for (let m = ATTR.exec(s); m; m = ATTR.exec(s)) {
    const k = m[1]!.toLowerCase();
    const v = (m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (v && !(k in out)) out[k] = v;
  }
  return out;
}

/** Position de la virgule qui sépare les attributs du titre : la première hors guillemets (une apostrophe n'ouvre une valeur qu'après « = »). */
function titleComma(s: string): number {
  let dq = false, sq = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (dq) { if (c === '"') dq = false; continue; }
    if (sq) { if (c === "'") sq = false; continue; }
    if (c === '"' && s[i - 1] === '=') dq = true;
    else if (c === "'" && s[i - 1] === '=') sq = true;
    else if (c === ',') return i;
  }
  return -1;
}

/** Options de lecture embarquées : seuls User-Agent et Referer sont retenus (une playlist ne fixe ni cookie ni autorisation). Valeurs invalides ignorées. */
type Opts = { userAgent?: string; referer?: string };
function optionsFromPairs(pairs: string, decode: boolean): Opts {
  const o: Opts = {};
  for (const part of pairs.split('&')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim().toLowerCase();
    let v = part.slice(i + 1).trim();
    if (decode) { try { v = decodeURIComponent(v); } catch { continue; } }
    if (k === 'user-agent') o.userAgent = v; else if (k === 'referer' || k === 'referrer') o.referer = v;
  }
  return o;
}
function keepValid(o: Opts): SourceProfile | undefined {
  try { return sanitizeProfile(o) ?? undefined; } catch { /* valeur douteuse : on n'applique rien plutôt que de deviner */ return undefined; }
}
/** « #EXTVLCOPT:http-user-agent=… », « #EXTVLCOPT:http-referrer=… » et « #KODIPROP:inputstream.adaptive.(stream|manifest)_headers=… ». */
function optionFromDirective(line: string): Opts | null {
  const vlc = /^#EXTVLCOPT:\s*http-(user-agent|referrer|referer)\s*=\s*(.+)$/i.exec(line);
  if (vlc) return vlc[1]!.toLowerCase() === 'user-agent' ? { userAgent: vlc[2]!.trim() } : { referer: vlc[2]!.trim() };
  const kodi = /^#KODIPROP:\s*inputstream\.adaptive\.(?:stream|manifest)_headers\s*=\s*(.+)$/i.exec(line);
  return kodi ? optionsFromPairs(kodi[1]!, true) : null;
}

const httpUrl = (s: string | undefined): string | null => (s && /^https?:\/\//i.test(s) ? s : null);

/** `idOf` fabrique un identifiant opaque à partir de l'URL (HMAC côté serveur) : l'URL, qui peut contenir des identifiants, n'est jamais exposée. */
export function parseM3u(text: string, idOf: (url: string) => string, maxEntries = 100_000): M3uResult {
  const entries: M3uEntry[] = [];
  let epgUrls: string[] = [];
  let skipped = 0;
  let cur: { name: string; group: string; logo: string | null; tvgId: string | null; chno?: number } | null = null;
  let groupOverride: string | null = null;
  let pending: Opts = {};
  // Parcours ligne à ligne sans tableau intermédiaire : une playlist de plusieurs dizaines de Mo ne double pas sa taille en mémoire.
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (pos < text.length) {
    let end = text.indexOf('\n', pos);
    if (end < 0) end = text.length;
    const line = text.slice(pos, end).trim();
    pos = end + 1;
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) {
      const a = attrsOf(line);
      epgUrls = (a['url-tvg'] ?? a['x-tvg-url'] ?? '').split(',').map((s) => s.trim()).filter((s) => httpUrl(s));
      continue;
    }
    if (/^#EXTGRP:/i.test(line)) { groupOverride = line.slice(8).trim() || null; continue; }
    if (/^#EXTINF:/i.test(line)) {
      const body = line.slice(8);
      const comma = titleComma(body);
      const a = attrsOf(comma >= 0 ? body.slice(0, comma) : body);
      const title = comma >= 0 ? body.slice(comma + 1).trim() : '';
      const chnoRaw = Number(a['tvg-chno'] ?? a['channel-number']);
      cur = {
        name: title || a['tvg-name'] || 'Sans nom', group: a['group-title'] ?? groupOverride ?? 'Sans catégorie',
        logo: a['tvg-logo'] ?? null, tvgId: a['tvg-id'] ?? null, ...(Number.isInteger(chnoRaw) && chnoRaw > 0 ? { chno: chnoRaw } : {}),
      };
      continue;
    }
    if (line.startsWith('#')) { const d = optionFromDirective(line); if (d) pending = { ...pending, ...d }; continue; }
    if (!cur) { skipped++; pending = {}; continue; }
    // Style Kodi : « http://hote/flux.m3u8|User-Agent=X&Referer=Y » — la partie après « | » n'appartient pas à l'URL.
    let url = line; let opts: Opts = pending;
    const pipe = line.indexOf('|');
    if (pipe > 0 && /^https?:\/\//i.test(line) && /^(user-agent|referer|referrer)=/i.test(line.slice(pipe + 1))) { url = line.slice(0, pipe); opts = { ...pending, ...optionsFromPairs(line.slice(pipe + 1), true) }; }
    pending = {};
    if (!/^https?:\/\//i.test(url)) { skipped++; cur = null; continue; }   // seuls http(s) sont lus (pas de file:, rtmp:…)
    if (entries.length >= maxEntries) { skipped++; cur = null; continue; }
    const profile = keepValid(opts);
    entries.push({ id: idOf(url), name: cur.name, group: cur.group, logo: httpUrl(cur.logo ?? undefined), url, tvgId: cur.tvgId, type: classifyUrl(url), ext: extensionOf(url), ...(cur.chno ? { chno: cur.chno } : {}), ...(profile ? { profile } : {}) });
    cur = null; groupOverride = null;
  }
  return { entries, epgUrl: epgUrls[0] ?? null, epgUrls, skipped };
}
