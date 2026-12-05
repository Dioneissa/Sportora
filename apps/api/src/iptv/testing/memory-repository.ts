/** ⚠️ Dépôt en mémoire pour les tests uniquement (pas de persistance). */
import type { ActivatedAccount, IptvEvent, IptvRepository } from '../repository.js';
import type { TrialHistoryEntry, TrialIdentity, TrialRules, TrialStatus } from '../trial-policy.js';

if (process.env.NODE_ENV === 'production') throw new Error('MemoryIptvRepository ne peut pas être chargé en production');

export const DEFAULT_RULES: TrialRules = {
  enabled: true, durationMinutes: 60, bouquetIds: ['b-sport'], maxConnections: 1, maxTrialsPerUser: 1, maxTrialsPerDevice: 1, maxTrialsPerPhone: 1,
  requireAccount: true, requireVerifiedPhone: false, cooldownDays: 0, maxPerIpPerDay: 3, maxTrialsPerHour: 20,
};

export class MemoryIptvRepository implements IptvRepository {
  rules: TrialRules = { ...DEFAULT_RULES };
  trials: (TrialHistoryEntry & { account?: ActivatedAccount; failure?: string })[] = [];
  events: IptvEvent[] = [];
  private n = 0;
  now = () => new Date();

  async getRules() { return this.rules; }
  async trialHistory(who: TrialIdentity) {
    return this.trials.filter((t) => (who.userId && t.userId === who.userId) || (who.deviceId && t.deviceId === who.deviceId) || (who.phoneHash && t.phoneHash === who.phoneHash) || (who.ipHash && t.ipHash === who.ipHash));
  }
  async reserveTrial(who: TrialIdentity) {
    const busy = this.trials.some((t) => (t.status === 'pending' || t.status === 'active')
      && ((who.userId && t.userId === who.userId) || (who.deviceId && t.deviceId === who.deviceId) || (who.phoneHash && t.phoneHash === who.phoneHash)));
    if (busy) return null; // équivalent de l'index unique partiel en base
    const id = `trial-${++this.n}`;
    this.trials.push({ id, userId: who.userId, deviceId: who.deviceId, phoneHash: who.phoneHash, ipHash: who.ipHash, status: 'pending', createdAt: this.now().toISOString() });
    return { id };
  }
  private find(id: string) { const t = this.trials.find((x) => x.id === id); if (!t) throw new Error('essai introuvable'); return t; }
  async activateTrial(id: string, acc: ActivatedAccount) { const t = this.find(id); t.status = 'active'; t.account = acc; }
  async failTrial(id: string, code: string) { const t = this.find(id); t.status = 'failed'; t.failure = code; }
  async dueForExpiry(now: Date) {
    return this.trials.filter((t) => t.status === 'active' && t.account?.expiresAt && Date.parse(t.account.expiresAt) <= now.getTime())
      .map((t) => ({ trialId: t.id, panelId: t.account!.panelId, panelAccountId: t.account!.panelAccountId }));
  }
  async markUncertain(id: string, code: string) { const t = this.find(id); t.status = 'uncertain'; t.failure = code; }
  async countTrialsSince(since: Date) { return this.trials.filter((t) => t.status !== 'failed' && Date.parse(t.createdAt) >= since.getTime()).length; }
  async markExpired(id: string) { this.find(id).status = 'expired' as TrialStatus; }
  async recordEvent(e: IptvEvent) { this.events.push(e); }
}
