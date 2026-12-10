import { BadRequestException, ForbiddenException, Injectable, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { DEVICE_KEY_RE } from '../premium/entitlement.js';
import { PremiumService } from '../premium/premium.service.js';
import type { PlanTier } from '../streaming/rights.js';
import { denialText } from '../iptv/channel-access.js';
import { CHANNEL_SELECT, IptvRelayService, type ChannelFull } from '../iptv/iptv-relay.service.js';
import { redact } from '../iptv/redact.js';

/** Qui regarde : pays (en-tête du proxy), niveau d'abonnement réel. Jamais décidé par le client. */
export interface Viewer {
  userId: string | null; country: string | null; tier: PlanTier; subMaxDevices?: number | null; hasSub?: boolean;
  /** Compte suspendu : plus aucune lecture. */
  suspended?: boolean;
  /** Chaînes payantes comprises dans l'offre du client ; null/absent = toutes. */
  channelIds?: string[] | null;
}

export interface CatalogItem {
  id: string; kind: 'iptv' | 'free'; name: string; logoUrl: string | null; country: string | null; languages: string[];
  category: string | null; description: string | null; requiresPlan: PlanTier; access: 'available' | 'locked'; live: boolean; favorite: boolean; isDemo: boolean;
}
export interface Filters { q?: string; country?: string; language?: string; category?: string; liveOnly?: boolean; favoritesOnly?: boolean; ids?: string[] }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const MATCH_EMBED = 'match:matches(id,starts_at,status,home_score,away_score,competition:competitions(id,name,logo_url),home:teams!home_team_id(id,name,logo_url),away:teams!away_team_id(id,name,logo_url))';
const SCHEDULE_SELECT = `channel_id,match_id,starts_at,ends_at,countries,status,${MATCH_EMBED}`;
type Sched = { channel_id: string; match_id: string; starts_at: string | null; ends_at: string | null; countries: string[]; status: string; match: { id: string; starts_at: string; status: string; home_score: number | null; away_score: number | null; competition: unknown; home: unknown; away: unknown } | null };
const GRACE_MS = 3 * 3600_000; // durée supposée d'une diffusion quand la fin n'est pas connue

function window(s: Sched) {
  const start = Date.parse(s.starts_at ?? s.match?.starts_at ?? '');
  const end = s.ends_at ? Date.parse(s.ends_at) : start + GRACE_MS;
  return { start, end };
}
export function scheduleState(s: Sched, now = Date.now()): 'live' | 'upcoming' | 'past' | 'cancelled' {
  if (s.status === 'cancelled') return 'cancelled';
  if (s.status === 'ended') return 'past';
  const { start, end } = window(s);
  if (s.status === 'live' || s.match?.status === 'live') return 'live';
  if (!Number.isFinite(start)) return 'upcoming';
  if (now < start) return 'upcoming';
  return now <= end ? 'live' : 'past';
}
const visibleIn = (s: Sched, country: string | null) => s.countries.length === 0 || (!!country && s.countries.includes(country));

@Injectable()
export class TvService {
  constructor(private readonly db: SupabaseService, private readonly relay: IptvRelayService, private readonly premium: PremiumService) {}

  /** Niveau effectif pour UNE chaîne : l'abonnement n'ouvre que les chaînes comprises dans l'offre. */
  private tierFor(v: Viewer, channelId: string): PlanTier {
    if (v.tier === 'free') return 'free';
    return !v.channelIds || v.channelIds.includes(channelId) ? v.tier : 'free';
  }

  // ───────────────── lecture
  private async iptvChannels(ids?: string[]): Promise<ChannelFull[]> {
    let q = this.db.admin.from('iptv_channels').select(CHANNEL_SELECT).eq('is_active', true).order('name').limit(1000);
    if (ids) q = q.in('id', ids);
    const { data, error } = await q;
    if (error) { this.relay.warnOnce(error.message); return []; }
    return ((data ?? []) as unknown as ChannelFull[]).map((c) => this.relay.shape(c));
  }

  private async freeChannels(ids?: string[]) {
    let q = this.db.admin.from('live_channels').select('id,name,country,languages,logo_url,stream_url,protocol').eq('is_active', true).order('name').limit(500);
    if (ids) q = q.in('id', ids);
    const { data, error } = await q;
    if (error) return [];
    return data ?? [];
  }

  private async schedulesFor(filter: { channelIds?: string[]; matchId?: string }, fromMs?: number, toMs?: number): Promise<Sched[]> {
    let q = this.db.admin.from('iptv_match_channels').select(SCHEDULE_SELECT).limit(2000);
    if (filter.channelIds) q = q.in('channel_id', filter.channelIds);
    if (filter.matchId) q = q.eq('match_id', filter.matchId);
    const { data, error } = await q;
    if (error) return [];
    const rows = (data ?? []) as unknown as Sched[];
    if (fromMs === undefined) return rows;
    return rows.filter((s) => { const w = window(s); return w.end >= fromMs && w.start <= (toMs ?? Infinity); });
  }

  private async favoriteIds(v: Viewer): Promise<Set<string>> {
    if (!v.userId) return new Set();
    const { data } = await this.db.admin.from('channel_favorites').select('channel_id').eq('user_id', v.userId);
    return new Set((data ?? []).map((r) => r.channel_id as string));
  }

  /** Catalogue visible par CE visiteur : seules les chaînes réellement lisibles (ou réservées à un abonnement) apparaissent. */
  async catalogue(v: Viewer, f: Filters = {}): Promise<CatalogItem[]> {
    const now = Date.now();
    const [iptv, free, favs] = await Promise.all([this.iptvChannels(f.ids), this.freeChannels(f.ids), this.favoriteIds(v)]);
    const scheds = iptv.length ? await this.schedulesFor({ channelIds: iptv.map((c) => c.id) }, now - 1000, now + 48 * 3600_000) : [];
    const liveIds = new Set(scheds.filter((s) => visibleIn(s, v.country) && scheduleState(s, now) === 'live').map((s) => s.channel_id));
    const out: CatalogItem[] = [];
    for (const c of iptv) {
      const a = this.relay.access(c, v.country, this.tierFor(v, c.id));
      if (a.state === 'denied') continue; // pas de licence / pays / expirée / désactivée : jamais présentée comme disponible
      out.push({ id: c.id, kind: 'iptv', name: c.name, logoUrl: c.logo_url, country: c.country, languages: c.languages, category: c.category, description: c.description,
        requiresPlan: c.requires_plan, access: a.state, live: liveIds.has(c.id), favorite: favs.has(c.id), isDemo: c.is_demo });
    }
    for (const c of free) {
      out.push({ id: c.id, kind: 'free', name: c.name, logoUrl: c.logo_url, country: c.country, languages: c.languages ?? [], category: 'sport', description: 'Chaîne gratuite diffusée par son éditeur.',
        requiresPlan: 'free', access: 'available', live: true, favorite: favs.has(c.id), isDemo: false });
    }
    const q = f.q ? norm(f.q) : '';
    return out
      .filter((c) => (!q || norm(c.name).includes(q))
        && (!f.country || c.country?.toUpperCase() === f.country.toUpperCase())
        && (!f.language || c.languages.map((l) => l.toLowerCase()).includes(f.language.toLowerCase()))
        && (!f.category || c.category === f.category)
        && (!f.liveOnly || c.live)
        && (!f.favoritesOnly || c.favorite))
      .sort((a, b) => Number(b.live) - Number(a.live) || a.name.localeCompare(b.name));
  }

  async channelPage(id: string, v: Viewer) {
    const [item] = await this.catalogue(v, { ids: [id] });
    const ch = await this.relay.loadChannel(id);
    if (!ch && !item) throw new NotFoundException('Chaîne introuvable');
    let access: { state: 'available' | 'locked' | 'denied'; reason?: string; message?: string };
    if (item) access = { state: item.access };
    else if (ch) { const a = this.relay.access(ch, v.country, this.tierFor(v, ch.id)); access = a.state === 'denied' ? { state: 'denied', reason: a.reason, message: denialText(a.reason) } : { state: a.state }; }
    else access = { state: 'denied', reason: 'inactive', message: denialText('inactive') };
    if (access.state === 'denied' && !ch) throw new NotFoundException('Chaîne introuvable');
    if (!item && access.state === 'denied') {
      // Une chaîne non autorisée n'est pas détaillée au public : seulement le motif.
      return { channel: { id, name: ch!.name, logoUrl: ch!.logo_url }, access, schedule: { now: [], upcoming: [], past: [] }, favorite: false };
    }
    const scheds = (await this.schedulesFor({ channelIds: [id] })).filter((s) => visibleIn(s, v.country) && s.match);
    const now = Date.now();
    const shape = (s: Sched) => ({ matchId: s.match_id, startsAt: s.starts_at ?? s.match!.starts_at, endsAt: s.ends_at, status: s.match!.status, homeScore: s.match!.home_score, awayScore: s.match!.away_score,
      competition: s.match!.competition, home: s.match!.home, away: s.match!.away });
    const by = (st: string) => scheds.filter((s) => scheduleState(s, now) === st).map(shape);
    return {
      channel: item ?? { id, name: ch!.name, logoUrl: ch!.logo_url },
      access,
      schedule: { now: by('live'), upcoming: by('upcoming').sort((a, b) => a.startsAt.localeCompare(b.startsAt)), past: by('past').sort((a, b) => b.startsAt.localeCompare(a.startsAt)).slice(0, 30) },
      favorite: item?.favorite ?? false,
    };
  }

  /** Chaînes qui diffusent un match (un match peut avoir plusieurs chaînes), avec l'état d'accès du visiteur. */
  async matchChannels(matchId: string, v: Viewer) {
    const scheds = (await this.schedulesFor({ matchId })).filter((s) => visibleIn(s, v.country) && s.status !== 'cancelled');
    if (scheds.length === 0) return [];
    const chans = await this.iptvChannels(scheds.map((s) => s.channel_id));
    const out: { channelId: string; name: string; logoUrl: string | null; access: 'available' | 'locked'; requiresPlan: PlanTier; startsAt: string | null }[] = [];
    for (const s of scheds) {
      const c = chans.find((x) => x.id === s.channel_id); if (!c) continue;
      const a = this.relay.access(c, v.country, this.tierFor(v, c.id));
      if (a.state === 'denied') continue;
      out.push({ channelId: c.id, name: c.name, logoUrl: c.logo_url, access: a.state, requiresPlan: c.requires_plan, startsAt: s.starts_at });
    }
    return out;
  }

  // ───────────────── lecture d'une chaîne
  /** Sources lisibles (par priorité) d'une chaîne pour ce visiteur. Les refus sont journalisés et expliqués. */
  async play(channelId: string, v: Viewer, ctx: { origin: string; matchId?: string; platform?: string | null; deviceId?: string | null }) {
    if (v.suspended) throw new ForbiddenException({ reason: 'suspended', message: denialText('suspended') });
    const free = (await this.freeChannels([channelId]))[0];
    if (free) {
      await this.touchHistory(v, channelId, ctx.matchId);
      return { channelId, sources: [{ id: free.id, protocol: free.protocol, url: free.stream_url, drm: null, priority: 0 }], officialLinks: [] as string[] };
    }
    const ch = await this.relay.loadChannel(channelId);
    if (!ch) throw new NotFoundException('Chaîne introuvable');
    const a = this.relay.access(ch, v.country, this.tierFor(v, ch.id));
    if (a.state === 'denied') {
      await this.logError(v, { channelId, matchId: ctx.matchId, code: `denied:${a.reason}`, platform: ctx.platform });
      throw new ForbiddenException({ reason: a.reason, message: denialText(a.reason) });
    }
    if (a.state === 'locked') {
      await this.logError(v, { channelId, matchId: ctx.matchId, code: 'denied:plan', platform: ctx.platform });
      throw new ForbiddenException({ reason: 'plan', message: denialText('plan'), loggedIn: !!v.userId });
    }
    const needsPremium = a.sources.some((s) => (s.requires_plan ?? ch.requires_plan) !== 'free');
    if (needsPremium) {
      if (!v.userId) throw new ForbiddenException({ reason: 'plan', message: denialText('plan'), loggedIn: false });
      if (v.hasSub) {
        if (!ctx.deviceId || !DEVICE_KEY_RE.test(ctx.deviceId)) throw new BadRequestException("Identifiant d'appareil requis pour une chaîne réservée aux abonnés");
        await this.premium.authorizeDevice(v.userId, ctx.deviceId, ctx.platform?.slice(0, 40) ?? null, v.subMaxDevices ?? 2);
      }
    }
    await this.touchHistory(v, channelId, ctx.matchId);
    return {
      channelId,
      // Ordre de priorité : le client essaie la première, puis bascule sur la suivante en cas d'échec.
      sources: a.sources.map((s) => ({ id: s.id, protocol: s.protocol === 'external_link' ? 'hls' : s.protocol, drm: s.drm_scheme ?? null, priority: s.priority,
        url: this.relay.playbackUrl(ctx.origin, v.userId ?? 'anon', ch.id, s.id, v.country, s.protocol) })),
      officialLinks: a.external.map((s) => s.url).filter((u): u is string => !!u && u.startsWith('https://')),
    };
  }

  /** Flux de match : chaînes IPTV programmées pour ce match, au même format que les autres sources. */
  async matchPlayables(matchId: string, v: Viewer, origin: string): Promise<{ sources: { id: string; protocol: string; url: string; drm: string | null; label: string }[]; locked: string[]; needsDevice: boolean }> {
    const empty = { sources: [], locked: [], needsDevice: false };
    if (!this.relay.enabled) return empty;
    const scheds = (await this.schedulesFor({ matchId })).filter((s) => visibleIn(s, v.country) && s.status !== 'cancelled');
    if (scheds.length === 0) return empty;
    const chans = await this.iptvChannels(scheds.map((s) => s.channel_id));
    const sources: { id: string; protocol: string; url: string; drm: string | null; label: string }[] = []; const locked: string[] = []; let needsDevice = false;
    for (const c of chans) {
      const a = this.relay.access(c, v.country, this.tierFor(v, c.id));
      if (a.state === 'locked') { locked.push(`tv:${c.id}`); continue; }
      if (a.state !== 'available') continue;
      for (const s of a.sources) {
        if (!v.userId && (s.requires_plan ?? c.requires_plan) !== 'free') continue;
        if ((s.requires_plan ?? c.requires_plan) !== 'free') needsDevice = true;
        sources.push({ id: s.id, protocol: s.protocol === 'external_link' ? 'hls' : s.protocol, drm: s.drm_scheme ?? null, label: c.name, url: this.relay.playbackUrl(origin, v.userId ?? 'anon', c.id, s.id, v.country, s.protocol) });
      }
    }
    return { sources, locked, needsDevice };
  }

  // ───────────────── favoris, historique, erreurs
  async setFavorite(v: Viewer, channelId: string, on: boolean) {
    if (!v.userId) throw new ForbiddenException('Connexion requise');
    const exists = (await this.iptvChannels([channelId])).length + (await this.freeChannels([channelId])).length > 0;
    if (!exists) throw new NotFoundException('Chaîne introuvable');
    const t = this.db.admin.from('channel_favorites');
    const { error } = on ? await t.upsert({ user_id: v.userId, channel_id: channelId }) : await t.delete().eq('user_id', v.userId).eq('channel_id', channelId);
    if (error) throw new InternalServerErrorException('Mise à jour des favoris impossible');
    return { ok: true, favorite: on };
  }

  async history(v: Viewer) {
    if (!v.userId) return [];
    const { data } = await this.db.admin.from('channel_history').select('channel_id,last_played_at,plays').eq('user_id', v.userId).order('last_played_at', { ascending: false }).limit(50);
    const rows = data ?? [];
    if (rows.length === 0) return [];
    const items = await this.catalogue(v, { ids: rows.map((r) => r.channel_id as string) });
    return rows.flatMap((r) => { const it = items.find((i) => i.id === r.channel_id); return it ? [{ ...it, lastPlayedAt: r.last_played_at as string, plays: r.plays as number }] : []; });
  }

  private async touchHistory(v: Viewer, channelId: string, matchId?: string) {
    if (!v.userId) return;
    const { data } = await this.db.admin.from('channel_history').select('plays').eq('user_id', v.userId).eq('channel_id', channelId).maybeSingle();
    await this.db.admin.from('channel_history').upsert({ user_id: v.userId, channel_id: channelId, match_id: matchId ?? null, plays: ((data?.plays as number | undefined) ?? 0) + 1, last_played_at: new Date().toISOString() });
  }

  async logError(v: Viewer, e: { channelId?: string; sourceId?: string; matchId?: string; code: string; message?: string; platform?: string | null }) {
    // Message expurgé avant stockage : une URL de lecture contient un jeton temporaire.
    const { error } = await this.db.admin.from('playback_errors').insert({
      user_id: v.userId, channel_id: e.channelId ?? null, source_id: e.sourceId ?? null, match_id: e.matchId ?? null,
      code: e.code.slice(0, 60), message: e.message ? redact(e.message).slice(0, 300) : null, platform: e.platform?.slice(0, 40) ?? null, country: v.country,
    });
    if (error) this.relay.warnOnce(error.message);
  }
}
