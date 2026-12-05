/** Modèle commun des données détaillées. Tout champ est optionnel : une donnée absente n'est jamais inventée. */

export type Side = 'home' | 'away';

export interface TimelineEvent {
  /** goal | own_goal | penalty | yellow | red | sub | var | period | other */
  kind: string;
  minute: string | null;      // « 17' », « 45'+2' »
  side: Side | null;
  player: string | null;
  related: string | null;     // passeur, ou joueur sortant pour un remplacement
  text: string | null;
}

export interface StatRow { key: string; label: string; home: string | null; away: string | null }

export interface LineupPlayer {
  name: string; jersey: string | null; position: string | null; starter: boolean;
  subbedIn: boolean; subbedOut: boolean; formationPlace: number | null;
}
export interface Lineup { side: Side; teamName: string; formation: string | null; players: LineupPlayer[] }

export interface PlayerGroup { side: Side; teamName: string; group: string; labels: string[]; athletes: { name: string; jersey: string | null; position: string | null; values: string[] }[] }

export interface H2HMatch { date: string; competition: string | null; homeName: string; awayName: string; homeScore: number | null; awayScore: number | null }
export interface H2H { summary: string | null; matches: H2HMatch[] }

export interface FormEntry { side: Side; teamName: string; results: { result: string; opponent: string | null; score: string | null; date: string | null }[] }

export interface MatchDetails {
  source: string;
  venue: { name: string | null; city: string | null; country: string | null; attendance: number | null } | null;
  referee: string | null;
  periods: { home: string[]; away: string[] } | null;
  events: TimelineEvent[];
  teamStats: StatRow[];
  lineups: Lineup[];
  players: PlayerGroup[];
  h2h: H2H | null;
  form: FormEntry[] | null;
  /** Sections effectivement fournies par la source (le client affiche « non fourni » sinon). */
  coverage: Record<'summary' | 'stats' | 'lineups' | 'players' | 'h2h' | 'form' | 'venue' | 'referee' | 'periods', boolean>;
}

export interface TableRow {
  rank: number; teamName: string; teamLogo: string | null; teamExternalId: string | null; teamId?: string | null;
  played: number | null; won: number | null; drawn: number | null; lost: number | null;
  goalsFor: number | null; goalsAgainst: number | null; goalDiff: number | null; points: number | null;
  form: string[] | null;
  zone: { label: string; color: string | null } | null;
}
export interface TableGroup { name: string; rows: TableRow[] }
export interface StandingsResult {
  source: string; season: string; scopes: Record<'overall' | 'home' | 'away', TableGroup[] | null>;
}

export interface ScorerRow { rank: number; player: string; team: string; teamLogo: string | null; goals: number; assists: number | null; penalties: number | null; played: number | null }
export interface ScorersResult { source: string; scorers: ScorerRow[] }

/** Référence d'une compétition telle que stockée : external_ids par fournisseur. */
export interface CompetitionRef { id: string; name: string; externalIds: Record<string, string> }
export interface MatchRef { id: string; externalIds: Record<string, string>; homeName: string; awayName: string }

export interface DetailProvider {
  readonly code: string;
  /** true = accès contractuel (clé API, conditions acceptées) ; false = API publique non documentée. */
  readonly official: boolean;
  readonly priority: number;
  enabled(): boolean;
  standings?(c: CompetitionRef): Promise<StandingsResult | null>;
  scorers?(c: CompetitionRef): Promise<ScorersResult | null>;
  matchDetails?(m: MatchRef): Promise<MatchDetails | null>;
}
