import { Injectable } from '@nestjs/common';
import { unofficialDataAllowed } from '../config/flags.js';
import { normalizeEspnStandings, normalizeEspnSummary } from './espn-details.js';
import type { CompetitionRef, DetailProvider, MatchDetails, MatchRef, StandingsResult } from './types.js';

const BASE = 'https://site.api.espn.com/apis';
/** `soccer-eng.1` → `soccer/eng.1` (la clé de ligue ESPN remplace le premier « / » par « - »). */
const pathOf = (leagueKey: string) => leagueKey.replace('-', '/');

async function getJson(url: string): Promise<unknown | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`ESPN HTTP ${res.status}`);
  return res.json();
}

/** API publique ESPN : non officielle, donc désactivable (ALLOW_UNOFFICIAL_DATA=off). */
@Injectable()
export class EspnDetailProvider implements DetailProvider {
  readonly code = 'espn';
  readonly official = false;
  readonly priority = 10;
  enabled() { return unofficialDataAllowed(process.env); }

  async matchDetails(m: MatchRef): Promise<MatchDetails | null> {
    const ext = m.externalIds.espn;
    const i = ext?.lastIndexOf(':') ?? -1;
    if (!ext || i < 0) return null;
    const j = await getJson(`${BASE}/site/v2/sports/${pathOf(ext.slice(0, i))}/summary?event=${encodeURIComponent(ext.slice(i + 1))}`);
    return j ? normalizeEspnSummary(j as Record<string, unknown>) : null;
  }

  async standings(c: CompetitionRef): Promise<StandingsResult | null> {
    const key = c.externalIds.espn;
    if (!key) return null;
    const j = await getJson(`${BASE}/v2/sports/${pathOf(key)}/standings`);
    return j ? normalizeEspnStandings(j as Record<string, unknown>, key) : null;
  }
}
