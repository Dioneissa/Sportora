import { Injectable } from '@nestjs/common';
import { unofficialDataAllowed } from '../config/flags.js';
import { goalOwnedEspnKeys } from '../goal/owned.js';
import type { MatchStatus, NormalizedMatch, SportsDataProvider } from './types.js';

/**
 * Données publiques de scores ESPN (API non officielle, sans clé, sans garantie de service).
 * Elle ne fournit QUE des scores/horaires/diffuseurs : jamais de vidéo.
 * Les codes de ligues ci-dessous ont été vérifiés un par un contre l'API réelle.
 */
type Shape = 'team' | 'bouts' | 'tennis';
interface League { path: string; shape: Shape }

const L = (path: string, shape: Shape = 'team'): League => ({ path, shape });
const soccer = (codes: string[]) => codes.map((c) => L(`soccer/${c}`));

export const LEAGUES: Record<string, League[]> = {
  football: soccer(['eng.1', 'eng.2', 'eng.fa', 'eng.league_cup', 'esp.1', 'esp.2', 'esp.copa_del_rey', 'ger.1', 'ger.2', 'ita.1', 'ita.2',
    'fra.1', 'fra.2', 'por.1', 'ned.1', 'bel.1', 'tur.1', 'sco.1', 'gre.1', 'rus.1', 'swe.1', 'nor.1', 'den.1', 'sui.1', 'aut.1',
    'usa.1', 'mex.1', 'bra.1', 'arg.1', 'col.1', 'chi.1', 'uru.1', 'par.1', 'ecu.1', 'per.1', 'ven.1',
    'uefa.champions', 'uefa.europa', 'uefa.europa.conf', 'uefa.nations', 'uefa.euro', 'conmebol.libertadores', 'conmebol.sudamericana',
    'conmebol.america', 'concacaf.champions', 'concacaf.gold', 'concacaf.nations.league',
    'caf.champions', 'caf.confed', 'caf.nations', 'caf.nations_qual', 'fifa.world', 'fifa.worldq.caf', 'fifa.worldq.uefa', 'fifa.cwc',
    'fifa.friendly', 'fifa.wwc', 'ksa.1', 'jpn.1', 'aus.1', 'chn.1', 'rsa.1', 'ind.1', 'gha.1', 'nga.1', 'usa.nwsl', 'eng.w.1']),
  basketball: ['nba', 'wnba', 'mens-college-basketball', 'womens-college-basketball', 'nba-development', 'fiba', 'euroleague']
    .map((c) => L(`basketball/${c}`)),
  tennis: [L('tennis/atp', 'tennis'), L('tennis/wta', 'tennis')],
  mma: ['ufc', 'bellator', 'pfl'].map((c) => L(`mma/${c}`, 'bouts')),
  baseball: ['mlb', 'college-baseball', 'world-baseball-classic'].map((c) => L(`baseball/${c}`)),
  'american-football': ['nfl', 'college-football', 'cfl', 'ufl'].map((c) => L(`football/${c}`)),
  'ice-hockey': ['nhl', 'mens-college-hockey'].map((c) => L(`hockey/${c}`)),
  volleyball: ['mens-college-volleyball', 'womens-college-volleyball'].map((c) => L(`volleyball/${c}`)),
  rugby: ['267979', '180659', '164205', '242041', '270557', '244293', '289234', '270559', '289262'].map((c) => L(`rugby/${c}`)),
  cricket: ['8039', '8048', '8044', '8043', '8052', '8038', '8040', '8046'].map((c) => L(`cricket/${c}`)),
};

export function mapEspnStatus(state: string | undefined, name: string | undefined): MatchStatus {
  const n = (name ?? '').toUpperCase();
  if (n.includes('POSTPONED') || n.includes('DELAYED') && state === 'pre') return 'postponed';
  if (n.includes('CANCEL') || n.includes('ABANDON') || n.includes('FORFEIT')) return 'cancelled';
  if (state === 'in') return 'live';
  if (state === 'post') return 'finished';
  return 'scheduled';
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function broadcastNames(c: Obj): string[] {
  const out = new Set<string>();
  for (const b of c.broadcasts ?? []) for (const n of b.names ?? []) out.add(String(n));
  for (const g of c.geoBroadcasts ?? []) if (g.media?.shortName) out.add(String(g.media.shortName));
  return [...out].slice(0, 6);
}

function statsOf(c: Obj): Record<string, unknown> {
  const t = c.status?.type ?? {};
  const stats: Record<string, unknown> = {};
  if (t.state === 'in') {
    stats.clock = c.status?.displayClock ?? null;
    stats.period = c.status?.period ?? null;
  }
  if (t.shortDetail) stats.detail = String(t.shortDetail);
  const b = broadcastNames(c);
  if (b.length) stats.broadcasts = b;
  if (c.venue?.fullName) stats.venue = String(c.venue.fullName);
  return stats;
}

interface Side { id: string; name: string; logo: string | null; score: number | null }

/** `key` = chemin du sport ESPN (ex. soccer) : un club garde le même identifiant dans toutes ses compétitions. */
function mapTeam(c: Obj, key: string): Side | null {
  const t = c.team;
  if (!t?.id || !(t.displayName ?? t.name)) return null;
  return { id: `${key}:${t.id}`, name: String(t.displayName ?? t.name), logo: t.logo ?? null, score: num(c.score) };
}
function mapAthlete(c: Obj, key: string, tennis: boolean): Side | null {
  const a = c.athlete;
  const id = a?.guid ?? a?.id ?? c.id;
  const name = a?.displayName ?? a?.fullName ?? c.team?.displayName;
  if (!id || !name) return null;
  let score: number | null = num(c.score);
  if (tennis) score = Array.isArray(c.linescores) ? c.linescores.filter((l: Obj) => l.winner === true).length : null;
  return { id: `${key}:${id}`, name: String(name), logo: a?.flag?.href ?? a?.headshot?.href ?? c.team?.logo ?? null, score };
}

export function normalizeEspn(ev: Obj, league: League, compName: string, leagueKey: string, sportSlug: string): NormalizedMatch[] {
  const out: NormalizedMatch[] = [];
  const sportPath = league.path.split('/')[0];
  const comps: Obj[] = league.shape === 'tennis'
    ? (ev.groupings ?? []).flatMap((g: Obj) => g.competitions ?? [])
    : ev.competitions ?? [];
  for (const c of comps) {
    const cs: Obj[] = c.competitors ?? [];
    if (cs.length !== 2) continue;
    let sides: [Side | null, Side | null];
    if (league.shape === 'team') {
      const h = cs.find((x) => x.homeAway === 'home') ?? cs[0];
      const a = cs.find((x) => x.homeAway === 'away') ?? cs[1];
      sides = [mapTeam(h, sportPath), mapTeam(a, sportPath)];
    } else {
      const sorted = [...cs].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
      sides = [mapAthlete(sorted[0], `ath-${sportPath}`, league.shape === 'tennis'), mapAthlete(sorted[1], `ath-${sportPath}`, league.shape === 'tennis')];
    }
    const [home, away] = sides;
    const date = new Date(c.date ?? c.startDate ?? ev.date);
    const id = league.shape === 'team' ? (c.id ?? ev.id) : c.id;
    if (!home || !away || !id || Number.isNaN(date.getTime())) continue;
    const t = c.status?.type ?? ev.status?.type ?? {};
    const status = mapEspnStatus(t.state, t.name);
    const stats = statsOf({ ...c, status: c.status ?? ev.status, venue: c.venue ?? ev.venue });
    if (league.shape !== 'team' && ev.name) stats.event = String(ev.name);
    out.push({
      provider: 'espn', externalId: `${leagueKey}:${id}`, sportSlug,
      competition: { externalId: leagueKey, name: compName },
      home: { externalId: home.id, name: home.name, logoUrl: home.logo },
      away: { externalId: away.id, name: away.name, logoUrl: away.logo },
      startsAt: date.toISOString(), status,
      homeScore: status === 'scheduled' ? null : home.score, awayScore: status === 'scheduled' ? null : away.score,
      stats,
    });
  }
  return out;
}

@Injectable()
export class EspnProvider implements SportsDataProvider {
  readonly code = 'espn';
  readonly priority = 10; // données les plus riches (temps réel, diffuseurs) : interrogé avant TheSportsDB
  /** Ligues sans match ce jour-là : non réinterrogées pendant 20 min (garde le cycle live rapide). */
  private readonly emptyUntil = new Map<string, number>();
  private static readonly BASE = 'https://site.api.espn.com/apis/site/v2/sports';

  hasSport(slug: string) { return slug in LEAGUES; }

  async fetchDay(date: string, sportSlug: string): Promise<NormalizedMatch[]> {
    const leagues = LEAGUES[sportSlug];
    if (!leagues || !unofficialDataAllowed(process.env)) return []; // API non officielle : coupée en production sans accord explicite
    const ymd = date.replaceAll('-', '');
    const now = Date.now();
    const queue = leagues.filter((l) => (this.emptyUntil.get(`${ymd}|${l.path}`) ?? 0) < now);
    if (queue.length === 0) return [];
    const out: NormalizedMatch[] = [];
    let ok = 0;
    let lastErr = '';
    await Promise.all(Array.from({ length: 12 }, async () => {
      for (let lg = queue.shift(); lg; lg = queue.shift()) {
        try {
          const res = await fetch(`${EspnProvider.BASE}/${lg.path}/scoreboard?dates=${ymd}&limit=300`, { signal: AbortSignal.timeout(12_000) });
          if (!res.ok) { lastErr = `HTTP ${res.status} ${lg.path}`; continue; }
          const j = (await res.json()) as Obj;
          ok++;
          if (!(j.events ?? []).length) this.emptyUntil.set(`${ymd}|${lg.path}`, Date.now() + 20 * 60_000);
          const name = String(j.leagues?.[0]?.name ?? lg.path);
          const key = lg.path.replace('/', '-');
          if (goalOwnedEspnKeys.has(key)) continue; // championnat suivi via GOAL (source officielle) : pas de doublon
          for (const ev of j.events ?? []) out.push(...normalizeEspn(ev, lg, name, key, sportSlug));
        } catch (e) { lastErr = `${lg.path}: ${(e as Error).message}`; }
      }
    }));
    if (ok === 0) throw new Error(`espn indisponible (${lastErr})`);
    return out;
  }
}
