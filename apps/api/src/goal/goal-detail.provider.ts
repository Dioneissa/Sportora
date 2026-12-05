import { Injectable } from '@nestjs/common';
import type { CompetitionRef, DetailProvider, MatchDetails, MatchRef, ScorersResult, StandingsResult, TableGroup, TableRow } from '../competition-data/types.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { GoalClient } from './goal.client.js';
import { normalizeGoalFixtureDetails, normalizeGoalH2H } from './goal.normalize.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Fournisseur officiel (clé API). Classements et buteurs sont LUS EN BASE (écrits par GoalSyncService) :
 * ouvrir un écran ne consomme donc aucune requête GOAL. Seul le détail d'un match déclenche un appel
 * (dédupliqué entre utilisateurs, mis en cache, priorité « high »).
 */
@Injectable()
export class GoalDetailProvider implements DetailProvider {
  readonly code = 'goal';
  readonly official = true;
  readonly priority = 5; // avant ESPN
  constructor(private readonly goal: GoalClient, private readonly db: SupabaseService) {}

  enabled() { return this.goal.enabled(); }

  async standings(c: CompetitionRef): Promise<StandingsResult | null> {
    if (!c.externalIds.goal) return null;
    const { data, error } = await this.db.admin.from('competition_tables').select('season,group_name,scope,rows,fetched_at').eq('competition_id', c.id).eq('source', 'goal');
    if (error || !data?.length) return null;
    const scopes: StandingsResult['scopes'] = { overall: null, home: null, away: null };
    for (const r of data) {
      const k = r.scope as 'overall' | 'home' | 'away';
      (scopes[k] ??= []).push({ name: r.group_name as string, rows: r.rows as TableRow[] } as TableGroup);
    }
    return scopes.overall ? { source: 'goal', season: (data[0].season as string) ?? '', scopes } : null;
  }

  async scorers(c: CompetitionRef): Promise<ScorersResult | null> {
    if (!c.externalIds.goal) return null;
    const { data } = await this.db.admin.from('competition_scorers').select('rows').eq('competition_id', c.id).maybeSingle();
    const rows = (data?.rows ?? []) as ScorersResult['scorers'];
    return rows.length ? { source: 'goal', scorers: rows } : null;
  }

  async matchDetails(m: MatchRef): Promise<MatchDetails | null> {
    const id = m.externalIds.goal;
    if (!id) return null;
    const r = await this.goal.get<{ data?: Obj }>(`/fixtures/${encodeURIComponent(id)}`, { priority: 'high', ttlMs: 20_000 });
    if (r.status !== 200 || !r.body?.data) return null;
    const d = normalizeGoalFixtureDetails(r.body.data);
    // Face-à-face : 1 requête, valable 24 h (l'historique ne change pas).
    const home = r.body.data.homeTeamId as string | undefined, away = r.body.data.awayTeamId as string | undefined;
    if (home && away) {
      try {
        const h = await this.goal.get<{ data?: Obj }>(`/h2h/${home}/${away}`, { priority: 'normal', ttlMs: 24 * 60 * 60_000 });
        if (h.status === 200) { d.h2h = normalizeGoalH2H(h.body?.data ?? null); d.coverage.h2h = d.h2h !== null; }
      } catch { /* h2h indisponible : section « Non disponible » */ }
    }
    return d;
  }
}
