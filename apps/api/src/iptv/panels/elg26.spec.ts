import { describe, expect, it } from 'vitest';
import { PanelError, Secret } from '../adapter.js';
import { Elg26Adapter, planDurationMinutes, type Elg26Config } from './elg26.adapter.js';

/**
 * Faux `fetch` : AUCUN appel réseau. Les formes « packages », « templates », « reseller » et le refus « not enough credits » reproduisent
 * les réponses RÉELLES observées (valeurs sensibles masquées). La réponse de création réussie reproduit la DOCUMENTATION du panel
 * (non encore vérifiée avec une ligne de test).
 */
const PACKAGES = [{ id: '101', name: 'EAGLE_24HOURS', credits: '0', duration: '24', duration_in: 'hours', connections: '1' }, { id: '109', name: 'EAGLE_1 Month', credits: '1', duration: '1', duration_in: 'months', connections: '1' }];
const TEMPLATES = [{ status: true, id: '1028', title: 'EAGLE_LITE' }, { status: true, id: '1030', title: 'EAGLE_FRENCH' }];
const reseller = (credits: string) => [{ status: true, username: 'reseller-masque', credits, reseller_dns: 'dns.example.invalid' }];
const NO_CREDITS = { status: false, message: "You don't have enough credits to complete this purchase!" };
const CREATED = { status: true, message: 'Ajout de ligne réussi', username: 'u_test_123', password: 'p_test_SECRET', url: 'http://dns.example.invalid/get.php?username=u_test_123&password=p_test_SECRET&type=m3u' };

const CFG: Elg26Config = { baseUrl: 'http://panel.test', trialPackageId: '101', templateId: '1030', country: 'FR', minTrialCredits: 60 };
const KEY = 'CLE-API-SECRETE-9999';

function setup(over: { credits?: string; create?: unknown; createFetch?: () => Promise<Response>; cfg?: Partial<Elg26Config> } = {}) {
  const calls: URLSearchParams[] = [];
  const f = (async (url: string) => {
    const q = new URL(url).searchParams; calls.push(q);
    const a = `${q.get('action')}/${q.get('type')}`;
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (a === 'packages/list') return json(PACKAGES);
    if (a === 'templates/list') return json(TEMPLATES);
    if (a === 'reseller/info') return json(reseller(over.credits ?? '100'));
    if (a === 'user/create') return over.createFetch ? over.createFetch() : json(over.create ?? CREATED);
    if (a === 'user/extend') return json(over.create ?? { status: true });
    if (a === 'user/info') return json(over.create ?? { status: true });
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;
  const t = { v: 1_000_000 };
  return { calls, adapter: new Elg26Adapter({ ...CFG, ...over.cfg }, { apiKey: new Secret(KEY) }, f, () => t.v), clock: t };
}
const req = { externalRef: 'trial-1', durationMinutes: 1440, bouquetIds: ['1030'], maxConnections: 1 };
const creates = (calls: URLSearchParams[]) => calls.filter((q) => q.get('action') === 'user' && q.get('type') === 'create');

describe('elg26 : lectures (formes réelles)', () => {
  it('packages, modèles (=bouquets), solde', async () => {
    const { adapter } = setup();
    expect(await adapter.listPlans()).toEqual([{ id: '101', name: 'EAGLE_24HOURS', credits: 0, durationLabel: '24 hours', connections: 1 }, expect.objectContaining({ id: '109', credits: 1 })]);
    expect(await adapter.listBouquets()).toEqual([{ id: '1028', name: 'EAGLE_LITE' }, { id: '1030', name: 'EAGLE_FRENCH' }]);
    expect(await adapter.getBalance()).toEqual({ credits: 100 });
    expect((await adapter.healthCheck()).ok).toBe(true);
  });
  it('durées des packages', () => {
    expect(planDurationMinutes({ id: '1', name: '', credits: 0, duration: '24', duration_in: 'hours', connections: 1 })).toBe(1440);
    expect(planDurationMinutes({ id: '1', name: '', credits: 0, duration: '1', duration_in: 'years', connections: 1 })).toBe(525600);
    expect(planDurationMinutes({ id: '1', name: '', credits: 0, duration: 'x', duration_in: 'hours', connections: 1 })).toBeNull();
  });
  it('capacités honnêtes : pas de désactivation, pas de liste de chaînes, lecture non vérifiée', async () => {
    const { adapter } = setup();
    expect(adapter.capabilities).toMatchObject({ disable: false, listChannels: false, playback: false, createTrial: true, extend: true });
    await expect(adapter.disable()).rejects.toMatchObject({ code: 'unsupported' });
    await expect(adapter.listChannels()).rejects.toMatchObject({ code: 'unsupported' });
    await expect(adapter.resolvePlayback({ panelAccountId: 'x', credentials: { username: new Secret('a'), password: new Secret('b') } }, 'c')).rejects.toMatchObject({ code: 'unsupported' });
  });
});

describe('elg26 : seuil de crédits (60)', () => {
  it('56 crédits (situation réelle du 5/12) : essai indisponible, AUCUNE création appelée', async () => {
    const { adapter, calls } = setup({ credits: '56' });
    expect(await adapter.trialAvailability()).toEqual({ available: false, reason: 'insufficient_credits', credits: 56, minCredits: 60 });
    await expect(adapter.createTrial(req)).rejects.toMatchObject({ code: 'insufficient_credits' });
    expect(creates(calls)).toHaveLength(0);
  });
  it('60 crédits : disponible', async () => expect((await setup({ credits: '60' }).adapter.trialAvailability()).available).toBe(true));
  it('refus du panel malgré un solde annoncé suffisant (message réel) : insufficient_credits', async () => {
    const { adapter } = setup({ create: NO_CREDITS });
    await expect(adapter.createTrial(req)).rejects.toMatchObject({ code: 'insufficient_credits' });
  });
  it('solde mis en cache 5 min puis relu', async () => {
    const { adapter, calls, clock } = setup();
    await adapter.getBalance(); await adapter.getBalance();
    expect(calls.filter((q) => q.get('action') === 'reseller')).toHaveLength(1);
    clock.v += 6 * 60_000; await adapter.getBalance();
    expect(calls.filter((q) => q.get('action') === 'reseller')).toHaveLength(2);
  });
});

describe('elg26 : création d\'un essai', () => {
  it('envoie package, modèle, pays et note avec la référence ; renvoie identifiants en Secret et expiration déduite du package', async () => {
    const { adapter, calls } = setup();
    const acc = await adapter.createTrial(req);
    const q = creates(calls)[0];
    expect(Object.fromEntries(q.entries())).toMatchObject({ package_id: '101', template_id: '1030', country: 'FR', note: 'sportora:trial-1' });
    expect(acc.panelAccountId).toBe('u_test_123'); expect(acc.bouquetIds).toEqual(['1030']); expect(acc.maxConnections).toBe(1);
    expect(Date.parse(acc.expiresAt!) - 1_000_000).toBe(24 * 3600_000);
    expect(JSON.stringify(acc)).not.toContain('p_test_SECRET'); expect(acc.credentials!.password.reveal()).toBe('p_test_SECRET');
  });
  it('package d\'essai inconnu : refus explicite, aucune création', async () => {
    const { adapter, calls } = setup({ cfg: { trialPackageId: '999' } });
    await expect(adapter.createTrial(req)).rejects.toMatchObject({ code: 'rejected' });
    expect(creates(calls)).toHaveLength(0);
  });
  it('réponse sans identifiants ou incohérente : invalid_response, jamais un faux succès', async () => {
    await expect(setup({ create: { status: true, message: 'ok' } }).adapter.createTrial(req)).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(setup({ create: { n: 1 } }).adapter.createTrial(req)).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it('autre refus du panel : rejected, message expurgé', async () => {
    const { adapter } = setup({ create: { status: false, message: 'Invalid package http://u:p@x/?api_key=ABC' } });
    const e = await adapter.createTrial(req).catch((x) => x) as PanelError;
    expect(e.code).toBe('rejected'); expect(e.message).not.toContain('ABC'); expect(e.message).not.toContain('u:p@');
  });
});

describe('elg26 : coupures (API non idempotente)', () => {
  const reset = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }));
  const refused = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
  it('coupure PENDANT la création : outcome_unknown (une ligne existe peut-être)', async () => {
    await expect(setup({ createFetch: reset }).adapter.createTrial(req)).rejects.toMatchObject({ code: 'outcome_unknown' });
  });
  it('connexion refusée : unreachable (rien n\'est parti), réessai sans risque', async () => {
    const e = await setup({ createFetch: refused }).adapter.createTrial(req).catch((x) => x) as PanelError;
    expect(e.code).toBe('unreachable'); expect(e.retryable).toBe(true);
  });
  it('HTTP 500 sur une création : outcome_unknown', async () => {
    await expect(setup({ createFetch: async () => new Response('x', { status: 500 }) }).adapter.createTrial(req)).rejects.toMatchObject({ code: 'outcome_unknown' });
  });
  it('lecture coupée : unreachable, jamais outcome_unknown', async () => {
    const f = (async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); }) as unknown as typeof fetch;
    await expect(new Elg26Adapter(CFG, { apiKey: new Secret(KEY) }, f).listPlans()).rejects.toMatchObject({ code: 'unreachable' });
  });
  it('401/403 et non-JSON', async () => {
    const mk = (r: () => Response) => new Elg26Adapter(CFG, { apiKey: new Secret(KEY) }, (async () => r()) as unknown as typeof fetch);
    await expect(mk(() => new Response('', { status: 403 })).listPlans()).rejects.toMatchObject({ code: 'auth' });
    await expect(mk(() => new Response('<html>', { status: 200 })).listPlans()).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('elg26 : prolongation et compte', () => {
  const ref = { panelAccountId: 'u', credentials: { username: new Secret('u'), password: new Secret('p') } };
  it('prolonge par package ; refuse sans package', async () => {
    const { adapter, calls } = setup();
    await adapter.extend(ref, { packageId: '109' });
    expect(Object.fromEntries(calls.at(-1)!.entries())).toMatchObject({ action: 'user', type: 'extend', package_id: '109', username: 'u' });
    await expect(adapter.extend(ref, { additionalMinutes: 60 })).rejects.toMatchObject({ code: 'unsupported' });
  });
  it('prolongation : crédits insuffisants, refus, et réponse ambiguë = résultat inconnu', async () => {
    await expect(setup({ create: NO_CREDITS }).adapter.extend(ref, { packageId: '109' })).rejects.toMatchObject({ code: 'insufficient_credits' });
    await expect(setup({ create: { status: false, message: 'Line not found' } }).adapter.extend(ref, { packageId: '109' })).rejects.toMatchObject({ code: 'rejected' });
    await expect(setup({ create: { foo: 1 } }).adapter.extend(ref, { packageId: '109' })).rejects.toMatchObject({ code: 'outcome_unknown' });
  });
  it('info : compte inconnu = not_found ; sinon statut « unknown » (format non vérifié, rien de deviné)', async () => {
    await expect(setup({ create: { status: false, message: 'x' } }).adapter.getAccount(ref)).rejects.toMatchObject({ code: 'not_found' });
    const a = await setup().adapter.getAccount(ref); expect(a).toMatchObject({ status: 'unknown', expiresAt: null });
  });
});

describe('elg26 : sécurité', () => {
  it('aucune erreur ne contient la clé, l\'URL ou les identifiants', async () => {
    const f = (async () => { throw Object.assign(new TypeError(`fetch failed http://panel.test/api/dev_api.php?api_key=${KEY}`), { cause: { code: 'ECONNRESET' } }); }) as unknown as typeof fetch;
    const a = new Elg26Adapter(CFG, { apiKey: new Secret(KEY) }, f);
    for (const fn of [() => a.listPlans(), () => a.createTrial(req), () => a.getBalance()]) {
      const e = await fn().catch((x) => x) as Error;
      expect(JSON.stringify({ m: e.message, n: e.name })).not.toContain(KEY); expect(e.message).not.toContain('api_key');
    }
  });
  it('HTTP non chiffré refusé en production sans accord explicite', () => {
    const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
    try {
      expect(() => new Elg26Adapter(CFG, { apiKey: new Secret(KEY) })).toThrow(/HTTP non chiffré/);
      expect(() => new Elg26Adapter({ ...CFG, allowInsecureHttp: true }, { apiKey: new Secret(KEY) })).not.toThrow();
      expect(() => new Elg26Adapter({ ...CFG, baseUrl: 'https://panel.test' }, { apiKey: new Secret(KEY) })).not.toThrow();
    } finally { process.env.NODE_ENV = prev; }
  });
  it('clé absente refusée', () => expect(() => new Elg26Adapter(CFG, { apiKey: new Secret('') })).toThrow());
});
