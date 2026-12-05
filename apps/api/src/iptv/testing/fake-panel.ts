/**
 * ⚠️ FAUX PANEL POUR LES TESTS UNIQUEMENT. Ce n'est PAS un fournisseur : il ne parle à aucun serveur et ne doit jamais être
 * enregistré dans le registre de production. L'import échoue en production.
 */
import { PanelError, Secret, type AccountRef, type ExtendRequest, type IptvPanelAdapter, type PanelAccount, type PanelBouquet, type PanelCapabilities, type PanelChannel, type PanelHealth, type PlaybackResolved, type TrialRequest } from '../adapter.js';

if (process.env.NODE_ENV === 'production') throw new Error('FakePanel ne peut pas être chargé en production');

export class FakePanel implements IptvPanelAdapter {
  readonly code = 'fake-test-panel';
  readonly capabilities: PanelCapabilities = { createTrial: true, extend: true, disable: true, accountStatus: true, listBouquets: true, listChannels: true, connectionLimit: true, playback: true };
  /** Pilotage du scénario de test. */
  failNext: PanelError | null = null;
  /** Simule un solde revendeur insuffisant. */
  trialBlocked = false;
  down = false;
  exposure: 'tokenized' | 'credentialed' = 'credentialed';
  readonly accounts = new Map<string, PanelAccount & { ref: string }>();
  calls: string[] = [];
  private seq = 0;

  private guard(name: string) {
    this.calls.push(name);
    if (this.down) throw new PanelError('unreachable', 'panel injoignable (test)', true);
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
  }

  async trialAvailability() { return this.trialBlocked ? { available: false, reason: 'insufficient_credits' as const, credits: 10, minCredits: 60 } : { available: true, reason: null, credits: 100, minCredits: 60 }; }
  async healthCheck(): Promise<PanelHealth> { return { ok: !this.down, checkedAt: new Date().toISOString(), latencyMs: 1, detail: null }; }
  async listBouquets(): Promise<PanelBouquet[]> { this.guard('listBouquets'); return [{ id: 'b-sport', name: 'Sport (test)' }, { id: 'b-all', name: 'Tout (test)' }]; }
  async listChannels(): Promise<PanelChannel[]> {
    this.guard('listChannels');
    return [{ id: 'ch-1', name: 'Chaîne Sport 1 (test)', categoryId: 'c1', categoryName: 'Sport', logoUrl: null, bouquetIds: ['b-sport', 'b-all'] }];
  }

  async createTrial(req: TrialRequest): Promise<PanelAccount> {
    this.guard('createTrial');
    for (const a of this.accounts.values()) if (a.ref === req.externalRef) return { ...a, credentials: a.credentials }; // idempotent
    const id = `acc-${++this.seq}`;
    const acc = { ref: req.externalRef, panelAccountId: id, status: 'active' as const, expiresAt: new Date(Date.now() + req.durationMinutes * 60_000).toISOString(),
      maxConnections: req.maxConnections, bouquetIds: req.bouquetIds, credentials: { username: new Secret(`u_${id}`), password: new Secret(`p_${id}_secret`) } };
    this.accounts.set(id, acc);
    return acc;
  }

  async getAccount(ref: AccountRef): Promise<PanelAccount> {
    this.guard('getAccount');
    const a = this.accounts.get(ref.panelAccountId); if (!a) throw new PanelError('not_found', 'compte introuvable');
    return { ...a, credentials: null };
  }
  async extend(ref: AccountRef, req: ExtendRequest): Promise<PanelAccount> {
    this.guard('extend');
    const a = this.accounts.get(ref.panelAccountId); if (!a) throw new PanelError('not_found', 'compte introuvable');
    a.expiresAt = new Date(Date.parse(a.expiresAt!) + (req.additionalMinutes ?? 60) * 60_000).toISOString();
    return { ...a, credentials: null };
  }
  async disable(ref: AccountRef): Promise<void> {
    this.guard('disable');
    const a = this.accounts.get(ref.panelAccountId); if (!a) throw new PanelError('not_found', 'compte introuvable');
    a.status = 'disabled';
  }
  async resolvePlayback(acc: AccountRef, channelId: string): Promise<PlaybackResolved> {
    this.guard('resolvePlayback');
    const a = this.accounts.get(acc.panelAccountId);
    if (!a || a.status !== 'active') throw new PanelError('rejected', 'compte inactif');
    const url = this.exposure === 'credentialed'
      ? `http://fake.invalid/live/${acc.credentials.username.reveal()}/${acc.credentials.password.reveal()}/${channelId}.m3u8`
      : `http://fake.invalid/hls/${channelId}.m3u8?t=shorttoken`;
    return { url: new Secret(url), protocol: 'hls', exposure: this.exposure, expiresAt: null };
  }
}
