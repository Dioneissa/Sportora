/**
 * Client Xtream Codes (API `player_api.php`). Les requêtes passent par un `Fetcher` injecté : en production c'est le relais
 * (contrôle d'adresses internes, redirections suivies à la main, délai), en test un faux serveur. Les identifiants ne sont
 * jamais mis dans un message d'erreur.
 */
export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string>; arrayBuffer?(): Promise<ArrayBuffer> }>;
export type XType = 'live' | 'movie' | 'series';

export interface XCategory { id: string; name: string }
export interface XItem { id: string; name: string; categoryId: string | null; logo: string | null; ext: string | null; rating: string | null; epgId: string | null }
export interface XEpisode { id: string; season: number; episode: number; title: string; ext: string; durationSecs: number | null }
export interface XInfo { active: boolean; status: string; expiresAt: string | null; maxConnections: number | null; activeConnections: number | null }
export interface XEpg { title: string; description: string | null; start: string | null; end: string | null }

export class XtreamError extends Error {
  constructor(readonly code: 'auth' | 'unreachable' | 'invalid_response' | 'http', message: string) { super(message); this.name = 'XtreamError'; }
}

export function normalizeServer(raw: string): string {
  let s = raw.trim();
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new XtreamError('invalid_response', "Adresse du serveur invalide"); }
  if (u.username || u.password) throw new XtreamError('invalid_response', "Mettez l'identifiant et le mot de passe dans leurs champs, pas dans l'adresse");
  if (!/^[a-z0-9.-]+$/i.test(u.hostname) && !/^\[[0-9a-f:]+\]$/i.test(u.hostname)) throw new XtreamError('invalid_response', "Adresse du serveur invalide");
  return `${u.protocol}//${u.host}`;
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' || v === false ? null : String(v));
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v as object) : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
const b64 = (v: unknown): string | null => { const s = str(v); if (!s) return null; try { const d = Buffer.from(s, 'base64').toString('utf8'); return /^[\x20-￿\n\r\t]+$/.test(d) && d.trim() ? d : s; } catch { return s; } };
const unix = (v: unknown): string | null => { const n = Number(v); return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null; };

export class XtreamClient {
  readonly base: string;
  constructor(server: string, private readonly username: string, private readonly password: string, private readonly fetcher: Fetcher) {
    this.base = normalizeServer(server);
  }

  private api(action?: string, params: Record<string, string> = {}): string {
    const q = new URLSearchParams({ username: this.username, password: this.password, ...(action ? { action } : {}), ...params });
    return `${this.base}/player_api.php?${q}`;
  }
  private async call(action?: string, params?: Record<string, string>): Promise<unknown> {
    let res: Awaited<ReturnType<Fetcher>>;
    try { res = await this.fetcher(this.api(action, params)); } catch { throw new XtreamError('unreachable', 'Serveur IPTV injoignable'); }
    if (!res.ok) throw new XtreamError('http', `Le serveur IPTV a répondu HTTP ${res.status}`);
    try { return await res.json(); } catch { throw new XtreamError('invalid_response', "Réponse du serveur IPTV illisible (ce n'est pas un serveur Xtream Codes ?)"); }
  }

  /** Teste la connexion : refuse un compte inconnu ; indique expiration et connexions. */
  async info(): Promise<XInfo> {
    const j = (await this.call()) as { user_info?: Record<string, unknown> } | null;
    const u = j?.user_info;
    if (!u || typeof u !== 'object') throw new XtreamError('invalid_response', "Ce serveur ne répond pas comme un serveur Xtream Codes");
    if (Number(u.auth) !== 1) throw new XtreamError('auth', 'Identifiants refusés par le serveur IPTV');
    const status = String(u.status ?? 'Active');
    return { active: /^active$/i.test(status), status, expiresAt: unix(u.exp_date), maxConnections: Number.isFinite(Number(u.max_connections)) ? Number(u.max_connections) : null, activeConnections: Number.isFinite(Number(u.active_cons)) ? Number(u.active_cons) : null };
  }

  async categories(type: XType): Promise<XCategory[]> {
    const action = type === 'live' ? 'get_live_categories' : type === 'movie' ? 'get_vod_categories' : 'get_series_categories';
    return arr(await this.call(action)).map((c) => ({ id: String(c.category_id ?? ''), name: String(c.category_name ?? 'Sans nom') })).filter((c) => c.id !== '');
  }

  async items(type: XType): Promise<XItem[]> {
    const action = type === 'live' ? 'get_live_streams' : type === 'movie' ? 'get_vod_streams' : 'get_series';
    return arr(await this.call(action)).map((r) => ({
      id: String(r[type === 'series' ? 'series_id' : 'stream_id'] ?? ''), name: String(r.name ?? 'Sans nom'), categoryId: str(r.category_id),
      logo: str(r.stream_icon) ?? str(r.cover), ext: str(r.container_extension), rating: str(r.rating), epgId: str(r.epg_channel_id),
    })).filter((i) => /^\d{1,12}$/.test(i.id));
  }

  async seriesInfo(seriesId: string): Promise<{ name: string | null; plot: string | null; cover: string | null; seasons: Map<number, XEpisode[]> }> {
    if (!/^\d{1,12}$/.test(seriesId)) throw new XtreamError('invalid_response', 'Série invalide');
    const j = (await this.call('get_series_info', { series_id: seriesId })) as { info?: Record<string, unknown>; episodes?: unknown } | null;
    const seasons = new Map<number, XEpisode[]>();
    const eps = j?.episodes;
    const groups: [string, unknown][] = Array.isArray(eps) ? eps.map((g, i) => [String(i + 1), g]) : eps && typeof eps === 'object' ? Object.entries(eps) : [];
    for (const [sn, list] of groups) {
      for (const e of arr(list)) {
        const id = String(e.id ?? '');
        if (!/^\d{1,12}$/.test(id)) continue;
        const info = (e.info && typeof e.info === 'object' ? e.info : {}) as Record<string, unknown>;
        const season = Number(e.season ?? sn) || 1;
        const ep: XEpisode = { id, season, episode: Number(e.episode_num) || 0, title: String(e.title ?? `Épisode ${e.episode_num ?? ''}`).trim(), ext: String(e.container_extension ?? 'mp4').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'mp4', durationSecs: Number.isFinite(Number(info.duration_secs)) ? Number(info.duration_secs) : null };
        (seasons.get(season) ?? seasons.set(season, []).get(season)!).push(ep);
      }
    }
    for (const l of seasons.values()) l.sort((a, b) => a.episode - b.episode);
    return { name: str(j?.info?.name), plot: str(j?.info?.plot), cover: str(j?.info?.cover), seasons };
  }

  /** Programme TV court d'une chaîne, si le fournisseur le fournit. */
  async epg(streamId: string, limit = 6): Promise<XEpg[]> {
    if (!/^\d{1,12}$/.test(streamId)) return [];
    const j = (await this.call('get_short_epg', { stream_id: streamId, limit: String(limit) })) as { epg_listings?: unknown } | null;
    return arr(j?.epg_listings).map((e) => ({ title: b64(e.title) ?? 'Programme', description: b64(e.description), start: unix(e.start_timestamp), end: unix(e.stop_timestamp) }));
  }

  // URLs de lecture (contiennent les identifiants : à ne JAMAIS envoyer à un client).
  private path(kind: 'live' | 'movie' | 'series', id: string, ext: string) {
    return `${this.base}/${kind}/${encodeURIComponent(this.username)}/${encodeURIComponent(this.password)}/${id}.${ext}`;
  }
  liveUrl(id: string, ext: 'm3u8' | 'ts' = 'm3u8') { if (!/^\d{1,12}$/.test(id)) throw new Error('identifiant invalide'); return this.path('live', id, ext); }
  movieUrl(id: string, ext: string) { if (!/^\d{1,12}$/.test(id) || !/^[a-z0-9]{2,5}$/i.test(ext)) throw new Error('identifiant invalide'); return this.path('movie', id, ext); }
  episodeUrl(id: string, ext: string) { if (!/^\d{1,12}$/.test(id) || !/^[a-z0-9]{2,5}$/i.test(ext)) throw new Error('identifiant invalide'); return this.path('series', id, ext); }
  get secrets(): string[] { return [this.username, this.password]; }
}
