import { describe, expect, it } from 'vitest';
import { mapStatus, normalizeEvent } from './thesportsdb.provider.js';

const raw = {
  idEvent: '2399215', strTimestamp: '2026-12-05T15:00:00', idLeague: '4358', strLeague: 'Norwegian Eliteserien',
  strHomeTeam: 'Aalesund', strAwayTeam: 'Bodø/Glimt', idHomeTeam: '1', idAwayTeam: '2',
  intHomeScore: null, intAwayScore: null, strStatus: 'NS', strPostponed: 'no',
};

describe('mapStatus', () => {
  it('convertit les statuts du fournisseur', () => {
    expect(mapStatus('NS')).toBe('scheduled');
    expect(mapStatus('FT')).toBe('finished');
    expect(mapStatus('2H')).toBe('live');
    expect(mapStatus('PST')).toBe('postponed');
    expect(mapStatus('NS', 'yes')).toBe('postponed');
    expect(mapStatus('CANC')).toBe('cancelled');
    expect(mapStatus(null)).toBe('scheduled');
  });
});

describe('normalizeEvent', () => {
  it('normalise un match et traite l’horodatage comme UTC', () => {
    const m = normalizeEvent(raw, 'football')!;
    expect(m.startsAt).toBe('2026-12-05T15:00:00.000Z');
    expect(m.homeScore).toBeNull();
    expect(m.competition.externalId).toBe('4358');
    expect(m.status).toBe('scheduled');
  });
  it('lit les scores numériques', () => {
    const m = normalizeEvent({ ...raw, intHomeScore: '2', intAwayScore: '1', strStatus: 'FT' }, 'football')!;
    expect([m.homeScore, m.awayScore, m.status]).toEqual([2, 1, 'finished']);
  });
  it('rejette les données incomplètes ou invalides', () => {
    expect(normalizeEvent({ ...raw, idHomeTeam: undefined }, 'football')).toBeNull();
    expect(normalizeEvent({ ...raw, strTimestamp: 'n/importe quoi' }, 'football')).toBeNull();
  });
});
