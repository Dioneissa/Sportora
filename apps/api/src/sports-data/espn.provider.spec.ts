import { describe, expect, it } from 'vitest';
import { LEAGUES, mapEspnStatus, normalizeEspn } from './espn.provider.js';

const team = { path: 'soccer/eng.1', shape: 'team' as const };
const soccerEvent = {
  id: '700', date: '2026-12-05T15:00Z',
  competitions: [{
    id: '700', date: '2026-12-05T15:00Z', venue: { fullName: 'Anfield' },
    status: { displayClock: "67'", period: 2, type: { state: 'in', name: 'STATUS_SECOND_HALF', shortDetail: "67'" } },
    broadcasts: [{ names: ['Sky Sports', 'beIN'] }],
    competitors: [
      { homeAway: 'away', score: '1', team: { id: '9', displayName: 'Chelsea', logo: 'c.png' } },
      { homeAway: 'home', score: '2', team: { id: '8', displayName: 'Liverpool', logo: 'l.png' } },
    ],
  }],
};

describe('mapEspnStatus', () => {
  it('traduit les états ESPN', () => {
    expect(mapEspnStatus('in', 'STATUS_IN_PROGRESS')).toBe('live');
    expect(mapEspnStatus('post', 'STATUS_FINAL')).toBe('finished');
    expect(mapEspnStatus('pre', 'STATUS_SCHEDULED')).toBe('scheduled');
    expect(mapEspnStatus('pre', 'STATUS_POSTPONED')).toBe('postponed');
    expect(mapEspnStatus('post', 'STATUS_CANCELED')).toBe('cancelled');
    expect(mapEspnStatus(undefined, undefined)).toBe('scheduled');
  });
});

describe('normalizeEspn', () => {
  it('match d’équipes : domicile/extérieur, score, horloge, diffuseurs', () => {
    const [m] = normalizeEspn(soccerEvent, team, 'Premier League', 'soccer-eng.1', 'football');
    expect(m).toMatchObject({ provider: 'espn', externalId: 'soccer-eng.1:700', status: 'live', homeScore: 2, awayScore: 1 });
    expect(m.home.name).toBe('Liverpool');
    expect(m.home.externalId).toBe('soccer:8'); // préfixé par le sport (pas la ligue) : même club = même identifiant partout
    expect(m.stats).toMatchObject({ clock: "67'", broadcasts: ['Sky Sports', 'beIN'], venue: 'Anfield' });
  });

  it('match à venir : pas de score', () => {
    const ev = structuredClone(soccerEvent);
    ev.competitions[0].status = { type: { state: 'pre', name: 'STATUS_SCHEDULED', shortDetail: '12/5' } } as never;
    const [m] = normalizeEspn(ev, team, 'PL', 'k', 'football');
    expect(m.status).toBe('scheduled');
    expect([m.homeScore, m.awayScore]).toEqual([null, null]);
  });

  it('combats MMA : un match par combat, ordre des combattants', () => {
    const ev = {
      id: 'e1', name: 'UFC Fight Night', date: '2026-12-05T15:00Z',
      competitions: [{ id: 'b1', date: '2026-12-05T16:00Z', status: { type: { state: 'pre', name: 'STATUS_SCHEDULED' } },
        competitors: [{ order: 2, athlete: { id: 'a2', displayName: 'B' } }, { order: 1, athlete: { id: 'a1', displayName: 'A' } }] }],
    };
    const [m] = normalizeEspn(ev, { path: 'mma/ufc', shape: 'bouts' }, 'UFC', 'mma-ufc', 'mma');
    expect([m.home.name, m.away.name]).toEqual(['A', 'B']);
    expect(m.stats?.event).toBe('UFC Fight Night');
  });

  it('tennis : lit les rencontres dans les groupes, score = sets gagnés', () => {
    const ev = {
      id: 't1', name: 'ATP Finals', date: '2026-12-05T10:00Z',
      groupings: [{ competitions: [{ id: 'g1', date: '2026-12-05T11:00Z', status: { type: { state: 'post', name: 'STATUS_FINAL' } },
        competitors: [
          { order: 1, athlete: { id: 'p1', displayName: 'Player 1' }, linescores: [{ winner: true }, { winner: true }, { winner: false }] },
          { order: 2, athlete: { id: 'p2', displayName: 'Player 2' }, linescores: [{ winner: false }, { winner: false }, { winner: true }] },
        ] }] }],
    };
    const [m] = normalizeEspn(ev, { path: 'tennis/atp', shape: 'tennis' }, 'ATP', 'tennis-atp', 'tennis');
    expect([m.homeScore, m.awayScore, m.status]).toEqual([2, 1, 'finished']);
  });

  it('ignore les rencontres incomplètes', () => {
    const bad = { id: 'x', date: '2026-12-05T15:00Z', competitions: [{ id: 'x', competitors: [{ homeAway: 'home', team: { id: '1', displayName: 'Solo' } }] }] };
    expect(normalizeEspn(bad, team, 'PL', 'k', 'football')).toEqual([]);
  });
});

describe('LEAGUES', () => {
  it('chaque sport a au moins une ligue et des chemins uniques', () => {
    const paths = Object.values(LEAGUES).flat().map((l) => l.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const l of Object.values(LEAGUES)) expect(l.length).toBeGreaterThan(0);
  });
});
