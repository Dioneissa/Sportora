import { describe, expect, it } from 'vitest';
import { isEntitled, nextEnd, publicStatus } from './entitlement.js';

const now = new Date('2026-12-05T12:00:00Z');
describe('isEntitled', () => {
  it('actif et non expiré', () => expect(isEntitled({ status: 'active', ends_at: '2026-12-06T00:00:00Z' }, now)).toBe(true));
  it('expiré', () => expect(isEntitled({ status: 'active', ends_at: '2026-12-05T11:59:59Z' }, now)).toBe(false));
  it('annulé ou impayé : pas d\'accès', () => {
    expect(isEntitled({ status: 'cancelled', ends_at: '2027-01-01T00:00:00Z' }, now)).toBe(false);
    expect(isEntitled({ status: 'past_due', ends_at: null }, now)).toBe(false);
  });
  it('aucun abonnement', () => expect(isEntitled(null, now)).toBe(false));
});
describe('nextEnd', () => {
  it('repart de la fin actuelle si elle est future', () => expect(nextEnd('2026-12-10T12:00:00Z', 30, now).toISOString()).toBe('2027-01-09T12:00:00.000Z'));
  it('repart de maintenant si expiré', () => expect(nextEnd('2026-11-01T00:00:00Z', 30, now).toISOString()).toBe('2027-01-04T12:00:00.000Z'));
});
describe('publicStatus', () => {
  it('annulation en fin de période', () => expect(publicStatus({ status: 'active', ends_at: '2027-01-01T00:00:00Z', cancel_at_period_end: true }, now)).toBe('cancelling'));
  it('actif expiré → expired', () => expect(publicStatus({ status: 'active', ends_at: '2026-12-01T00:00:00Z' }, now)).toBe('expired'));
  it('aucun', () => expect(publicStatus(null, now)).toBe('none'));
});
