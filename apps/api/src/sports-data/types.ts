export type MatchStatus = 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled';

/** Format interne unique : chaque fournisseur de données est converti vers celui-ci. */
export interface NormalizedMatch {
  provider: string;
  externalId: string;
  sportSlug: string;
  competition: { externalId: string; name: string; country?: string | null };
  home: { externalId: string; name: string; logoUrl?: string | null };
  away: { externalId: string; name: string; logoUrl?: string | null };
  startsAt: string; // ISO 8601 UTC
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  /** Infos temps réel et diffuseurs (horloge, détail, chaînes qui diffusent). */
  stats?: Record<string, unknown>;
}

export interface SportsDataProvider {
  readonly code: string;
  /** Plus petit = interrogé en premier. */
  readonly priority: number;
  fetchDay(date: string, sportSlug: string): Promise<NormalizedMatch[]>;
}
