import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  mapGoalStatus, normalizeGoalFixture, normalizeGoalFixtureDetails, normalizeGoalH2H, normalizeGoalPlayers, normalizeGoalScorers,
  normalizeGoalStandings, normalizeGoalVideos, toInt,
} from './goal.normalize.js';
import { FLOORS, QuotaLedger } from './quota.js';
import { MAX_LIVE, parseMatchUpdate, pickLive, wsStatus, type LiveCandidate } from './live-selection.js';

/** Réponses RÉELLES de GOAL API (tronquées), enregistrées par test/goal-discover*.mjs. */
const fx = (n: string) => JSON.parse(readFileSync(new URL(`../../test/fixtures/goal/${n}.json`, import.meta.url), 'utf8')).data;

describe('statuts et nombres', () => {
  it('mappe les statuts réels', () => {
    expect(mapGoalStatus('SCHEDULED', 'NOT_STARTED')).toBe('scheduled');
    expect(mapGoalStatus('LIVE', 'FIRST_HALF')).toBe('live');
    expect(mapGoalStatus('FINISHED', 'FINISHED')).toBe('finished');
    expect(mapGoalStatus('POSTPONED', null)).toBe('postponed');
  });
  it("ne transforme jamais l'absence en zéro", () => {
    expect(toInt(null)).toBeNull(); expect(toInt('')).toBeNull(); expect(toInt('abc')).toBeNull(); expect(toInt('0')).toBe(0); expect(toInt('7')).toBe(7);
  });
});

describe('matchs', () => {
  it('normalise un match terminé avec score', () => {
    const m = normalizeGoalFixture(fx('pl-fixture').data)!;
    expect(m.provider).toBe('goal'); expect(m.status).toBe('finished');
    expect(m.homeScore).toBe(3); expect(m.awayScore).toBe(3);
    expect(m.externalId).toMatch(/^c/); expect(m.home.name).toBe('Aston Villa');
  });
  it('un match à venir n\'a pas de score', () => {
    const list = fx('pl-fixtures-range').data as Record<string, unknown>[];
    const s = list.find((x) => x.matchStatus === 'SCHEDULED')!;
    const m = normalizeGoalFixture(s)!;
    expect(m.status).toBe('scheduled'); expect(m.homeScore).toBeNull();
  });
  it('un match en direct porte minute et période', () => {
    const live = (fx('fixtures-live').data as Record<string, unknown>[]).find((x) => x.matchStatus === 'LIVE')!;
    const m = normalizeGoalFixture(live)!;
    expect(m.status).toBe('live'); expect(m.stats?.clock).toMatch(/^\d+'$/); expect(m.stats?.detail).toBe('1re mi-temps');
  });
  it('rejette un match sans identifiants', () => { expect(normalizeGoalFixture({ id: 'x' })).toBeNull(); });
});

describe('classement', () => {
  it('3 vues (général, domicile, extérieur) et rangs triés', () => {
    const r = normalizeGoalStandings(fx('sn-standings').data, '2026/2027')!;
    expect(r.scopes.overall).not.toBeNull(); expect(r.scopes.home).not.toBeNull(); expect(r.scopes.away).not.toBeNull();
    const rows = r.scopes.overall![0].rows;
    expect(rows[0].rank).toBe(1); expect(rows[0].points).toBe(15); expect(rows[0].goalDiff).toBe(6);
    expect(r.scopes.home![0].rows.find((x) => x.teamName.includes('Gor'))?.played).toBe(4);
  });
  it('vide → null (« Non disponible »)', () => { expect(normalizeGoalStandings([], '2026')).toBeNull(); });
});

describe('buteurs', () => {
  it('buts, passes, penaltys', () => {
    const rows = normalizeGoalScorers(fx('pl-topscorers').data);
    expect(rows[0].goals).toBeGreaterThan(0); expect(rows[0].player).toBeTruthy(); expect(rows.every((r, i) => i === 0 || r.rank >= rows[i - 1].rank)).toBe(true);
    expect(rows.find((r) => r.player === 'Alexander Isak')?.assists).toBe(0);
  });
});

describe('détail de match', () => {
  const d = normalizeGoalFixtureDetails(fx('pl-fixture').data);
  it('chronologie ordonnée : buts, cartons, remplacements', () => {
    const kinds = new Set(d.events.map((e) => e.kind));
    expect(kinds.has('goal')).toBe(true);
    const goal = d.events.find((e) => e.kind === 'goal' && e.player === 'J. Mateta');
    expect(goal?.side).toBe('away'); expect(goal?.related).toBe('A. Disasi'); expect(goal?.minute).toBe("13'");
    const mins = d.events.map((e) => parseInt(e.minute ?? '999'));
    expect(mins).toEqual([...mins].sort((a, b) => a - b));
  });
  it('remplacement : entrant / sortant dans le bon sens', () => {
    const s = d.events.find((e) => e.kind === 'sub' && e.related === 'M. Cash');
    expect(s?.player).toBe('I. Mbaye'); expect(s?.side).toBe('home');
  });
  it('compositions avec formation, couverture honnête', () => {
    expect(d.lineups.length).toBeGreaterThan(0);
    const home = d.lineups.find((l) => l.side === 'home')!;
    expect(home.formation).toBe('4-2-3-1');
    // la fixture est tronquée (quelques joueurs par liste) : on vérifie le marquage, pas l'effectif complet
    expect(home.players.some((p) => p.starter && p.formationPlace !== null)).toBe(true);
    expect(d.coverage.players).toBe(false); expect(d.coverage.h2h).toBe(false);
  });
  it('stats équipe (plein temps) sans valeurs inventées', () => {
    expect(d.teamStats.find((s) => s.key === 'Corners')).toMatchObject({ home: '12', away: '0' });
    expect(d.periods).toEqual({ home: ['0', '3'], away: ['3', '3'] });
  });
  it('un match sans rien ne produit aucune section', () => {
    const e = normalizeGoalFixtureDetails({ id: 'x' });
    expect(e.coverage.summary).toBe(false); expect(e.lineups).toEqual([]); expect(e.periods).toBeNull();
  });
});

describe('face-à-face, vidéos, joueurs', () => {
  it('h2h', () => {
    const h = normalizeGoalH2H(fx('pl-h2h').data);
    expect(h?.matches.length).toBeGreaterThan(0); expect(h?.matches[0].homeName).toBeTruthy();
  });
  it('vidéos : https uniquement, hôte extrait', () => {
    const v = normalizeGoalVideos(fx('videos-all').data);
    expect(v[0].host).toBe('youtube.com');
    expect(normalizeGoalVideos([{ id: 'a', url: 'http://x.test/v' }, { id: 'b', url: 'javascript:alert(1)' }])).toEqual([]);
  });
  it('joueurs : stats absentes = null', () => {
    const p = normalizeGoalPlayers(fx('sn-team-players').data)[0];
    expect(p.name).toBe("M. N'Geye"); expect(p.stats.assists).toBeNull(); expect(p.stats.goals).toBe(0); expect(p.photoUrl).toBeNull();
  });
});

describe('quota', () => {
  it('les priorités basses sont coupées en premier', () => {
    const q = new QuotaLedger(1000);
    q.remaining = FLOORS.low;                       // 500 restantes
    expect(q.reserve('low')).toBe(false);
    expect(q.reserve('normal')).toBe(true);
    q.remaining = FLOORS.normal; expect(q.reserve('normal')).toBe(false); expect(q.reserve('high')).toBe(true);
    q.remaining = FLOORS.high; expect(q.reserve('high')).toBe(false); expect(q.reserve('critical')).toBe(true);
    q.remaining = FLOORS.critical; expect(q.reserve('critical')).toBe(false);
  });
  it('ne dépasse jamais 1000 appels sur la journée', () => {
    const q = new QuotaLedger(1000); let ok = 0;
    for (let i = 0; i < 5000; i++) if (q.reserve('critical')) ok++;
    expect(ok).toBeLessThanOrEqual(1000 - FLOORS.critical);
  });
  it('se réaligne sur le serveur vers le bas seulement, et repart à zéro le jour suivant', () => {
    const q = new QuotaLedger(1000, new Date('2026-12-05T10:00:00Z'));
    q.reconcile(600, new Date('2026-12-05T10:01:00Z')); expect(q.remaining).toBe(600);
    q.reconcile(900, new Date('2026-12-05T10:02:00Z')); expect(q.remaining).toBe(600);
    expect(q.reserve('low', new Date('2026-12-06T00:00:01Z'))).toBe(true); expect(q.remaining).toBe(999);
  });
  it('429 : plus aucun appel jusqu\'à minuit UTC', () => {
    const now = new Date('2026-12-05T10:00:00Z'); const q = new QuotaLedger(1000, now);
    q.block(null, now);
    expect(q.reserve('critical', new Date('2026-12-05T23:59:00Z'))).toBe(false);
    expect(q.reserve('critical', new Date('2026-12-06T00:00:10Z'))).toBe(true);
  });
});

describe('live WebSocket', () => {
  const c = (i: number, o: Partial<LiveCandidate> = {}): LiveCandidate => ({ matchId: `m${i}`, apiId: `${i}`, live: false, startsAt: 1000 + i, compPriority: 0, boost: 0, followers: 0, ...o });
  it('ne dépasse jamais 25 matchs', () => {
    expect(MAX_LIVE).toBe(25);
    expect(pickLive(Array.from({ length: 80 }, (_, i) => c(i)), 100)).toHaveLength(25);
  });
  it('ordre : en cours > priorité admin > boost > plus suivis', () => {
    const r = pickLive([c(1, { followers: 50 }), c(2, { boost: 5 }), c(3, { compPriority: 9 }), c(4, { live: true }), c(5)], 5).map((x) => x.matchId);
    expect(r).toEqual(['m4', 'm3', 'm2', 'm1', 'm5']);
  });
  it('un match en cours passe devant un match très suivi pas commencé', () => {
    expect(pickLive([c(1, { followers: 9999 }), c(2, { live: true })], 1)[0].matchId).toBe('m2');
  });
  it('match_update : champs lus, absents ignorés', () => {
    expect(parseMatchUpdate({ type: 'match_update', data: { match_id: 77, match_status: '37', clock: { minute: '37' }, match_hometeam_score: '1', match_awayteam_score: '' } }))
      .toEqual({ apiId: '77', status: '37', minute: '37', period: undefined, home: 1, away: undefined });
    expect(parseMatchUpdate({ data: {} })).toBeNull();
  });
  it('statut WebSocket : jamais de retour à « à venir »', () => {
    expect(wsStatus('37')).toBe('live'); expect(wsStatus('Half Time')).toBe('live'); expect(wsStatus('Finished')).toBe('finished');
    expect(wsStatus('')).toBeNull(); expect(wsStatus('Not Started')).toBeNull(); expect(wsStatus('Postponed')).toBe('postponed');
  });
});
