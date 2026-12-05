import { describe, expect, it } from 'vitest';
import { checkAccess, classify, selectSources, type StreamSource } from './rights.js';

const now = new Date('2026-06-01T12:00:00Z');
const make = (o: Partial<StreamSource> = {}, r: Partial<StreamSource['rights'][0]> = {}): StreamSource => ({
  id: 's1', protocol: 'hls', url: 'https://x/a.m3u8', priority: 10, is_active: true, requires_plan: 'free',
  rights: [{ allowed_countries: ['SN', 'FR'], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'LIC-1', ...r }],
  ...o,
});

describe('checkAccess', () => {
  it('autorise un pays couvert avec licence', () => {
    expect(checkAccess(make(), 'SN', 'free', now)).toEqual({ ok: true });
  });
  it('refuse sans référence de licence', () => {
    expect(checkAccess(make({}, { license_reference: ' ' }), 'SN', 'free', now)).toEqual({ ok: false, reason: 'no_license' });
  });
  it('refuse hors territoire et pays inconnu', () => {
    expect(checkAccess(make(), 'US', 'free', now).ok).toBe(false);
    expect(checkAccess(make(), null, 'free', now).ok).toBe(false);
  });
  it('respecte les pays bloqués', () => {
    expect(checkAccess(make({}, { allowed_countries: [], blocked_countries: ['SN'] }), 'SN', 'free', now).ok).toBe(false);
  });
  it('refuse une licence expirée', () => {
    expect(checkAccess(make({}, { valid_until: '2026-01-01T00:00:00Z' }), 'SN', 'free', now)).toEqual({ ok: false, reason: 'expired' });
  });
  it('exige le niveau d’abonnement', () => {
    expect(checkAccess(make({ requires_plan: 'yearly' }), 'SN', 'monthly', now)).toEqual({ ok: false, reason: 'plan' });
    expect(checkAccess(make({ requires_plan: 'monthly' }), 'SN', 'yearly', now).ok).toBe(true);
  });
  it('refuse une source inactive', () => {
    expect(checkAccess(make({ is_active: false }), 'SN', 'free', now).ok).toBe(false);
  });
});

describe('selectSources', () => {
  it('trie par priorité et sépare les liens externes', () => {
    const a = make({ id: 'a', priority: 20 });
    const b = make({ id: 'b', priority: 5 });
    const ext = make({ id: 'e', protocol: 'external_link', rights: [] });
    const out = selectSources([a, b, ext], 'SN', 'free', now);
    expect(out.playable.map((s) => s.id)).toEqual(['b', 'a']);
    expect(out.external.map((s) => s.id)).toEqual(['e']);
  });
  it('ne renvoie aucune source lisible hors territoire', () => {
    expect(selectSources([make()], 'US', 'free', now).playable).toEqual([]);
  });
});

describe('classify (visiteur sans compte)', () => {
  const free = make({ id: 'f' });
  const prem = make({ id: 'p', requires_plan: 'monthly' });
  it('visiteur : flux gratuit lisible, flux Premium verrouillé sans exposer d\'URL', () => {
    const r = classify([free, prem], 'SN', 'free', now);
    expect(r.playable.map((s) => s.id)).toEqual(['f']);
    expect(r.locked).toEqual(['p']);
    expect(r.reason).toBeNull();
  });
  it('abonné : les deux sont lisibles', () => {
    const r = classify([free, prem], 'SN', 'yearly', now);
    expect(r.playable.map((s) => s.id).sort()).toEqual(['f', 'p']);
    expect(r.locked).toEqual([]);
  });
  it('hors territoire : pas « Premium » mais un motif territorial (jamais de contournement par l\'abonnement)', () => {
    const r = classify([prem], 'US', 'yearly', now);
    expect(r.playable).toEqual([]);
    expect(r.locked).toEqual([]);
    expect(r.reason).toBe('territory');
  });
});
