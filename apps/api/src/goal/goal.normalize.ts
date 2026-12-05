import type {
  H2H, Lineup, LineupPlayer, MatchDetails, ScorerRow, StandingsResult, StatRow, TableGroup, TableRow, TimelineEvent,
} from '../competition-data/types.js';
import type { MatchStatus, NormalizedMatch } from '../sports-data/types.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** GOAL renvoie presque tous les nombres en texte : '' / null / valeur non numérique → null (jamais 0 inventé). */
export const toInt = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

export function mapGoalStatus(status: unknown, period?: unknown): MatchStatus {
  const s = String(status ?? '').toUpperCase();
  const p = String(period ?? '').toUpperCase();
  if (s.includes('POSTPONED') || s.includes('SUSPENDED') || s.includes('DELAYED')) return 'postponed';
  if (s.includes('CANCEL') || s.includes('ABANDON') || s.includes('AWARDED') || s.includes('WALKOVER')) return 'cancelled';
  if (s === 'LIVE' || s === 'IN_PLAY' || ['FIRST_HALF', 'SECOND_HALF', 'HALF_TIME', 'EXTRA_TIME', 'PENALTIES'].includes(p)) return s === 'FINISHED' ? 'finished' : 'live';
  if (s === 'FINISHED' || s === 'FT' || s === 'AET' || s === 'PEN') return 'finished';
  return 'scheduled';
}

const PERIOD_LABEL: Record<string, string> = {
  FIRST_HALF: '1re mi-temps', SECOND_HALF: '2e mi-temps', HALF_TIME: 'Mi-temps', EXTRA_TIME: 'Prolongations', PENALTIES: 'Tirs au but',
};

/** Un match GOAL → format interne. Identifiants = cuid GOAL (stables), jamais le nom. */
export function normalizeGoalFixture(f: Obj): NormalizedMatch | null {
  const id = str(f.id), home = str(f.homeTeamId), away = str(f.awayTeamId), lg = str(f.leagueId);
  const startsAt = f.kickoffUtc ? new Date(f.kickoffUtc) : null;
  if (!id || !home || !away || !lg || !startsAt || Number.isNaN(startsAt.getTime())) return null;
  const status = mapGoalStatus(f.matchStatus, f.matchPeriod);
  const stats: Record<string, unknown> = { source: 'goal' };
  if (str(f.apiId)) stats.goalApiId = str(f.apiId); // identifiant utilisé par le WebSocket
  if (status === 'live') {
    const minute = str(f.matchMinute) ?? (f.matchElapsed != null ? String(f.matchElapsed) : null);
    if (minute) stats.clock = /^\d/.test(minute) ? `${minute}'` : minute;
    const per = PERIOD_LABEL[String(f.matchPeriod ?? '').toUpperCase()];
    if (per) stats.detail = per;
  }
  if (str(f.matchStadium)) stats.venue = str(f.matchStadium);
  if (str(f.matchReferee)) stats.referee = str(f.matchReferee);
  if (str(f.matchRound)) stats.round = str(f.matchRound);
  return {
    provider: 'goal', externalId: id, sportSlug: 'football',
    competition: { externalId: lg, name: str(f.leagueName) ?? 'Compétition', country: str(f.countryName) },
    home: { externalId: home, name: str(f.homeTeamName) ?? 'Équipe', logoUrl: str(f.teamHomeBadge) ?? str(f.homeTeam?.badge) },
    away: { externalId: away, name: str(f.awayTeamName) ?? 'Équipe', logoUrl: str(f.teamAwayBadge) ?? str(f.awayTeam?.badge) },
    startsAt: startsAt.toISOString(), status,
    homeScore: status === 'scheduled' ? null : toInt(f.homeTeamScore), awayScore: status === 'scheduled' ? null : toInt(f.awayTeamScore),
    stats,
  };
}

// ---------- classement ----------
type Scope = 'overall' | 'home' | 'away';
const SCOPE_KEY: Record<Scope, string> = { overall: 'overall', home: 'home', away: 'away' };

export function normalizeGoalStandings(rows: Obj[], season: string): StandingsResult | null {
  if (!rows.length) return null;
  const scopes: StandingsResult['scopes'] = { overall: null, home: null, away: null };
  for (const scope of ['overall', 'home', 'away'] as Scope[]) {
    const k = SCOPE_KEY[scope];
    const groups = new Map<string, TableRow[]>();
    for (const r of rows) {
      const rank = toInt(r[`${k}LeaguePosition`]);
      if (rank === null) continue;
      const gf = toInt(r[`${k}LeagueGF`]), ga = toInt(r[`${k}LeagueGA`]);
      const promo = str(r[`${k}Promotion`]);
      const row: TableRow = {
        rank, teamName: str(r.team?.name) ?? str(r.teamName) ?? '—', teamLogo: str(r.team?.badge), teamExternalId: str(r.teamId),
        played: toInt(r[`${k}LeaguePlayed`]), won: toInt(r[`${k}LeagueW`]), drawn: toInt(r[`${k}LeagueD`]), lost: toInt(r[`${k}LeagueL`]),
        goalsFor: gf, goalsAgainst: ga, goalDiff: gf !== null && ga !== null ? gf - ga : null,
        points: toInt(r[`${k}LeaguePTS`]), form: null,
        zone: promo ? { label: promo.replace(/^Promotion - /, '').replace(/^Relegation - /, 'Relégation – '), color: /relegation/i.test(promo) ? '#ef4444' : /champions league|promotion/i.test(promo) ? '#22c55e' : '#3b82f6' } : null,
      };
      const g = str(r.stageName) ?? 'Classement';
      (groups.get(g) ?? groups.set(g, []).get(g)!).push(row);
    }
    if (groups.size) {
      scopes[scope] = [...groups].map(([name, list]): TableGroup => ({ name: name === 'Current' ? 'Classement' : name, rows: list.sort((a, b) => a.rank - b.rank) }));
    }
  }
  return scopes.overall ? { source: 'goal', season, scopes } : null;
}

// ---------- buteurs ----------
export function normalizeGoalScorers(rows: Obj[]): ScorerRow[] {
  const out: ScorerRow[] = [];
  for (const r of rows) {
    const goals = toInt(r.goals), name = str(r.playerName);
    if (goals === null || !name) continue;
    out.push({ rank: toInt(r.playerPlace) ?? out.length + 1, player: name, team: str(r.teamName) ?? '—', teamLogo: null,
      goals, assists: toInt(r.assists), penalties: toInt(r.penaltyGoals), played: null });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// ---------- détail d'un match ----------
const minuteLabel = (t: unknown) => { const s = str(String(t ?? '')); return s ? `${s.replace(/\s+/g, '')}'` : null; };
const minuteNum = (t: unknown) => { const m = /^(\d+)(?:\+(\d+))?/.exec(String(t ?? '')); return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : 999; };

export function normalizeGoalFixtureDetails(f: Obj): MatchDetails {
  const events: (TimelineEvent & { _t: number })[] = [];
  const push = (e: TimelineEvent, t: unknown) => events.push({ ...e, _t: minuteNum(t) });

  for (const e of f.events ?? []) {
    const side = str(e.homeScorer) ? 'home' : str(e.awayScorer) ? 'away' : null;
    const player = str(e.homeScorer) ?? str(e.awayScorer);
    const info = String(e.info ?? '').toLowerCase();
    const kind = info.includes('own') ? 'own_goal' : info.includes('pen') ? 'penalty' : String(e.type).toUpperCase() === 'GOAL' ? 'goal' : 'other';
    push({ kind, minute: minuteLabel(e.time), side, player, related: str(e.homeAssist) ?? str(e.awayAssist), text: str(e.score) }, e.time);
  }
  for (const c of f.cards ?? []) {
    const side = str(c.homeFault) ? 'home' : str(c.awayFault) ? 'away' : null;
    const t = String(c.card ?? '').toLowerCase();
    push({ kind: t.includes('red') ? 'red' : 'yellow', minute: minuteLabel(c.time), side, player: str(c.homeFault) ?? str(c.awayFault), related: null, text: str(c.info) }, c.time);
  }
  for (const s of f.substitutions ?? []) {
    const [out, inn] = String(s.substitution ?? '').split('|').map((x) => x.trim());
    push({ kind: 'sub', minute: minuteLabel(s.time), side: s.team === 'home' || s.team === 'away' ? s.team : null, player: inn || null, related: out || null, text: null }, s.time);
  }
  events.sort((a, b) => a._t - b._t);

  const teamStats: StatRow[] = (f.statistics ?? []).filter((r: Obj) => !r.half || r.half === 'full')
    .map((r: Obj) => ({ key: String(r.type), label: String(r.type), home: str(r.home), away: str(r.away) }))
    .filter((r: StatRow) => r.home !== null || r.away !== null);

  const lineups: Lineup[] = [];
  for (const side of ['home', 'away'] as const) {
    const list: Obj[] = (f.lineups ?? []).filter((p: Obj) => p.team === side);
    if (!list.length) continue;
    const subsIn = new Set<string>(), subsOut = new Set<string>();
    for (const s of f.substitutions ?? []) if (s.team === side) {
      const [out, inn] = String(s.substitution ?? '').split('|').map((x) => x.trim());
      if (out) subsOut.add(out); if (inn) subsIn.add(inn);
    }
    const players: LineupPlayer[] = list.map((p) => {
      const name = str(p.lineupPlayer) ?? '—';
      return { name, jersey: str(p.lineupNumber), position: str(p.playerPosition), starter: p.type === 'starting_lineups',
        subbedIn: subsIn.has(name), subbedOut: subsOut.has(name), formationPlace: p.type === 'starting_lineups' ? toInt(p.lineupPosition) : null };
    });
    lineups.push({ side, teamName: str(side === 'home' ? f.homeTeamName : f.awayTeamName) ?? '—',
      formation: str(side === 'home' ? f.homeTeamSystem : f.awayTeamSystem), players });
  }

  const ht = [toInt(f.homeTeamHalftimeScore), toInt(f.awayTeamHalftimeScore)];
  const ft = [toInt(f.homeTeamFtScore), toInt(f.awayTeamFtScore)];
  const periods = ht[0] !== null && ht[1] !== null
    ? { home: [String(ht[0]), ...(ft[0] !== null ? [String(ft[0])] : [])], away: [String(ht[1]), ...(ft[1] !== null ? [String(ft[1])] : [])] } : null;

  const venueName = str(f.matchStadium), referee = str(f.matchReferee);
  return {
    source: 'goal',
    venue: venueName ? { name: venueName, city: null, country: null, attendance: null } : null,
    referee, periods,
    events: events.map(({ _t, ...e }) => e), teamStats, lineups, players: [], h2h: null, form: null,
    coverage: { summary: events.length > 0, stats: teamStats.length > 0, lineups: lineups.length > 0, players: false, h2h: false, form: false,
      venue: venueName !== null, referee: referee !== null, periods: periods !== null },
  };
}

// ---------- face-à-face ----------
export function normalizeGoalH2H(d: Obj | null): H2H | null {
  const list: Obj[] = d?.directMatches ?? [];
  if (!list.length) return null;
  return {
    summary: null,
    matches: list.map((m) => ({
      date: String(m.match_date ?? ''), competition: str(m.league_name),
      homeName: str(m.match_hometeam_name) ?? '—', awayName: str(m.match_awayteam_name) ?? '—',
      homeScore: toInt(m.match_hometeam_score), awayScore: toInt(m.match_awayteam_score),
    })).filter((m) => m.date),
  };
}

// ---------- vidéos ----------
export interface GoalVideo { externalId: string; title: string; url: string; host: string | null; publishedAt: string | null }
export function normalizeGoalVideos(rows: Obj[]): GoalVideo[] {
  const out: GoalVideo[] = [];
  for (const v of rows) {
    const url = str(v.url), id = str(v.apiId) ?? str(v.id);
    if (!url || !id || !/^https:\/\//.test(url)) continue;
    let host: string | null = null;
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { continue; }
    out.push({ externalId: id, title: str(v.titleFull) ?? str(v.title) ?? 'Résumé', url, host, publishedAt: str(v.createdAt) });
  }
  return out;
}

// ---------- équipes / joueurs ----------
export interface GoalPlayerRow {
  externalId: string; name: string; number: string | null; position: string | null; age: number | null; birthDate: string | null;
  nationality: string | null; photoUrl: string | null; stats: Record<string, number | null>;
}
export function normalizeGoalPlayers(rows: Obj[]): GoalPlayerRow[] {
  return rows.flatMap((p) => {
    const id = str(p.id), name = str(p.name);
    if (!id || !name) return [];
    const stats: Record<string, number | null> = {
      played: toInt(p.matchPlayed), goals: toInt(p.goals), assists: toInt(p.assists), yellowCards: toInt(p.yellowCards), redCards: toInt(p.redCards), minutes: toInt(p.minutes),
    };
    return [{ externalId: id, name, number: str(p.number), position: str(p.type), age: toInt(p.age), birthDate: str(p.birthdate),
      nationality: str(p.country), photoUrl: str(p.image), stats }];
  });
}
