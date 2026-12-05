import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { GoalClient, GoalUnavailable } from './goal.client.js';
import { toInt, normalizeGoalFixture, normalizeGoalScorers, normalizeGoalStandings } from './goal.normalize.js';
import { goalOwnedEspnKeys, normName } from './owned.js';
import type { NormalizedMatch } from '../sports-data/types.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface TrackedComp { id: string; name: string; goalId: string; espnKey: string | null; priority: number; lastSeason: string | null }

const MIN = 60_000;
/** Pays GOAL (normalisé) → code ESPN des clés de ligues (`soccer-eng.1`). */
const ESPN_COUNTRY: Record<string, string> = { england: 'eng', spain: 'esp', germany: 'ger', italy: 'ita', france: 'fra', portugal: 'por', netherlands: 'ned',
  belgium: 'bel', turkey: 'tur', scotland: 'sco', greece: 'gre', russia: 'rus', sweden: 'swe', norway: 'nor', denmark: 'den', switzerland: 'sui', austria: 'aut',
  usa: 'usa', mexico: 'mex', brazil: 'bra', argentina: 'arg', colombia: 'col', chile: 'chi', uruguay: 'uru', 'saudi arabia': 'ksa', japan: 'jpn', australia: 'aus' };
/** Cadences par compétition suivie. Chaque appel respecte les réserves du quota (priorité « normal »/« low »). */
const FIXTURES_EVERY = 60 * MIN, STANDINGS_EVERY = 3 * 60 * MIN, SCORERS_EVERY = 6 * 60 * MIN, LIVE_FALLBACK_EVERY = 2 * MIN, TEAMS_EVERY = 24 * 60 * MIN;

@Injectable()
export class GoalSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('GoalSync');
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly last = new Map<string, number>();
  private teamIndex: { at: number; byGoal: Map<string, string>; byName: Map<string, string[]> } | null = null;
  /** Renseigné par GoalLiveService : tant que le WebSocket est connecté, le repli REST du live est inutile. */
  wsConnected = () => false;
  lastCycle: { at: string; ms: number; calls: number; errors: string[] } | null = null;

  constructor(private readonly db: SupabaseService, private readonly goal: GoalClient) {}

  onModuleInit() {
    if (!this.goal.enabled()) { this.log.log('GOAL désactivée (GOAL_API_KEY absente ou GOAL_ENABLED=off)'); return; }
    void this.refreshOwned();
    this.timer = setInterval(() => void this.cycle(), MIN);
    this.timer.unref();
    setTimeout(() => void this.cycle(), 8_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); void this.goal.flush(); }

  // ---------- compétitions suivies ----------
  async tracked(): Promise<TrackedComp[]> {
    const { data, error } = await this.db.admin.from('competitions').select('id,name,external_ids,track_priority,season_label')
      .eq('tracked', true).not('external_ids->>goal', 'is', null).order('track_priority', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, goalId: (c.external_ids as Obj).goal as string,
      espnKey: ((c.external_ids as Obj).espn as string | undefined) ?? null, priority: (c.track_priority as number) ?? 0, lastSeason: (c.season_label as string | null) ?? null }));
  }

  async refreshOwned() {
    try { const t = await this.tracked(); goalOwnedEspnKeys.clear(); for (const c of t) if (c.espnKey) goalOwnedEspnKeys.add(c.espnKey); } catch (e) { this.log.warn(`owned: ${(e as Error).message}`); }
  }

  /** Suit une ligue GOAL : crée (ou rattache à l'existante par nom) la compétition Sportora. 1 requête. */
  async trackLeague(goalLeagueId: string, priority: number, espnKey?: string) {
    const r = await this.goal.get<{ data?: Obj }>(`/leagues/${encodeURIComponent(goalLeagueId)}`, { priority: 'high', ttlMs: 24 * 60 * MIN });
    const l = r.body?.data;
    if (r.status !== 200 || !l?.id) throw new Error('Ligue GOAL introuvable');
    const { data: sport } = await this.db.admin.from('sports').select('id').eq('slug', 'football').single();
    if (!sport) throw new Error('Sport football absent');
    let { data: row } = await this.db.admin.from('competitions').select('id,external_ids').eq('external_ids->>goal', l.id).maybeSingle();
    if (!row) {
      // Rattachement à une compétition existante de même nom (ex. importée d'ESPN) : un seul enregistrement par championnat.
      const { data: same } = await this.db.admin.from('competitions').select('id,name,external_ids,country_code').eq('sport_id', sport.id).ilike('name', String(l.name));
      const hit = (same ?? []).filter((c) => normName(c.name as string) === normName(String(l.name)));
      if (hit.length === 1) row = { id: hit[0].id, external_ids: hit[0].external_ids };
    }
    if (!row) {
      // Championnat ESPN équivalent (« English Premier League » ↔ « Premier League »), seulement si le pays correspond
      // au code de la clé ESPN : jamais « Ligue 1 » du Sénégal rattachée à la Ligue 1 française.
      const code = ESPN_COUNTRY[normName(String(l.countryName ?? l.country?.name ?? ''))];
      let cand: Obj[] = [];
      if (espnKey) { const r2 = await this.db.admin.from('competitions').select('id,name,external_ids').eq('sport_id', sport.id).eq('external_ids->>espn', espnKey); cand = r2.data ?? []; }
      else if (code) {
        const r2 = await this.db.admin.from('competitions').select('id,name,external_ids').eq('sport_id', sport.id).like('external_ids->>espn', `soccer-${code}.%`);
        cand = (r2.data ?? []).filter((c) => normName(c.name as string).endsWith(normName(String(l.name))) && !(c.external_ids as Obj).goal);
      }
      if (cand.length === 1) row = { id: cand[0].id, external_ids: cand[0].external_ids };
    }
    const patch = { tracked: true, track_priority: priority, logo_url: l.logo ?? null, season_label: l.season ?? null, has_standings: true, has_scorers: true };
    if (row) {
      const ext = { ...(row.external_ids as Obj), goal: l.id, goalApiId: l.apiId };
      const u = await this.db.admin.from('competitions').update({ ...patch, external_ids: ext }).eq('id', row.id).select('id,name').single();
      if (u.error) throw new Error(u.error.message);
      await this.refreshOwned();
      return { id: u.data.id as string, name: u.data.name as string, attached: true };
    }
    const ins = await this.db.admin.from('competitions').insert({ sport_id: sport.id, name: l.name, external_ids: { goal: l.id, goalApiId: l.apiId }, ...patch }).select('id,name').single();
    if (ins.error) throw new Error(ins.error.message);
    await this.refreshOwned();
    return { id: ins.data.id as string, name: ins.data.name as string, attached: false };
  }

  async untrack(competitionId: string) {
    const { error } = await this.db.admin.from('competitions').update({ tracked: false }).eq('id', competitionId);
    if (error) throw new Error(error.message);
    await this.refreshOwned();
  }

  // ---------- cycle ----------
  private due(key: string, every: number) { return Date.now() - (this.last.get(key) ?? 0) >= every; }
  private mark(key: string) { this.last.set(key, Date.now()); }

  /** Déclenchement manuel (admin) : attend la fin d'un cycle éventuellement en cours, puis en lance un. */
  async runNow(force: boolean) {
    for (let i = 0; this.busy && i < 600; i++) await new Promise((r) => setTimeout(r, 500));
    if (force) this.last.clear();
    await this.cycle();
    return this.lastCycle;
  }

  async cycle() {
    if (this.busy || !this.goal.enabled()) return;
    this.busy = true;
    const t0 = Date.now(), calls0 = this.goal.stats.calls, errors: string[] = [];
    try {
      const comps = await this.tracked();
      goalOwnedEspnKeys.clear(); for (const c of comps) if (c.espnKey) goalOwnedEspnKeys.add(c.espnKey);
      for (const c of comps) {
        const run = async (what: string, every: number, fn: () => Promise<void>) => {
          const key = `${what}:${c.id}`;
          if (!this.due(key, every)) return;
          try { await fn(); this.mark(key); }
          catch (e) {
            if (e instanceof GoalUnavailable && (e.reason === 'quota' || e.reason === 'rate_limited' || e.reason === 'unauthorized')) throw e; // on s'arrête : inutile d'insister
            errors.push(`${c.name} ${what}: ${(e as Error).message}`); this.mark(key);
          }
        };
        await run('fixtures', FIXTURES_EVERY, () => this.syncFixtures(c, -2, 7));
        await run('standings', STANDINGS_EVERY, () => this.syncStandings(c));
        await run('scorers', SCORERS_EVERY, () => this.syncScorers(c));
        await run('teams', TEAMS_EVERY, () => this.syncTeams(c));
        if (!this.wsConnected() && (await this.hasLiveOrImminent(c.id))) await run('livefallback', LIVE_FALLBACK_EVERY, () => this.syncFixtures(c, 0, 1, true));
      }
    } catch (e) { errors.push((e as Error).message); this.log.warn(`cycle interrompu: ${(e as Error).message}`); }
    finally {
      this.busy = false;
      this.lastCycle = { at: new Date().toISOString(), ms: Date.now() - t0, calls: this.goal.stats.calls - calls0, errors };
      await this.goal.flush();
    }
  }

  private async hasLiveOrImminent(competitionId: string) {
    const now = Date.now();
    const { count } = await this.db.admin.from('matches').select('id', { count: 'exact', head: true }).eq('competition_id', competitionId)
      .gte('starts_at', new Date(now - 3 * 3600_000).toISOString()).lte('starts_at', new Date(now + 15 * MIN).toISOString()).in('status', ['live', 'scheduled']);
    return (count ?? 0) > 0;
  }

  // ---------- calendrier / résultats ----------
  async syncFixtures(c: TrackedComp, fromDays: number, toDays: number, live = false) {
    const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
    const r = await this.goal.get<{ data?: Obj[] }>(`/leagues/${c.goalId}/fixtures?from=${day(fromDays)}&to=${day(toDays)}&limit=100`,
      { priority: live ? 'high' : 'normal', ttlMs: live ? 60_000 : 10 * MIN });
    if (r.status !== 200) return;
    const list = (r.body?.data ?? []).map(normalizeGoalFixture).filter((m): m is NormalizedMatch => m !== null);
    const rep = await this.upsertMatches(c, list);
    if (!live && list.length) await this.purgeOtherProviderDuplicates(c, fromDays, toDays, rep.touched);
  }

  /**
   * Pour une compétition suivie, GOAL est la source de référence : les matchs d'un autre fournisseur (ESPN, importés avant
   * le suivi) situés dans la fenêtre synchronisée et qui n'ont PAS pu être rapprochés d'un match GOAL (autre calendrier)
   * sont retirés pour éviter deux calendriers contradictoires. Jamais touchés : matchs qui ont des flux vidéo rattachés.
   */
  private async purgeOtherProviderDuplicates(c: TrackedComp, fromDays: number, toDays: number, keep: Set<string>) {
    const lo = new Date(Date.now() + (fromDays - 0.5) * 86400_000).toISOString(), hi = new Date(Date.now() + (toDays + 0.5) * 86400_000).toISOString();
    const { data } = await this.db.admin.from('matches').select('id').eq('competition_id', c.id).is('external_ids->>goal', null).gte('starts_at', lo).lte('starts_at', hi);
    const ids = (data ?? []).map((m) => m.id as string).filter((id) => !keep.has(id));
    if (!ids.length) return;
    const { data: used } = await this.db.admin.from('stream_sources').select('match_id').in('match_id', ids);
    const locked = new Set((used ?? []).map((u) => u.match_id as string));
    const del = ids.filter((id) => !locked.has(id));
    if (del.length) { await this.db.admin.from('matches').delete().in('id', del); this.log.log(`${c.name}: ${del.length} match(s) d'un autre fournisseur retiré(s) (calendrier GOAL de référence)`); }
  }

  private async loadTeamIndex() {
    if (this.teamIndex && Date.now() - this.teamIndex.at < 10 * MIN) return this.teamIndex;
    const byGoal = new Map<string, string>(), byName = new Map<string, string[]>();
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await this.db.admin.from('teams').select('id,name,external_ids').range(from, from + 999);
      if (error) throw new Error(error.message);
      for (const t of data ?? []) {
        const g = (t.external_ids as Obj)?.goal; if (g) byGoal.set(g, t.id as string);
        const n = normName(t.name as string); if (n) (byName.get(n) ?? byName.set(n, []).get(n)!).push(t.id as string);
      }
      if ((data?.length ?? 0) < 1000) break;
    }
    return (this.teamIndex = { at: Date.now(), byGoal, byName });
  }

  private async resolveTeam(idx: NonNullable<GoalSyncService['teamIndex']>, sportId: string, t: { externalId: string; name: string; logoUrl?: string | null }) {
    const known = idx.byGoal.get(t.externalId); if (known) return known;
    const cands = idx.byName.get(normName(t.name)) ?? [];
    if (cands.length === 1) { // même nom (normalisé) : on rattache l'identifiant GOAL à l'équipe existante
      const { data: cur } = await this.db.admin.from('teams').select('external_ids,logo_url').eq('id', cands[0]).single();
      await this.db.admin.from('teams').update({ external_ids: { ...(cur?.external_ids as Obj), goal: t.externalId }, ...(cur?.logo_url ? {} : { logo_url: t.logoUrl ?? null }) }).eq('id', cands[0]);
      idx.byGoal.set(t.externalId, cands[0]); return cands[0];
    }
    const ins = await this.db.admin.from('teams').insert({ sport_id: sportId, name: t.name, logo_url: t.logoUrl ?? null, external_ids: { goal: t.externalId } }).select('id').single();
    if (ins.error) throw new Error(ins.error.message);
    idx.byGoal.set(t.externalId, ins.data.id as string);
    (idx.byName.get(normName(t.name)) ?? idx.byName.set(normName(t.name), []).get(normName(t.name))!).push(ins.data.id as string);
    return ins.data.id as string;
  }

  async upsertMatches(c: TrackedComp, list: NormalizedMatch[]) {
    if (!list.length) return { created: 0, updated: 0, merged: 0, touched: new Set<string>() };
    const { data: sport } = await this.db.admin.from('sports').select('id').eq('slug', 'football').single();
    const sportId = sport!.id as string;
    const idx = await this.loadTeamIndex();
    const resolved = new Map<string, string>();
    for (const m of list) for (const t of [m.home, m.away]) if (!resolved.has(t.externalId)) resolved.set(t.externalId, await this.resolveTeam(idx, sportId, t));

    const times = list.map((m) => Date.parse(m.startsAt));
    const lo = new Date(Math.min(...times) - 12 * 3600_000).toISOString(), hi = new Date(Math.max(...times) + 12 * 3600_000).toISOString();
    const { data: existing, error } = await this.db.admin.from('matches').select('id,home_team_id,away_team_id,starts_at,status,home_score,away_score,stats,external_ids').eq('competition_id', c.id).gte('starts_at', lo).lte('starts_at', hi);
    if (error) throw new Error(error.message);
    const byGoal = new Map<string, Obj>(), loose: Obj[] = [];
    for (const e of existing ?? []) { const g = (e.external_ids as Obj)?.goal; if (g) byGoal.set(g, e); else loose.push(e); }

    let created = 0, updated = 0, merged = 0;
    const touched = new Set<string>();
    const now = new Date().toISOString();
    for (const m of list) {
      const home = resolved.get(m.home.externalId)!, away = resolved.get(m.away.externalId)!;
      const row = { competition_id: c.id, home_team_id: home, away_team_id: away, starts_at: m.startsAt, status: m.status, home_score: m.homeScore, away_score: m.awayScore, stats: m.stats ?? {}, updated_at: now };
      let target = byGoal.get(m.externalId);
      if (!target) { // même affiche, même créneau (±12 h), venant d'un autre fournisseur : on fusionne au lieu de dupliquer
        const i = loose.findIndex((e) => e.home_team_id === home && e.away_team_id === away && Math.abs(Date.parse(e.starts_at) - Date.parse(m.startsAt)) <= 12 * 3600_000);
        if (i >= 0) { target = loose.splice(i, 1)[0]; merged++; }
      }
      if (target) {
        touched.add(target.id as string);
        const same = target.external_ids?.goal === m.externalId && target.status === m.status && target.home_score === m.homeScore && target.away_score === m.awayScore
          && Date.parse(target.starts_at) === Date.parse(m.startsAt) && JSON.stringify(target.stats?.clock ?? null) === JSON.stringify(m.stats?.clock ?? null) && target.stats?.goalApiId === m.stats?.goalApiId;
        if (same) continue; // rien n'a changé : pas d'écriture
        const r = await this.db.admin.from('matches').update({ ...row, external_ids: { ...(target.external_ids as Obj), goal: m.externalId } }).eq('id', target.id);
        if (r.error) throw new Error(r.error.message); updated++; touched.add(target.id as string);
      } else {
        const r = await this.db.admin.from('matches').insert({ ...row, external_ids: { goal: m.externalId } });
        if (r.error) throw new Error(r.error.message); created++;
      }
    }
    return { created, updated, merged, touched };
  }

  /** Fiches équipes (logo, stade, fondation) : 1 requête par ligue et par jour. Jamais écrasées par du vide. */
  async syncTeams(c: TrackedComp) {
    const r = await this.goal.get<{ data?: Obj[] }>(`/leagues/${c.goalId}/teams?limit=100`, { priority: 'low', ttlMs: 12 * 60 * MIN });
    if (r.status !== 200) return;
    for (const t of r.body?.data ?? []) {
      if (!t?.id) continue;
      const venue = t.venueName ? { name: t.venueName, city: t.venueCity ?? null, address: t.venueAddress ?? null, capacity: toInt(t.venueCapacity), surface: t.venueSurface ?? null } : null;
      const patch: Obj = {};
      if (venue) patch.venue = venue;
      const f = toInt(t.founded); if (f) patch.founded = f;
      if (t.badge) patch.logo_url = t.badge;
      if (!Object.keys(patch).length) continue;
      await this.db.admin.from('teams').update(patch).eq('external_ids->>goal', t.id);
    }
  }

  // ---------- classements / buteurs (écrits en base : la lecture utilisateur ne consomme aucune requête) ----------
  async syncStandings(c: TrackedComp) {
    const r = await this.goal.get<{ data?: Obj[] }>(`/standings/${c.goalId}`, { priority: 'normal', ttlMs: 30 * MIN });
    if (r.status === 404) return;
    if (r.status !== 200) return;
    const rows = r.body?.data ?? [];
    const season = String(rows[0]?.league?.season ?? c.lastSeason ?? '');
    const std = normalizeGoalStandings(rows, season);
    if (!std) return;
    const now = new Date().toISOString();
    const out: Obj[] = [];
    for (const scope of ['overall', 'home', 'away'] as const) for (const g of std.scopes[scope] ?? [])
      out.push({ competition_id: c.id, season: std.season, group_name: g.name, scope, rows: g.rows, source: 'goal', fetched_at: now });
    const del = await this.db.admin.from('competition_tables').delete().eq('competition_id', c.id).eq('source', 'goal');
    if (del.error) throw new Error(del.error.message);
    const ins = await this.db.admin.from('competition_tables').insert(out);
    if (ins.error) throw new Error(ins.error.message);
  }

  async syncScorers(c: TrackedComp) {
    const r = await this.goal.get<{ data?: Obj[] }>(`/leagues/${c.goalId}/top-scorers?limit=50`, { priority: 'low', ttlMs: 60 * MIN });
    if (r.status !== 200) return;
    const scorers = normalizeGoalScorers(r.body?.data ?? []);
    if (!scorers.length) return;
    const up = await this.db.admin.from('competition_scorers').upsert({ competition_id: c.id, season: c.lastSeason, rows: scorers, source: 'goal', fetched_at: new Date().toISOString() }, { onConflict: 'competition_id' });
    if (up.error) throw new Error(up.error.message);
  }
}
