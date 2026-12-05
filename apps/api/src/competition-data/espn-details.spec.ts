import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeEspnStandings, normalizeEspnSummary } from './espn-details.js';

const fx = (n: string) => JSON.parse(readFileSync(new URL(`../../test/fixtures/${n}`, import.meta.url), 'utf8'));

describe('ESPN résumé football (données réelles enregistrées)', () => {
  const d = normalizeEspnSummary(fx('espn-soccer-summary.json'));
  it('extrait statistiques, événements et compositions sans valeur inventée', () => {
    expect(d.source).toBe('espn');
    expect(d.teamStats.length).toBeGreaterThan(5);
    for (const r of d.teamStats) expect(r.home !== null || r.away !== null).toBe(true);
    expect(d.coverage.stats).toBe(d.teamStats.length > 0);
    expect(d.coverage.lineups).toBe(d.lineups.length > 0);
  });
  it('ne fournit pas xG/distance/arbitre quand la source ne les donne pas', () => {
    expect(d.teamStats.find((r) => /xg|distance/i.test(r.key))).toBeUndefined();
    if (!d.referee) expect(d.coverage.referee).toBe(false);
  });
});

describe('ESPN résumé basket programmé', () => {
  const d = normalizeEspnSummary(fx('espn-nba-summary.json'));
  it('signale l\'absence de données plutôt que d\'en fabriquer', () => {
    expect(d.players).toEqual([]);
    expect(d.coverage.players).toBe(false);
    expect(d.periods).toBeNull();
  });
});

describe('ESPN classement', () => {
  const s = normalizeEspnStandings(fx('espn-soccer-standings.json'), 'soccer-eng.1');
  it('lit rang, points, différence et zones', () => {
    expect(s).not.toBeNull();
    const rows = s!.scopes.overall![0].rows;
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows[0].rank).toBe(1);
    expect(rows[0].points).not.toBeNull();
    expect(rows[0].teamExternalId).toMatch(/^soccer-eng\.1|^soccer:/);
  });
  it('domicile/extérieur indisponibles avec cette source', () => {
    expect(s!.scopes.home).toBeNull();
    expect(s!.scopes.away).toBeNull();
  });
});
