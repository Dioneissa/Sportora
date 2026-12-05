import type { FormEntry, H2H, Lineup, MatchDetails, PlayerGroup, Side, StandingsResult, StatRow, TableGroup, TableRow, TimelineEvent } from './types.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Libellés français des statistiques ESPN connues ; les autres gardent le libellé fourni par la source. */
const STAT_LABELS: Record<string, string> = {
  possessionPct: 'Possession (%)', totalShots: 'Tirs totaux', shotsOnTarget: 'Tirs cadrés', blockedShots: 'Tirs bloqués',
  wonCorners: 'Corners', foulsCommitted: 'Fautes', offsides: 'Hors-jeu', yellowCards: 'Cartons jaunes', redCards: 'Cartons rouges',
  saves: 'Arrêts du gardien', totalPasses: 'Passes totales', accuratePasses: 'Passes réussies', totalCrosses: 'Centres',
  accurateCrosses: 'Centres réussis', totalLongBalls: 'Longs ballons', accurateLongBalls: 'Longs ballons réussis',
  effectiveTackles: 'Tacles réussis', totalTackles: 'Tacles', interceptions: 'Interceptions', effectiveClearance: 'Dégagements réussis',
  totalClearance: 'Dégagements', penaltyKickGoals: 'Penaltys marqués', penaltyKickShots: 'Penaltys tentés',
};
/** Statistiques déjà exprimées autrement ou redondantes : non affichées telles quelles. */
const STAT_SKIP = new Set(['passPct', 'crossPct', 'longballPct', 'tacklePct', 'shotPct']);
const ORDER = Object.keys(STAT_LABELS);

const fmtPct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : null);

export function normalizeTeamStats(boxscoreTeams: Obj[] | undefined): StatRow[] {
  if (!boxscoreTeams || boxscoreTeams.length < 2) return [];
  const bySide = (ha: Side) => boxscoreTeams.find((t) => t.homeAway === ha) ?? boxscoreTeams[ha === 'home' ? 0 : 1];
  const sides = { home: bySide('home'), away: bySide('away') };
  const toMap = (t: Obj) => new Map<string, { label: string; value: string }>((t?.statistics ?? [])
    .filter((s: Obj) => s?.name && s.displayValue !== undefined && s.displayValue !== null)
    .map((s: Obj) => [String(s.name), { label: String(s.label ?? s.displayName ?? s.name), value: String(s.displayValue) }]));
  const h = toMap(sides.home), a = toMap(sides.away);
  const keys = [...new Set([...h.keys(), ...a.keys()])].filter((k) => !STAT_SKIP.has(k));
  keys.sort((x, y) => (ORDER.indexOf(x) === -1 ? 999 : ORDER.indexOf(x)) - (ORDER.indexOf(y) === -1 ? 999 : ORDER.indexOf(y)));
  const rows: StatRow[] = keys.map((k) => ({
    key: k, label: STAT_LABELS[k] ?? h.get(k)?.label ?? a.get(k)?.label ?? k,
    home: h.get(k)?.value ?? null, away: a.get(k)?.value ?? null,
  }));
  // Précisions calculées à partir des chiffres fournis (jamais estimées).
  const derive = (key: string, label: string, ok: string, total: string) => {
    const g = (m: Map<string, { value: string }>) => { const x = num(m.get(ok)?.value), t = num(m.get(total)?.value); return x !== null && t !== null ? fmtPct(x, t) : null; };
    const home = g(h), away = g(a);
    if (home || away) rows.push({ key, label, home, away });
  };
  derive('passAccuracy', 'Précision des passes', 'accuratePasses', 'totalPasses');
  derive('crossAccuracy', 'Précision des centres', 'accurateCrosses', 'totalCrosses');
  return rows;
}

const MINUTE_RE = /^\d+'?(\+\d+'?)?$/;

export function normalizeEvents(keyEvents: Obj[] | undefined, homeTeamId: string | null, awayTeamId: string | null): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  for (const e of keyEvents ?? []) {
    const type = String(e.type?.text ?? '').toLowerCase();
    let kind: string | null = null;
    if (e.scoringPlay || type.startsWith('goal') || type.includes('penalty - scored')) {
      kind = type.includes('own') ? 'own_goal' : type.includes('penalty') ? 'penalty' : 'goal';
    } else if (type.includes('yellow')) kind = 'yellow';
    else if (type.includes('red card')) kind = 'red';
    else if (type.includes('substitution')) kind = 'sub';
    else if (type.includes('var')) kind = 'var';
    else if (['kickoff', 'halftime', 'start 2nd half', 'end regular time', 'full time', 'end 2nd half', 'start extra time', 'end extra time'].some((p) => type.includes(p))) kind = 'period';
    if (!kind) continue;
    const tid = str(e.team?.id);
    const side: Side | null = tid && tid === homeTeamId ? 'home' : tid && tid === awayTeamId ? 'away' : null;
    const parts: string[] = (e.participants ?? []).map((p: Obj) => str(p.athlete?.displayName)).filter(Boolean) as string[];
    const clock = str(e.clock?.displayValue);
    out.push({
      kind, minute: clock && MINUTE_RE.test(clock) ? clock : clock, side,
      player: kind === 'period' ? null : parts[0] ?? null,
      // but : le 2e participant est le passeur ; remplacement : le 2e est le joueur remplacé
      related: kind === 'goal' || kind === 'penalty' || kind === 'sub' ? parts[1] ?? null : null,
      text: kind === 'period' ? String(e.type?.text) : str(e.text),
    });
  }
  return out;
}

export function normalizeLineups(rosters: Obj[] | undefined): Lineup[] {
  return (rosters ?? []).filter((r) => r.roster?.length).map((r) => ({
    side: (r.homeAway === 'away' ? 'away' : 'home') as Side,
    teamName: String(r.team?.displayName ?? ''),
    formation: str(r.formation),
    players: (r.roster as Obj[]).map((p) => ({
      name: String(p.athlete?.displayName ?? p.athlete?.fullName ?? ''),
      jersey: str(p.jersey), position: str(p.position?.abbreviation ?? p.position?.displayName),
      starter: !!p.starter, subbedIn: !!p.subbedIn, subbedOut: !!p.subbedOut,
      formationPlace: num(p.formationPlace),
    })).filter((p) => p.name),
  }));
}

/** Statistiques individuelles par groupe (basket, hockey, etc.) quand la source les fournit. */
export function normalizePlayers(boxPlayers: Obj[] | undefined, homeTeamId: string | null): PlayerGroup[] {
  const out: PlayerGroup[] = [];
  for (const t of boxPlayers ?? []) {
    const side: Side = str(t.team?.id) === homeTeamId ? 'home' : 'away';
    for (const g of t.statistics ?? []) {
      const labels: string[] = (g.labels ?? g.names ?? []).map(String);
      const athletes = (g.athletes ?? []).map((a: Obj) => ({
        name: String(a.athlete?.displayName ?? ''), jersey: str(a.athlete?.jersey), position: str(a.athlete?.position?.abbreviation),
        values: (a.stats ?? []).map(String),
      })).filter((a: { name: string }) => a.name);
      if (labels.length && athletes.length) out.push({ side, teamName: String(t.team?.displayName ?? ''), group: String(g.type ?? g.name ?? ''), labels, athletes });
    }
  }
  return out;
}

export function normalizeH2H(seasonseries: Obj[] | undefined): H2H | null {
  const s = (seasonseries ?? []).find((x) => x.type === 'head-to-head') ?? seasonseries?.[0];
  if (!s?.events?.length) return null;
  return {
    summary: str(s.summary),
    matches: (s.events as Obj[]).map((e) => {
      const h = (e.competitors ?? []).find((c: Obj) => c.homeAway === 'home'), a = (e.competitors ?? []).find((c: Obj) => c.homeAway === 'away');
      return {
        date: String(e.date ?? ''), competition: str(e.competitionName), homeName: String(h?.team?.displayName ?? ''), awayName: String(a?.team?.displayName ?? ''),
        homeScore: num(h?.score), awayScore: num(a?.score),
      };
    }).filter((m) => m.date && m.homeName && m.awayName),
  };
}

export function normalizeForm(lastFive: Obj[] | undefined, homeTeamId: string | null, homeName: string, awayName: string): FormEntry[] | null {
  const out = (lastFive ?? []).map((t): FormEntry => {
    const id = str(t.team?.id);
    const side: Side = id && id === homeTeamId ? 'home' : 'away';
    return {
      side, teamName: String(t.team?.displayName ?? (side === 'home' ? homeName : awayName)),
      results: (t.events ?? []).map((e: Obj) => ({
        result: String(e.gameResult ?? ''), opponent: str(e.opponent?.displayName), score: str(e.score), date: str(e.gameDate),
      })).filter((r: { result: string }) => r.result),
    };
  }).filter((f) => f.results.length);
  return out.length ? out : null;
}

export function normalizeEspnSummary(sm: Obj): MatchDetails {
  const comp = sm.header?.competitions?.[0] ?? {};
  const competitors: Obj[] = comp.competitors ?? [];
  const home = competitors.find((c) => c.homeAway === 'home'), away = competitors.find((c) => c.homeAway === 'away');
  const homeId = str(home?.team?.id ?? home?.id), awayId = str(away?.team?.id ?? away?.id);
  const ls = (c?: Obj) => ((c?.linescores ?? []) as Obj[]).map((l) => str(l.displayValue)).filter((x): x is string => x !== null);
  const periodsHome = ls(home), periodsAway = ls(away);
  const v = sm.gameInfo?.venue;
  const venue = v ? { name: str(v.fullName), city: str(v.address?.city), country: str(v.address?.country), attendance: num(sm.gameInfo?.attendance) } : null;
  const referee = str((sm.gameInfo?.officials ?? [])[0]?.displayName ?? (sm.gameInfo?.officials ?? [])[0]?.fullName);
  const events = normalizeEvents(sm.keyEvents, homeId, awayId);
  const teamStats = normalizeTeamStats(sm.boxscore?.teams);
  const lineups = normalizeLineups(sm.rosters);
  const players = normalizePlayers(sm.boxscore?.players, homeId);
  const h2h = normalizeH2H(sm.seasonseries);
  const form = normalizeForm(sm.lastFiveGames, homeId, String(home?.team?.displayName ?? ''), String(away?.team?.displayName ?? ''));
  const periods = periodsHome.length || periodsAway.length ? { home: periodsHome, away: periodsAway } : null;
  return {
    source: 'espn', venue, referee, periods, events, teamStats, lineups, players, h2h, form,
    coverage: {
      summary: events.length > 0, stats: teamStats.length > 0, lineups: lineups.length > 0, players: players.length > 0,
      h2h: !!h2h?.matches.length, form: !!form, venue: !!venue?.name, referee: !!referee, periods: !!periods,
    },
  };
}

// ---------- classements ----------
const statVal = (stats: Obj[], ...names: string[]): number | null => {
  for (const n of names) {
    const s = stats.find((x) => x.name === n);
    if (s) { const x = num(s.value ?? s.displayValue); if (x !== null) return x; }
  }
  return null;
};

export function normalizeEspnStandings(st: Obj, leagueKey: string): StandingsResult | null {
  const children: Obj[] = st.children?.length ? st.children : [{ name: st.name, standings: st.standings }];
  const groups: TableGroup[] = [];
  for (const ch of children) {
    const entries: Obj[] = ch.standings?.entries ?? [];
    if (!entries.length) continue;
    const rows: TableRow[] = entries.map((e, i): TableRow => {
      const stats: Obj[] = e.stats ?? [];
      return {
        rank: statVal(stats, 'rank') ?? e.note?.rank ?? i + 1,
        teamName: String(e.team?.displayName ?? e.team?.name ?? ''),
        teamLogo: str(e.team?.logos?.[0]?.href ?? e.team?.logo),
        teamExternalId: e.team?.id ? `${leagueKey.split('-')[0]}:${e.team.id}` : null,
        played: statVal(stats, 'gamesPlayed'), won: statVal(stats, 'wins'), drawn: statVal(stats, 'ties', 'draws'), lost: statVal(stats, 'losses'),
        goalsFor: statVal(stats, 'pointsFor'), goalsAgainst: statVal(stats, 'pointsAgainst'), goalDiff: statVal(stats, 'pointDifferential'),
        points: statVal(stats, 'points'), form: null,
        zone: e.note?.description ? { label: String(e.note.description), color: str(e.note.color) } : null,
      };
    }).filter((r) => r.teamName).sort((a, b) => a.rank - b.rank);
    // Plusieurs groupes : le nom du groupe vient de la source ; compétition à table unique : nom vide.
    groups.push({ name: children.length > 1 ? String(ch.name ?? '') : '', rows });
  }
  if (!groups.length) return null;
  const rawSeason = String(st.children?.[0]?.standings?.seasonDisplayName ?? st.season?.displayName ?? '');
  const season = /\d{4}(-\d{2,4})?/.exec(rawSeason)?.[0] ?? '';
  // ESPN ne fournit que le classement général : domicile/extérieur indisponibles avec cette source.
  return { source: 'espn', season, scopes: { overall: groups, home: null, away: null } };
}
