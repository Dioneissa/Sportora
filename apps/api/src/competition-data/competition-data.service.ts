import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { EspnDetailProvider } from './espn-detail.provider.js';
import { GoalDetailProvider } from '../goal/goal-detail.provider.js';
import type { DetailProvider, MatchDetails, MatchRef, ScorersResult, StandingsResult } from './types.js';

export interface Envelope<T> {
  data: T | null;
  /** ok | unavailable (aucune source n'a de données) | error (source en échec, ancienne donnée éventuelle) */
  state: 'ok' | 'unavailable' | 'error';
  source: string | null;
  fetchedAt: string | null;
  stale?: boolean;
}

const LIVE_TTL = 30_000, SCHEDULED_TTL = 10 * 60_000, TABLE_TTL = 10 * 60_000;

@Injectable()
export class CompetitionDataService {
  private readonly log = new Logger('CompetitionData');
  private readonly providers: DetailProvider[];
  /** Appels simultanés identiques : un seul appel externe (économie de quota). */
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly mem = new Map<string, { at: number; value: unknown }>();

  constructor(private readonly db: SupabaseService, espn: EspnDetailProvider, goal: GoalDetailProvider) {
    this.providers = [goal, espn].sort((a, b) => a.priority - b.priority);
  }

  private single<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const cur = this.inflight.get(key) as Promise<T> | undefined;
    if (cur) return cur;
    const p = fn().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private active() { return this.providers.filter((p) => p.enabled()); }

  // ---------- match ----------
  async matchDetails(matchId: string): Promise<Envelope<MatchDetails> | null> {
    const { data: m, error } = await this.db.admin.from('matches')
      .select('id,status,starts_at,external_ids,home:teams!home_team_id(name),away:teams!away_team_id(name)').eq('id', matchId).maybeSingle();
    if (error || !m) return null;
    const ref: MatchRef = { id: m.id, externalIds: (m.external_ids ?? {}) as Record<string, string>,
      homeName: (m.home as { name?: string } | null)?.name ?? '', awayName: (m.away as { name?: string } | null)?.name ?? '' };

    const cached = await this.readMatchCache(matchId);
    const age = cached ? Date.now() - new Date(cached.fetchedAt!).getTime() : Infinity;
    const finished = m.status === 'finished';
    const ttl = m.status === 'live' ? LIVE_TTL : SCHEDULED_TTL;
    // Match terminé déjà récupéré après son coup de sifflet : donnée définitive.
    const final = finished && cached && new Date(cached.fetchedAt!).getTime() > new Date(m.starts_at).getTime() + 3 * 3600_000;
    if (cached && (final || age < ttl)) return cached;

    return this.single(`m:${matchId}`, async () => {
      let lastErr = false;
      for (const p of this.active()) {
        if (!p.matchDetails) continue;
        try {
          const d = await p.matchDetails(ref);
          if (d) {
            const fetchedAt = new Date().toISOString();
            await this.writeMatchCache(matchId, d, fetchedAt);
            return { data: d, state: 'ok' as const, source: d.source, fetchedAt };
          }
        } catch (e) { lastErr = true; this.log.warn(`${p.code} détails ${matchId}: ${(e as Error).message}`); }
      }
      if (cached) return { ...cached, state: lastErr ? 'error' as const : cached.state, stale: true };
      return { data: null, state: lastErr ? 'error' as const : 'unavailable' as const, source: null, fetchedAt: null };
    });
  }

  private async readMatchCache(id: string): Promise<Envelope<MatchDetails> | null> {
    const { data, error } = await this.db.admin.from('match_details').select('*').eq('match_id', id).maybeSingle();
    if (error || !data) return null; // table absente ou vide : on interroge la source
    return {
      state: 'ok', source: data.source, fetchedAt: data.fetched_at,
      data: { source: data.source, venue: data.venue, referee: data.referee, periods: data.periods, events: data.events, teamStats: data.team_stats,
        lineups: data.lineups, players: data.players, h2h: data.h2h, form: data.form, coverage: data.coverage },
    };
  }

  private async writeMatchCache(id: string, d: MatchDetails, at: string) {
    const { error } = await this.db.admin.from('match_details').upsert({
      match_id: id, source: d.source, fetched_at: at, venue: d.venue, referee: d.referee, periods: d.periods, events: d.events,
      team_stats: d.teamStats, lineups: d.lineups, players: d.players, h2h: d.h2h, form: d.form, coverage: d.coverage,
    });
    if (error) this.log.warn(`cache match_details non écrit: ${error.message}`);
  }

  // ---------- classement ----------
  async standings(competitionId: string): Promise<Envelope<StandingsResult> | null> {
    const { data: c, error } = await this.db.admin.from('competitions').select('id,name,external_ids').eq('id', competitionId).maybeSingle();
    if (error || !c) return null;
    const hit = this.mem.get(`s:${competitionId}`);
    if (hit && Date.now() - hit.at < TABLE_TTL) return hit.value as Envelope<StandingsResult>;

    return this.single(`s:${competitionId}`, async () => {
      let lastErr = false;
      for (const p of this.active()) {
        if (!p.standings) continue;
        try {
          const r = await p.standings({ id: c.id, name: c.name, externalIds: (c.external_ids ?? {}) as Record<string, string> });
          if (r) {
            const env: Envelope<StandingsResult> = { data: r, state: 'ok', source: r.source, fetchedAt: new Date().toISOString() };
            if (this.mem.size > 300) this.mem.clear();
            this.mem.set(`s:${competitionId}`, { at: Date.now(), value: env });
            return env;
          }
        } catch (e) { lastErr = true; this.log.warn(`${p.code} classement ${c.name}: ${(e as Error).message}`); }
      }
      const old = this.mem.get(`s:${competitionId}`)?.value as Envelope<StandingsResult> | undefined;
      if (old) return { ...old, state: 'error' as const, stale: true };
      return { data: null, state: lastErr ? 'error' as const : 'unavailable' as const, source: null, fetchedAt: null };
    });
  }

  // ---------- buteurs ----------
  async scorers(competitionId: string): Promise<Envelope<ScorersResult> | null> {
    const { data: c, error } = await this.db.admin.from('competitions').select('id,name,external_ids').eq('id', competitionId).maybeSingle();
    if (error || !c) return null;
    let lastErr = false;
    for (const p of this.active()) {
      if (!p.scorers) continue;
      try {
        const r = await p.scorers({ id: c.id, name: c.name, externalIds: (c.external_ids ?? {}) as Record<string, string> });
        if (r) return { data: r, state: 'ok', source: r.source, fetchedAt: new Date().toISOString() };
      } catch (e) { lastErr = true; this.log.warn(`${p.code} buteurs ${c.name}: ${(e as Error).message}`); }
    }
    return { data: null, state: lastErr ? 'error' : 'unavailable', source: null, fetchedAt: null };
  }
}
