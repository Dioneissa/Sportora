import { describe, expect, it } from 'vitest';
import { PanelError, PanelRegistry, Secret, type AccountRef } from './adapter.js';
import { activateTrialBody, matchChannelsResponse, playbackResponse } from './contracts.js';
import { allowedBouquets, matchCta, situationOf } from './entitlement.js';
import { candidatesFor, suggestChannels, type ChannelInfo, type ChannelRule, type MatchLite } from './match-channels.js';
import { playbackStrategy, signPlayback, verifyPlayback } from './playback-token.js';
import { redact } from './redact.js';
import { SecretBox } from './secret-box.js';
import { FakePanel } from './testing/fake-panel.js';
import { DEFAULT_RULES, MemoryIptvRepository } from './testing/memory-repository.js';
import { evaluateTrial, type TrialHistoryEntry, type TrialIdentity } from './trial-policy.js';
import { TrialService } from './trial.service.js';

const who = (o: Partial<TrialIdentity> = {}): TrialIdentity => ({ userId: 'u1', deviceId: 'd1', phoneHash: null, ipHash: 'ip1', ...o });
const entry = (o: Partial<TrialHistoryEntry> = {}): TrialHistoryEntry => ({ id: 'h', userId: 'u1', deviceId: 'd1', phoneHash: null, ipHash: 'ip1', status: 'active', createdAt: '2026-12-01T00:00:00Z', ...o });
const NOW = new Date('2026-12-05T12:00:00Z');

describe('secrets : jamais visibles', () => {
  it('Secret ne s\'affiche ni en JSON ni en texte ni en console', () => {
    const s = new Secret('hunter2-secret');
    expect(JSON.stringify({ s })).not.toContain('hunter2'); expect(String(s)).toBe('[REDACTED]'); expect(`${s}`).not.toContain('hunter2');
    expect(require('node:util').inspect({ s })).not.toContain('hunter2');
    expect(s.reveal()).toBe('hunter2-secret');
  });
  it('redact retire identifiants, mots de passe et jetons des URL et messages', () => {
    const t = redact('GET http://user:pw123@panel.tld/live/bob/s3cret/12.m3u8?token=abc&x=1 Bearer eyJhbGciOi.xx');
    for (const leak of ['user:pw123', 'bob', 's3cret', 'abc', 'eyJhbGciOi']) expect(t).not.toContain(leak);
    const report = redact('HTTP 456 GET https://api.test/v1/iptv/play/header.payload.signature/index.m3u8?access_token=access-secret&X-Amz-Signature=aws-secret&quality=hd; Xtream https://provider.test/live/xuser/xpass/42.m3u8?password=query-secret');
    for (const leak of ['header.payload.signature', 'access-secret', 'aws-secret', 'xuser', 'xpass', 'query-secret']) expect(report).not.toContain(leak);
    expect(report).toContain('HTTP 456'); expect(report).toContain('quality=hd');
    expect(redact('échec pour mon-id-9999', ['mon-id-9999'])).not.toContain('9999');
  });
  it('SecretBox : aller-retour, contexte lié, clé et altération refusées', () => {
    const k = SecretBox.generateKey(); const b = new SecretBox(k);
    const c = b.encrypt('{"u":"a","p":"b"}', 'panel1:acc1');
    expect(c).not.toContain('"u"'); expect(b.decrypt(c, 'panel1:acc1')).toBe('{"u":"a","p":"b"}');
    expect(() => b.decrypt(c, 'panel1:AUTRE')).toThrow();
    expect(() => new SecretBox(SecretBox.generateKey()).decrypt(c, 'panel1:acc1')).toThrow();
    expect(() => b.decrypt(c.slice(0, -2) + 'AA', 'panel1:acc1')).toThrow();
    expect(() => new SecretBox('court')).toThrow();
    expect(b.encrypt('x')).not.toBe(b.encrypt('x')); // IV aléatoire
  });
});

describe('jeton de lecture', () => {
  const claims = { sub: 'u1', ch: 'c1', sid: 's1', exp: Math.floor(NOW.getTime() / 1000) + 60 };
  it('valide, expiré, falsifié', () => {
    const t = signPlayback(claims, 'secret-a');
    expect(verifyPlayback(t, 'secret-a', NOW.getTime())).toMatchObject({ ok: true });
    expect(verifyPlayback(t, 'secret-a', NOW.getTime() + 120_000)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyPlayback(t, 'secret-b', NOW.getTime())).toEqual({ ok: false, reason: 'signature' });
    const [body, sig] = t.split('.'); const forged = Buffer.from(JSON.stringify({ ...claims, sub: 'u2' })).toString('base64url');
    expect(verifyPlayback(`${forged}.${sig}`, 'secret-a', NOW.getTime())).toEqual({ ok: false, reason: 'signature' });
    expect(verifyPlayback('nimportequoi', 'secret-a')).toEqual({ ok: false, reason: 'malformed' }); void body;
  });
  it('une URL avec identifiants est toujours relayée par le serveur', () => {
    expect(playbackStrategy('credentialed')).toBe('proxy'); expect(playbackStrategy('tokenized')).toBe('redirect');
  });
});

describe('règles d\'essai : prévention des essais multiples', () => {
  const R = DEFAULT_RULES;
  it('autorise un premier essai', () => expect(evaluateTrial(R, who(), [], { hasPremium: false, now: NOW })).toEqual({ ok: true }));
  it('essais désactivés par l\'admin', () => expect(evaluateTrial({ ...R, enabled: false }, who(), [], { hasPremium: false })).toEqual({ ok: false, reason: 'disabled' }));
  it('déjà Premium', () => expect(evaluateTrial(R, who(), [], { hasPremium: true })).toEqual({ ok: false, reason: 'already_subscribed' }));
  it('compte obligatoire / téléphone vérifié obligatoire', () => {
    expect(evaluateTrial(R, who({ userId: null }), [], { hasPremium: false })).toEqual({ ok: false, reason: 'account_required' });
    expect(evaluateTrial({ ...R, requireVerifiedPhone: true }, who(), [], { hasPremium: false })).toEqual({ ok: false, reason: 'phone_required' });
  });
  it('même compte, même appareil ou même numéro : refus', () => {
    expect(evaluateTrial(R, who(), [entry({ status: 'expired' })], { hasPremium: false })).toEqual({ ok: false, reason: 'user_limit' });
    expect(evaluateTrial(R, who({ userId: 'u2' }), [entry({ status: 'expired' })], { hasPremium: false })).toEqual({ ok: false, reason: 'device_limit' });
    expect(evaluateTrial(R, who({ userId: 'u2', deviceId: 'd2', phoneHash: 'p' }), [entry({ phoneHash: 'p', userId: 'u9', deviceId: 'd9' })], { hasPremium: false })).toEqual({ ok: false, reason: 'phone_limit' });
  });
  it('nouveau compte sur le même appareil = refus (contournement par création de compte)', () => {
    expect(evaluateTrial(R, who({ userId: 'nouveau' }), [entry()], { hasPremium: false }).ok).toBe(false);
  });
  it('un essai échoué côté panel ne consomme pas le droit', () => {
    expect(evaluateTrial(R, who(), [entry({ status: 'failed' })], { hasPremium: false, now: NOW })).toEqual({ ok: true });
  });
  it('essai en cours de création : refusé', () => expect(evaluateTrial(R, who(), [entry({ status: 'pending' })], { hasPremium: false })).toEqual({ ok: false, reason: 'in_progress' }));
  it('limite par IP et par jour (anciennes demandes ignorées)', () => {
    const many = [1, 2, 3].map((i) => entry({ id: `i${i}`, userId: `x${i}`, deviceId: `y${i}`, createdAt: '2026-12-05T10:00:00Z' }));
    expect(evaluateTrial(R, who({ userId: 'n', deviceId: 'm' }), many, { hasPremium: false, now: NOW })).toEqual({ ok: false, reason: 'ip_rate' });
    const old = many.map((e) => ({ ...e, createdAt: '2026-12-01T10:00:00Z' }));
    expect(evaluateTrial(R, who({ userId: 'n', deviceId: 'm' }), old, { hasPremium: false, now: NOW })).toEqual({ ok: true });
  });
  it('délai minimal entre deux essais', () => {
    const rules = { ...R, maxTrialsPerUser: 5, maxTrialsPerDevice: 5, cooldownDays: 30 };
    expect(evaluateTrial(rules, who(), [entry({ status: 'expired', createdAt: '2026-12-01T00:00:00Z' })], { hasPremium: false, now: NOW })).toEqual({ ok: false, reason: 'cooldown' });
    expect(evaluateTrial(rules, who(), [entry({ status: 'expired', createdAt: '2026-10-01T00:00:00Z' })], { hasPremium: false, now: NOW })).toEqual({ ok: true });
  });
});

describe('situations A / B / C et bouton', () => {
  const trial = { status: 'active' as const, expiresAt: '2026-12-05T13:00:00Z' };
  it('A : sans abonnement → essai proposé (ou connexion exigée)', () => {
    const s = situationOf('free', null, NOW); expect(s).toEqual({ kind: 'none', trialExpired: false });
    expect(matchCta(s, { trialPossible: true, loggedIn: true, requireAccount: true, hasChannels: true })).toBe('offer_trial');
    expect(matchCta(s, { trialPossible: true, loggedIn: false, requireAccount: true, hasChannels: true })).toBe('login');
  });
  it('B : essai actif → regarder, bouquets d\'essai seulement', () => {
    const s = situationOf('free', trial, NOW); expect(s.kind).toBe('trial');
    expect(matchCta(s, { trialPossible: false, loggedIn: true, requireAccount: true, hasChannels: true })).toBe('watch');
    expect([...allowedBouquets(s, DEFAULT_RULES, { monthly: ['b-all'] })]).toEqual(['b-sport']);
  });
  it('essai expiré → offres Premium', () => {
    const s = situationOf('free', { status: 'active', expiresAt: '2026-12-05T11:00:00Z' }, NOW);
    expect(s).toEqual({ kind: 'none', trialExpired: true });
    expect(matchCta(s, { trialPossible: false, loggedIn: true, requireAccount: true, hasChannels: true })).toBe('offer_premium');
  });
  it('C : Premium → bouquets de l\'offre', () => {
    const s = situationOf('monthly', null, NOW);
    expect([...allowedBouquets(s, DEFAULT_RULES, { monthly: ['b-all', 'b-sport'] })].sort()).toEqual(['b-all', 'b-sport']);
    expect(allowedBouquets(s, DEFAULT_RULES, {}).size).toBe(0); // offre sans bouquet configuré = aucune chaîne
  });
  it('Premium sans chaîne pour ce match : pas de bouton « regarder »', () => {
    expect(matchCta({ kind: 'premium', tier: 'monthly' }, { trialPossible: false, loggedIn: true, requireAccount: true, hasChannels: false })).toBe('none');
  });
});

describe('association match ↔ chaîne : jamais devinée', () => {
  const match: MatchLite = { id: 'm1', competitionId: 'pl', homeTeamId: 'chelsea', awayTeamId: 'liverpool', startsAt: '2026-12-05T17:30:00Z', broadcasters: ['beIN SPORTS 1'] };
  const lic = [{ allowed_countries: ['SN'], blocked_countries: [], valid_from: null, valid_until: null, license_reference: 'LIC-1' }];
  const channels = new Map<string, ChannelInfo>([
    ['c1', { id: 'c1', name: 'Sport 1', bouquetIds: ['b-sport'], isActive: true, rights: lic }],
    ['c2', { id: 'c2', name: 'Sport 2', bouquetIds: ['b-other'], isActive: true, rights: lic }],
    ['c3', { id: 'c3', name: 'Sport 3', bouquetIds: ['b-sport'], isActive: true, rights: [] }],
    ['c4', { id: 'c4', name: 'Sport 4', bouquetIds: ['b-sport'], isActive: true, rights: [{ ...lic[0], allowed_countries: ['FR'] }] }],
  ]);
  const user = { bouquets: new Set(['b-sport']), country: 'SN', tier: 'free' as const };

  it('sans règle ni lien manuel : aucune chaîne (pas de deviner par le nom)', () => {
    expect(candidatesFor(match, [], [])).toEqual([]);
    expect(suggestChannels(match, [], [], channels, user, NOW).suggestions).toEqual([]);
  });
  it('règle de compétition, d\'équipe et de diffuseur (égalité exacte)', () => {
    const rules: ChannelRule[] = [{ id: 'r1', kind: 'competition', competitionId: 'pl', channelId: 'c1' }, { id: 'r2', kind: 'team', teamId: 'arsenal', channelId: 'c2' },
      { id: 'r3', kind: 'broadcaster', name: 'bein sports 1', channelId: 'c4' }, { id: 'r4', kind: 'broadcaster', name: 'bein', channelId: 'c3' }];
    const ids = candidatesFor(match, [], rules).map((c) => c.channelId).sort();
    expect(ids).toEqual(['c1', 'c4']); // « bein » seul ne correspond pas à « beIN SPORTS 1 » ; équipe absente du match : non
  });
  it('filtre : bouquet, licence, territoire ; manuel prioritaire', () => {
    const rules: ChannelRule[] = ['c1', 'c2', 'c3', 'c4'].map((c, i) => ({ id: `r${i}`, kind: 'competition' as const, competitionId: 'pl', channelId: c }));
    const r = suggestChannels(match, [{ matchId: 'm1', channelId: 'c1' }], rules, channels, user, NOW);
    expect(r.suggestions.map((s) => [s.channelId, s.origin])).toEqual([['c1', 'manual']]);
    expect(Object.fromEntries(r.excluded.map((e) => [e.channelId, e.reason]))).toEqual({ c2: 'not_in_bouquet', c3: 'no_license', c4: 'territory' });
  });
  it('lien manuel borné dans le temps et chaîne inconnue', () => {
    expect(candidatesFor(match, [{ matchId: 'm1', channelId: 'c1', validUntil: '2026-12-01T00:00:00Z' }], [])).toEqual([]);
    expect(suggestChannels(match, [{ matchId: 'm1', channelId: 'zzz' }], [], channels, user, NOW).excluded).toEqual([{ channelId: 'zzz', reason: 'unknown_channel' }]);
  });
  it('plusieurs chaînes légales : toutes proposées', () => {
    const r = suggestChannels(match, [{ matchId: 'm1', channelId: 'c1' }, { matchId: 'm1', channelId: 'c3' }], [], new Map([...channels, ['c3', { ...channels.get('c3')!, rights: lic }]]), user, NOW);
    expect(r.suggestions.map((s) => s.channelId).sort()).toEqual(['c1', 'c3']);
  });
});

describe('TrialService avec FAUX panel (test uniquement)', () => {
  const setup = () => {
    const repo = new MemoryIptvRepository(), panel = new FakePanel(), box = new SecretBox(SecretBox.generateKey());
    return { repo, panel, box, svc: new TrialService(repo, 'panel-1', panel, box) };
  };
  const refOf = (panel: FakePanel) => async (): Promise<AccountRef | null> => { const a = panel.accounts.get('acc-1'); return a ? { panelAccountId: a.panelAccountId, credentials: a.credentials! } : null; };
  const leaks = (v: unknown, ...secrets: string[]) => { const s = JSON.stringify(v); return secrets.some((x) => s.includes(x)); };

  it('1-2. création et activation : compte créé chez le panel, identifiants chiffrés, rien d\'exposé', async () => {
    const { svc, repo, panel, box } = setup();
    const r = await svc.activate(who(), { hasPremium: false });
    expect(r).toMatchObject({ ok: true, bouquetIds: ['b-sport'] });
    expect(panel.calls).toEqual(['createTrial']);
    const t = repo.trials[0]; expect(t.status).toBe('active');
    expect(t.account!.credentialsCipher).not.toContain('secret');
    expect(JSON.parse(box.decrypt(t.account!.credentialsCipher, 'panel-1:acc-1')).p).toBe('p_acc-1_secret');
    expect(leaks(r, 'u_acc-1', 'p_acc-1_secret')).toBe(false);
    expect(leaks(repo.events, 'u_acc-1', 'p_acc-1_secret')).toBe(false);
  });
  it('8. double activation : refusée, un seul compte chez le panel', async () => {
    const { svc, panel } = setup();
    expect((await svc.activate(who(), { hasPremium: false })).ok).toBe(true);
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'user_limit' });
    expect(panel.calls.filter((c) => c === 'createTrial')).toHaveLength(1);
  });
  it('8b. deux demandes SIMULTANÉES : un seul essai', async () => {
    const { svc, panel } = setup();
    const [a, b] = await Promise.all([svc.activate(who(), { hasPremium: false }), svc.activate(who(), { hasPremium: false })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(panel.accounts.size).toBe(1);
  });
  it('7. panel injoignable : échec explicite, aucun compte, droit à l\'essai conservé', async () => {
    const { svc, repo, panel } = setup();
    panel.down = true;
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'panel_unavailable' });
    expect(repo.trials[0].status).toBe('failed'); expect(panel.accounts.size).toBe(0);
    panel.down = false;
    expect((await svc.activate(who(), { hasPremium: false })).ok).toBe(true); // peut réessayer
  });
  it('7b. rejet du panel et réponse invalide', async () => {
    const { svc, panel } = setup();
    panel.failNext = new PanelError('rejected', 'quota revendeur épuisé');
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'panel_rejected' });
    panel.failNext = new PanelError('invalid_response', 'format inattendu');
    expect(await svc.activate(who({ userId: 'u1' }), { hasPremium: false })).toEqual({ ok: false, reason: 'panel_invalid' });
  });
  it('les erreurs du panel sont expurgées avant journalisation', async () => {
    const { svc, repo, panel } = setup();
    panel.failNext = new PanelError('unreachable', 'GET http://admin:SuperMotDePasse@panel.tld/api?api_key=CLE123 a échoué');
    await svc.activate(who(), { hasPremium: false });
    expect(leaks(repo.events, 'SuperMotDePasse', 'CLE123')).toBe(false);
    expect(repo.events.at(-1)?.kind).toBe('trial_failed');
  });
  it('5. expiration : désactivation chez le panel, puis plus aucun nouvel essai', async () => {
    const { svc, repo, panel } = setup();
    await svc.activate(who(), { hasPremium: false });
    const later = new Date(Date.now() + 2 * 3600_000);
    expect(await svc.expireDue(later, refOf(panel))).toEqual({ expired: 1, failed: 0 });
    expect(panel.accounts.get('acc-1')!.status).toBe('disabled'); expect(repo.trials[0].status).toBe('expired');
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'user_limit' });
  });
  it('5b. panel en panne à l\'expiration : rien n\'est marqué expiré, nouvelle tentative possible', async () => {
    const { svc, repo, panel } = setup();
    await svc.activate(who(), { hasPremium: false });
    panel.down = true; const later = new Date(Date.now() + 2 * 3600_000);
    expect(await svc.expireDue(later, refOf(panel))).toEqual({ expired: 0, failed: 1 });
    expect(repo.trials[0].status).toBe('active');
    panel.down = false; expect(await svc.expireDue(later, refOf(panel))).toEqual({ expired: 1, failed: 0 });
  });
  it('essais désactivés par l\'admin : le panel n\'est jamais appelé', async () => {
    const { svc, repo, panel } = setup(); repo.rules.enabled = false;
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'disabled' });
    expect(panel.calls).toEqual([]);
  });
  it('panel sans désactivation : l’essai est marqué expiré côté Sportora, sans appel disable', async () => {
    const { svc, repo, panel } = setup(); panel.capabilities.disable = false;
    await svc.activate(who(), { hasPremium: false });
    const later = new Date(Date.now() + 2 * 3600_000);
    expect(await svc.expireDue(later)).toEqual({ expired: 1, failed: 0 });
    expect(panel.calls).not.toContain('disable'); expect(repo.trials[0].status).toBe('expired');
    expect(repo.events.at(-1)?.detail).toContain('gérée par le panel');
  });
  it('coupure pendant la création : essai « incertain », compté, jamais réessayé automatiquement', async () => {
    const { svc, repo, panel } = setup();
    panel.failNext = new PanelError('outcome_unknown', 'délai dépassé');
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'panel_uncertain' });
    expect(repo.trials[0].status).toBe('uncertain');
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'user_limit' }); // pas de 2e ligne possible
    expect(panel.calls.filter((c) => c === 'createTrial')).toHaveLength(1);
  });
  it('solde revendeur insuffisant : aucun essai réservé, panel jamais appelé pour créer', async () => {
    const { svc, repo, panel } = setup(); panel.trialBlocked = true;
    expect(await svc.activate(who(), { hasPremium: false })).toEqual({ ok: false, reason: 'panel_no_credits' });
    expect(repo.trials).toHaveLength(0); expect(panel.calls).not.toContain('createTrial');
    expect(repo.events.at(-1)?.kind).toBe('trial_unavailable');
    panel.trialBlocked = false; expect((await svc.activate(who(), { hasPremium: false })).ok).toBe(true); // le droit n'a pas été consommé
  });
  it('plafond global par heure : protège le solde contre un pic', async () => {
    const { svc, repo, panel } = setup(); repo.rules.maxTrialsPerHour = 2;
    for (const i of [1, 2]) expect((await svc.activate(who({ userId: `g${i}`, deviceId: `gd${i}`, ipHash: `gi${i}` }), { hasPremium: false })).ok).toBe(true);
    expect(await svc.activate(who({ userId: 'g3', deviceId: 'gd3', ipHash: 'gi3' }), { hasPremium: false })).toEqual({ ok: false, reason: 'global_rate' });
    expect(panel.accounts.size).toBe(2);
  });
  it('6. Premium : pas d\'essai ; prolongation réservée aux Premium', async () => {
    const { svc, panel } = setup();
    expect(await svc.activate(who(), { hasPremium: true })).toEqual({ ok: false, reason: 'already_subscribed' });
    await svc.activate(who(), { hasPremium: false });
    const ref = await refOf(panel)() as AccountRef;
    expect(await svc.extendForPremium(ref, { additionalMinutes: 60 }, { hasPremium: false })).toEqual({ ok: false, reason: 'not_allowed' });
    expect(panel.calls).not.toContain('extend');
    expect(await svc.extendForPremium(ref, { additionalMinutes: 60 }, { hasPremium: true })).toEqual({ ok: true });
  });
  it('3-4. lecture : URL avec identifiants → relais serveur, jamais renvoyée telle quelle', async () => {
    const { panel } = setup();
    await panel.createTrial({ externalRef: 'x', durationMinutes: 5, bouquetIds: ['b-sport'], maxConnections: 1 });
    const acc = panel.accounts.get('acc-1')!;
    const p = await panel.resolvePlayback({ panelAccountId: 'acc-1', credentials: acc.credentials! }, 'ch-1');
    expect(JSON.stringify(p)).not.toContain('u_acc-1'); expect(playbackStrategy(p.exposure)).toBe('proxy');
    acc.status = 'disabled';
    await expect(panel.resolvePlayback({ panelAccountId: 'acc-1', credentials: acc.credentials! }, 'ch-1')).rejects.toMatchObject({ code: 'rejected' });
  });
});

describe('registre multi-panels et contrats', () => {
  it('plusieurs adaptateurs, doublon refusé, inconnu refusé', () => {
    const reg = new PanelRegistry(); reg.register('a', () => new FakePanel()); reg.register('b', () => new FakePanel());
    expect(reg.has('a') && reg.has('b')).toBe(true);
    expect(() => reg.register('a', () => new FakePanel())).toThrow();
    expect(() => reg.create('zzz', {}, {})).toThrow(/inconnu/);
  });
  it('contrats : confirmation obligatoire, aucune URL de panel dans les réponses', () => {
    expect(activateTrialBody.safeParse({}).success).toBe(false);
    expect(activateTrialBody.safeParse({ confirm: false }).success).toBe(false);
    expect(activateTrialBody.safeParse({ confirm: true }).success).toBe(true);
    expect(activateTrialBody.safeParse({ confirm: true, username: 'x' }).success).toBe(false);
    expect(Object.keys(playbackResponse.shape)).toEqual(['playUrl', 'expiresInSeconds', 'sessionId']);
    expect(Object.keys(matchChannelsResponse.shape)).not.toContain('url');
  });
});
