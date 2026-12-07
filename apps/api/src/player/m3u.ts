/** Lecture d'une playlist M3U. Pure : aucune requête réseau. Le M3U ne distingue pas toujours films et séries : on le déduit prudemment. */
export type ItemType = 'live' | 'movie' | 'series';
import { sanitizeProfile, type SourceProfile } from '../iptv/source-profile.js';
export interface M3uEntry { id: string; name: string; group: string; logo: string | null; url: string; tvgId: string | null; type: ItemType; ext: string | null; profile?: SourceProfile }
export interface M3uResult { entries: M3uEntry[]; epgUrl: string | null; skipped: number }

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

const attr = (line: string, name: string) => new RegExp(`${name}="([^"]*)"`, 'i').exec(line)?.[1]?.trim() || null;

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

/** `idOf` fabrique un identifiant opaque à partir de l'URL (HMAC côté serveur) : l'URL, qui peut contenir des identifiants, n'est jamais exposée. */
export function parseM3u(text: string, idOf: (url: string) => string, maxEntries = 100_000): M3uResult {
  const lines = text.split(/\r?\n/);
  const entries: M3uEntry[] = [];
  let epgUrl: string | null = null;
  let skipped = 0;
  let cur: { name: string; group: string; logo: string | null; tvgId: string | null } | null = null;
  let groupOverride: string | null = null;
  let pending: Opts = {};
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#EXTM3U/i.test(line)) { epgUrl = attr(line, 'url-tvg') ?? attr(line, 'x-tvg-url'); continue; }
    if (/^#EXTGRP:/i.test(line)) { groupOverride = line.slice(8).trim() || null; continue; }
    if (/^#EXTINF:/i.test(line)) {
      const comma = line.indexOf(',', line.lastIndexOf('"') + 1 > 0 ? line.lastIndexOf('"') : 0);
      const title = comma >= 0 ? line.slice(comma + 1).trim() : '';
      cur = { name: title || attr(line, 'tvg-name') || 'Sans nom', group: attr(line, 'group-title') ?? groupOverride ?? 'Sans catégorie', logo: attr(line, 'tvg-logo'), tvgId: attr(line, 'tvg-id') };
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
    entries.push({ id: idOf(url), name: cur.name, group: cur.group, logo: cur.logo && /^https?:\/\//i.test(cur.logo) ? cur.logo : null, url, tvgId: cur.tvgId, type: classifyUrl(url), ext: extensionOf(url), ...(profile ? { profile } : {}) });
    cur = null; groupOverride = null;
  }
  return { entries, epgUrl, skipped };
}
