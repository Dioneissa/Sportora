/** Lecture d'une playlist M3U. Pure : aucune requête réseau. Le M3U ne distingue pas toujours films et séries : on le déduit prudemment. */
export type ItemType = 'live' | 'movie' | 'series';
export interface M3uEntry { id: string; name: string; group: string; logo: string | null; url: string; tvgId: string | null; type: ItemType; ext: string | null }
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

/** `idOf` fabrique un identifiant opaque à partir de l'URL (HMAC côté serveur) : l'URL, qui peut contenir des identifiants, n'est jamais exposée. */
export function parseM3u(text: string, idOf: (url: string) => string, maxEntries = 100_000): M3uResult {
  const lines = text.split(/\r?\n/);
  const entries: M3uEntry[] = [];
  let epgUrl: string | null = null;
  let skipped = 0;
  let cur: { name: string; group: string; logo: string | null; tvgId: string | null } | null = null;
  let groupOverride: string | null = null;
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
    if (line.startsWith('#')) continue;
    if (!cur) { skipped++; continue; }
    if (!/^https?:\/\//i.test(line)) { skipped++; cur = null; continue; }   // seuls http(s) sont lus (pas de file:, rtmp:…)
    if (entries.length >= maxEntries) { skipped++; cur = null; continue; }
    entries.push({ id: idOf(line), name: cur.name, group: cur.group, logo: cur.logo && /^https?:\/\//i.test(cur.logo) ? cur.logo : null, url: line, tvgId: cur.tvgId, type: classifyUrl(line), ext: extensionOf(line) });
    cur = null; groupOverride = null;
  }
  return { entries, epgUrl, skipped };
}
