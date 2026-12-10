import { Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import type { SourceProfile } from '../iptv/source-profile.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ConnectionsService } from './connections.service.js';
import { parseM3u, type ItemType, type M3uEntry } from './m3u.js';
import { parseXmltv, upcoming, xmltvText, type XmltvGuide } from './xmltv.js';
import type { XEpg, XEpisode, XType } from './xtream.js';

export interface CatalogCategory { id: string; name: string; count: number }
export interface CatalogItem { id: string; name: string; logo: string | null; categoryId: string | null; rating: string | null; ext: string | null; epgId: string | null; type?: ItemType; durationSecs?: number | null }
type Bouquet = { live: string[]; movie: string[]; series: string[] } | null;
type CatalogType = XType | 'unknown';
interface Loaded { at: number; categories: { id: string; name: string }[]; items: CatalogItem[] }
interface M3uLoaded { at: number; entries: M3uEntry[]; epgUrl: string | null; epgUrls: string[] }
interface GuideLoaded { at: number; guide: XmltvGuide }

const TTL_MS = 10 * 60_000;
const GUIDE_TTL_MS = 30 * 60_000;
const MAX_CACHE = 12;
const MAX_GUIDE_BYTES = 60_000_000; // fichier XMLTV reçu (avant décompression) : au-delà, « non disponible »

/** Catalogue d'une connexion : lu à la demande chez le fournisseur et gardé quelques minutes en mémoire (rien n'est recopié en base). */
@Injectable()
export class CatalogService {
  private readonly xcache = new Map<string, Loaded>();
  private readonly mcache = new Map<string, M3uLoaded>();
  private readonly gcache = new Map<string, GuideLoaded>();
  /** Chargements en cours : deux demandes simultanées sur une grosse playlist ne la téléchargent ni ne l'analysent deux fois. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  constructor(private readonly db: SupabaseService, private readonly connections: ConnectionsService) {}

  clear(connectionId?: string) {
    for (const m of [this.xcache, this.mcache, this.gcache] as Map<string, unknown>[]) for (const k of [...m.keys()]) if (!connectionId || k.startsWith(connectionId)) m.delete(k);
  }
  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const p = load().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  private evict<T>(m: Map<string, T & { at: number }>) {
    if (m.size < MAX_CACHE) return;
    const oldest = [...m.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) m.delete(oldest[0]);
  }

  async bouquetFilter(bouquetId: string | null): Promise<Bouquet> {
    if (!bouquetId) return null;
    const { data } = await this.db.admin.from('bouquets').select('category_filter,is_active').eq('id', bouquetId).maybeSingle();
    const b = data as { category_filter?: Record<string, unknown>; is_active?: boolean } | null;
    if (!b || b.is_active === false) return null;
    const l = (k: string) => (Array.isArray(b.category_filter?.[k]) ? (b.category_filter![k] as unknown[]).map(String) : []);
    return { live: l('live'), movie: l('movie'), series: l('series') };
  }

  private async m3u(connectionId: string, now = Date.now()): Promise<M3uLoaded> {
    const hit = this.mcache.get(connectionId);
    if (hit && now - hit.at < TTL_MS) return hit;
    return this.once(`m3u:${connectionId}`, async () => {
      const c = await this.connections.secrets(connectionId);
      if (!c || c.secrets.kind !== 'm3u') throw new Error('connexion M3U introuvable');
      const text = 'content' in c.secrets ? c.secrets.content : await this.fetchText(c.secrets.url, c.secrets.profile, connectionId);
      const key = Buffer.from(`${connectionId}:m3u-id`);
      const r = parseM3u(text, (u) => createHmac('sha256', key).update(u).digest('base64url').slice(0, 16));
      const loaded = { at: now, entries: r.entries, epgUrl: r.epgUrl, epgUrls: r.epgUrls };
      this.evict(this.mcache); this.mcache.set(connectionId, loaded);
      return loaded;
    });
  }

  /** Guide XMLTV annoncé par la playlist M3U : lu une fois (cache 30 min), réduit à la fenêtre utile. Null si absent, trop gros ou illisible. */
  private async guide(connectionId: string): Promise<XmltvGuide | null> {
    const hit = this.gcache.get(connectionId);
    if (hit && Date.now() - hit.at < GUIDE_TTL_MS) return hit.guide;
    return this.once(`guide:${connectionId}`, async () => {
      const c = await this.connections.secrets(connectionId);
      const urls = (await this.m3u(connectionId)).epgUrls;
      if (!c || urls.length === 0) return null;
      const fetch = this.connections.fetcherFor(c.secrets.profile, connectionId);
      const merged: XmltvGuide = new Map();
      for (const url of urls.slice(0, 3)) {   // quelques guides au plus : une playlist ne nous fait pas parcourir une liste d'adresses sans fin
        try {
          const res = await fetch(url);
          if (!res.ok) continue;
          const buf = res.arrayBuffer ? Buffer.from(await res.arrayBuffer()) : Buffer.from(await res.text(), 'utf8');
          if (buf.length > MAX_GUIDE_BYTES) continue;
          for (const [ch, list] of parseXmltv(xmltvText(buf))) merged.set(ch, [...(merged.get(ch) ?? []), ...list]);
        } catch { /* ce guide est illisible : on essaie le suivant, jamais d'erreur côté lecture */ }
      }
      for (const l of merged.values()) l.sort((a, b) => a.start.localeCompare(b.start));
      const guide = merged.size > 0 ? merged : null;
      if (guide) this.gcache.set(connectionId, { at: Date.now(), guide });
      return guide;
    });
  }
  private async fetchText(url: string, profile?: SourceProfile | null, key?: string): Promise<string> {
    const res = await this.connections.fetcherFor(profile, key)(url);
    if (!res.ok) throw new Error(`playlist : HTTP ${res.status}`);
    const t = await res.text();
    if (t.length > 40_000_000) throw new Error('playlist trop volumineuse');
    return t;
  }

  private async load(connectionId: string, type: CatalogType, now = Date.now()): Promise<Loaded> {
    const key = `${connectionId}:${type}`;
    const hit = this.xcache.get(key);
    if (hit && now - hit.at < TTL_MS) return hit;
    return this.once(`x:${key}`, async () => {
      const c = await this.connections.secrets(connectionId);
      if (!c) throw new Error('connexion introuvable');
      let loaded: Loaded;
      if (c.secrets.kind === 'xtream') {
        if (type === 'unknown') loaded = { at: now, categories: [], items: [] };
        else {
          const x = this.connections.xtream(c.secrets, connectionId);
          const [categories, items] = await Promise.all([x.categories(type), x.items(type)]);
          loaded = { at: now, categories, items };
        }
      } else {
        const m = await this.m3u(connectionId, now);
        const entries = m.entries.filter((e) => e.type === type);
        const groups = [...new Set(entries.map((e) => e.group))];
        loaded = { at: now, categories: groups.map((g) => ({ id: g, name: g })), items: entries.map((e) => ({ id: e.id, name: e.name, logo: e.logo, categoryId: e.group, rating: null, ext: e.ext, epgId: e.tvgId, type: e.type, durationSecs: e.durationSecs })) };
      }
      this.evict(this.xcache); this.xcache.set(key, loaded);
      return loaded;
    });
  }

  private allowedSet(b: Bouquet, type: CatalogType, cats: { id: string; name: string }[]): Set<string> | null {
    if (type === 'unknown') {
      if (!b || [b.live, b.movie, b.series].some((v) => v.length === 0)) return null;
      const want = new Set([...b.live, ...b.movie, ...b.series].map((s) => s.toLowerCase()));
      return new Set(cats.filter((c) => want.has(c.id.toLowerCase()) || want.has(c.name.toLowerCase())).map((c) => c.id));
    }
    const list = b?.[type] ?? [];
    if (list.length === 0) return null; // aucune restriction : tout ce que la connexion fournit
    const want = new Set(list.map((s) => s.toLowerCase()));
    return new Set(cats.filter((c) => want.has(c.id.toLowerCase()) || want.has(c.name.toLowerCase())).map((c) => c.id));
  }

  async categories(connectionId: string, type: CatalogType, bouquetId: string | null): Promise<CatalogCategory[]> {
    const l = await this.load(connectionId, type);
    const allowed = this.allowedSet(await this.bouquetFilter(bouquetId), type, l.categories);
    const count = new Map<string, number>();
    for (const i of l.items) if (i.categoryId) count.set(i.categoryId, (count.get(i.categoryId) ?? 0) + 1);
    return l.categories.filter((c) => !allowed || allowed.has(c.id)).map((c) => ({ ...c, count: count.get(c.id) ?? 0 }));
  }

  async items(connectionId: string, type: CatalogType, bouquetId: string | null, o: { categoryId?: string; q?: string; page?: number; pageSize?: number }) {
    const l = await this.load(connectionId, type);
    const allowed = this.allowedSet(await this.bouquetFilter(bouquetId), type, l.categories);
    const q = o.q?.trim().toLowerCase();
    let rows = l.items.filter((i) => (!allowed || (i.categoryId !== null && allowed.has(i.categoryId))) && (!o.categoryId || i.categoryId === o.categoryId) && (!q || i.name.toLowerCase().includes(q)));
    const pageSize = Math.min(Math.max(o.pageSize ?? 60, 1), 200), page = Math.max(o.page ?? 1, 1);
    const total = rows.length;
    rows = rows.slice((page - 1) * pageSize, page * pageSize);
    return { total, page, pageSize, items: rows.map(({ ext: _e, ...r }) => r) };
  }

  /** Un élément précis, uniquement s'il appartient au bouquet autorisé (le client ne peut pas deviner un identifiant hors bouquet). */
  async find(connectionId: string, type: XType, id: string, bouquetId: string | null): Promise<CatalogItem | null> {
    const l = await this.load(connectionId, type);
    const allowed = this.allowedSet(await this.bouquetFilter(bouquetId), type, l.categories);
    const i = l.items.find((x) => x.id === id);
    if (!i || (allowed && !(i.categoryId !== null && allowed.has(i.categoryId)))) return null;
    return i;
  }

  async m3uEntry(connectionId: string, id: string): Promise<M3uEntry | null> {
    return (await this.m3u(connectionId)).entries.find((e) => e.id === id) ?? null;
  }

  async series(connectionId: string, seriesId: string) {
    const c = await this.connections.secrets(connectionId);
    if (!c || c.secrets.kind !== 'xtream') return null;
    const info = await this.connections.xtream(c.secrets, connectionId).seriesInfo(seriesId);
    return { name: info.name, plot: info.plot, cover: info.cover, seasons: [...info.seasons.entries()].sort((a, b) => a[0] - b[0]).map(([season, eps]) => ({ season, episodes: eps.map((e) => ({ id: e.id, episode: e.episode, title: e.title, durationSecs: e.durationSecs })) })) };
  }
  async episode(connectionId: string, seriesId: string, episodeId: string): Promise<XEpisode | null> {
    const c = await this.connections.secrets(connectionId);
    if (!c || c.secrets.kind !== 'xtream') return null;
    const info = await this.connections.xtream(c.secrets, connectionId).seriesInfo(seriesId);
    for (const eps of info.seasons.values()) { const e = eps.find((x) => x.id === episodeId); if (e) return e; }
    return null;
  }

  /** Programme TV : Xtream (get_short_epg) ou, pour un M3U, le guide XMLTV annoncé par la playlist (via l'identifiant tvg-id de la chaîne). Sinon « non disponible ». */
  async epg(connectionId: string, streamId: string): Promise<{ available: boolean; programs: XEpg[] }> {
    const c = await this.connections.secrets(connectionId);
    if (c?.secrets.kind === 'm3u') {
      try {
        const e = await this.m3uEntry(connectionId, streamId);
        const g = e?.tvgId ? await this.guide(connectionId) : null;
        const programs = e?.tvgId && g ? upcoming(g, e.tvgId) : [];
        return { available: programs.length > 0, programs };
      } catch { return { available: false, programs: [] }; }
    }
    if (!c || c.secrets.kind !== 'xtream') return { available: false, programs: [] };
    try { const programs = await this.connections.xtream(c.secrets, connectionId).epg(streamId); return { available: programs.length > 0, programs }; } catch { return { available: false, programs: [] }; }
  }
}
