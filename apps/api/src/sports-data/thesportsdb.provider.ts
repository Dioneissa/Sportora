import { Injectable } from '@nestjs/common';
import type { MatchStatus, NormalizedMatch, SportsDataProvider } from './types.js';

const SPORT_NAMES: Record<string, string> = {
  football: 'Soccer', basketball: 'Basketball', tennis: 'Tennis', volleyball: 'Volleyball',
  rugby: 'Rugby', cricket: 'Cricket', baseball: 'Baseball', boxing: 'Boxing', mma: 'Fighting',
  handball: 'Handball', cycling: 'Cycling', swimming: 'Swimming', esports: 'ESports',
};

const FINISHED = new Set(['FT', 'AET', 'PEN', 'AOT', 'MATCH FINISHED', 'FINISHED']);
const LIVE = new Set(['1H', '2H', 'HT', 'ET', 'P', 'LIVE', 'BT', 'Q1', 'Q2', 'Q3', 'Q4', 'OT']);

export function mapStatus(raw: string | null | undefined, postponed?: string | null): MatchStatus {
  const s = (raw ?? '').toUpperCase().trim();
  if (postponed?.toLowerCase() === 'yes' || s === 'PST') return 'postponed';
  if (s === 'CANC' || s === 'ABD' || s === 'CANCELLED') return 'cancelled';
  if (FINISHED.has(s)) return 'finished';
  if (LIVE.has(s)) return 'live';
  return 'scheduled';
}

const toScore = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

/** Convertit un événement brut TheSportsDB. Retourne null si les données sont inutilisables. */
export function normalizeEvent(e: Record<string, unknown>, sportSlug: string): NormalizedMatch | null {
  const ts = typeof e.strTimestamp === 'string' ? e.strTimestamp : null;
  if (!e.idEvent || !ts || !e.idLeague || !e.strHomeTeam || !e.strAwayTeam || !e.idHomeTeam || !e.idAwayTeam) return null;
  const date = new Date(ts.endsWith('Z') ? ts : `${ts}Z`); // le fournisseur donne de l'UTC sans suffixe
  if (Number.isNaN(date.getTime())) return null;
  return {
    provider: 'thesportsdb',
    externalId: String(e.idEvent),
    sportSlug,
    competition: { externalId: String(e.idLeague), name: String(e.strLeague ?? 'Compétition'), country: null },
    home: { externalId: String(e.idHomeTeam), name: String(e.strHomeTeam), logoUrl: (e.strHomeTeamBadge as string) || null },
    away: { externalId: String(e.idAwayTeam), name: String(e.strAwayTeam), logoUrl: (e.strAwayTeamBadge as string) || null },
    startsAt: date.toISOString(),
    status: mapStatus(e.strStatus as string, e.strPostponed as string),
    homeScore: toScore(e.intHomeScore),
    awayScore: toScore(e.intAwayScore),
  };
}

@Injectable()
export class TheSportsDbProvider implements SportsDataProvider {
  readonly code = 'thesportsdb';
  readonly priority = 100;
  // Clé publique de démonstration : suffisante pour le développement, limitée en volume.
  private readonly key = process.env.THESPORTSDB_KEY ?? '123';

  async fetchDay(date: string, sportSlug: string): Promise<NormalizedMatch[]> {
    const sport = SPORT_NAMES[sportSlug];
    if (!sport) return [];
    const url = `https://www.thesportsdb.com/api/v1/json/${this.key}/eventsday.php?d=${encodeURIComponent(date)}&s=${encodeURIComponent(sport)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`thesportsdb HTTP ${res.status}`);
    const json = (await res.json()) as { events?: Record<string, unknown>[] | null };
    return (json.events ?? []).map((e) => normalizeEvent(e, sportSlug)).filter((m): m is NormalizedMatch => m !== null);
  }
}
