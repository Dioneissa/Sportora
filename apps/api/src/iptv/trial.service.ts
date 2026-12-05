import { PanelError, type AccountRef, type ExtendRequest, type IptvPanelAdapter } from './adapter.js';
import { redact } from './redact.js';
import type { IptvRepository } from './repository.js';
import { SecretBox } from './secret-box.js';
import { evaluateTrial, type TrialDenial, type TrialIdentity } from './trial-policy.js';

export type ActivationResult =
  | { ok: true; trialId: string; expiresAt: string | null; bouquetIds: string[] }
  | { ok: false; reason: TrialDenial | 'panel_unavailable' | 'panel_rejected' | 'panel_invalid' | 'panel_uncertain' };

/**
 * Orchestration de l'essai gratuit (sans Nest ni base : dépendances injectées).
 * Principes : (1) jamais de succès fictif — sans réponse valide du panel, l'essai échoue et ne consomme pas le droit ;
 * (2) identifiants chiffrés immédiatement, JAMAIS renvoyés ; (3) tout est journalisé, expurgé ;
 * (4) si le panel n'a pas répondu à une création (délai/coupure), on ne réessaie PAS : une ligne existe peut-être.
 */
export class TrialService {
  constructor(private readonly repo: IptvRepository, private readonly panelId: string, private readonly panel: IptvPanelAdapter, private readonly box: SecretBox) {}

  /** Un essai est-il possible maintenant côté panel (solde suffisant…) ? Sans réservation ni création. */
  async availability() {
    if (!this.panel.capabilities.createTrial) return { available: false as const, reason: 'unsupported' as const };
    if (!this.panel.trialAvailability) return { available: true as const, reason: null };
    try { const a = await this.panel.trialAvailability(); return a.available ? { available: true as const, reason: null } : { available: false as const, reason: a.reason ?? ('unknown' as const) }; }
    catch { return { available: false as const, reason: 'unknown' as const }; }
  }

  async activate(who: TrialIdentity, opts: { hasPremium: boolean; now?: Date }): Promise<ActivationResult> {
    const now = opts.now ?? new Date();
    const rules = await this.repo.getRules();
    const history = await this.repo.trialHistory(who);
    const verdict = evaluateTrial(rules, who, history, opts);
    if (!verdict.ok) {
      await this.repo.recordEvent({ kind: 'trial_denied', userId: who.userId, panelId: this.panelId, detail: verdict.reason });
      return verdict;
    }
    // Plafond global : protège le solde du revendeur.
    if (await this.repo.countTrialsSince(new Date(now.getTime() - 3600_000)) >= rules.maxTrialsPerHour) {
      await this.repo.recordEvent({ kind: 'trial_denied', userId: who.userId, panelId: this.panelId, detail: 'global_rate' });
      return { ok: false, reason: 'global_rate' };
    }
    if (!this.panel.capabilities.createTrial) return { ok: false, reason: 'panel_rejected' };
    // Solde / disponibilité vérifiés AVANT de réserver : aucune ligne « échouée » parasite, aucun crédit engagé.
    const av = await this.availability();
    if (!av.available) {
      await this.repo.recordEvent({ kind: 'trial_unavailable', userId: who.userId, panelId: this.panelId, detail: av.reason });
      return { ok: false, reason: av.reason === 'insufficient_credits' ? 'panel_no_credits' : 'panel_unavailable' };
    }

    // Réservation atomique : deux requêtes simultanées ne peuvent pas créer deux essais.
    const slot = await this.repo.reserveTrial(who);
    if (!slot) { await this.repo.recordEvent({ kind: 'trial_denied', userId: who.userId, panelId: this.panelId, detail: 'in_progress' }); return { ok: false, reason: 'in_progress' }; }

    try {
      const acc = await this.panel.createTrial({ externalRef: slot.id, durationMinutes: rules.durationMinutes, bouquetIds: rules.bouquetIds, maxConnections: rules.maxConnections });
      if (!acc.panelAccountId || !acc.credentials) throw new PanelError('invalid_response', 'le panel n\'a pas renvoyé de compte exploitable');
      const cipher = this.box.encrypt(JSON.stringify({ u: acc.credentials.username.reveal(), p: acc.credentials.password.reveal() }), `${this.panelId}:${acc.panelAccountId}`);
      await this.repo.activateTrial(slot.id, { panelId: this.panelId, panelAccountId: acc.panelAccountId, credentialsCipher: cipher, expiresAt: acc.expiresAt, bouquetIds: acc.bouquetIds.length ? acc.bouquetIds : rules.bouquetIds });
      await this.repo.recordEvent({ kind: 'trial_activated', userId: who.userId, panelId: this.panelId, detail: `trial ${slot.id}` });
      return { ok: true, trialId: slot.id, expiresAt: acc.expiresAt, bouquetIds: acc.bouquetIds.length ? acc.bouquetIds : rules.bouquetIds };
    } catch (e) {
      const code = e instanceof PanelError ? e.code : 'outcome_unknown';
      const detail = `${code}: ${redact((e as Error).message)}`;
      if (code === 'outcome_unknown') { // peut-être créé chez le panel : pas de réessai, essai compté, rapprochement manuel
        await this.repo.markUncertain(slot.id, code);
        await this.repo.recordEvent({ kind: 'trial_uncertain', userId: who.userId, panelId: this.panelId, detail });
        return { ok: false, reason: 'panel_uncertain' };
      }
      await this.repo.failTrial(slot.id, code);
      await this.repo.recordEvent({ kind: 'trial_failed', userId: who.userId, panelId: this.panelId, detail });
      return { ok: false, reason: code === 'insufficient_credits' ? 'panel_no_credits' : code === 'rejected' || code === 'auth' ? 'panel_rejected' : code === 'invalid_response' ? 'panel_invalid' : 'panel_unavailable' };
    }
  }

  /**
   * Expiration. Si le panel sait désactiver un compte, on le fait. Sinon (ex. elg-26), le panel expire la ligne tout seul à la fin
   * de son offre : on marque l'essai expiré côté Sportora, ce qui bloque aussitôt toute lecture (les identifiants ne quittent jamais le serveur).
   */
  async expireDue(now = new Date(), creds?: (trialId: string) => Promise<AccountRef | null>): Promise<{ expired: number; failed: number }> {
    let expired = 0, failed = 0;
    for (const t of await this.repo.dueForExpiry(now)) {
      try {
        if (this.panel.capabilities.disable) {
          const ref = creds ? await creds(t.trialId) : null;
          if (!ref) throw new Error('identifiants du compte indisponibles pour la désactivation');
          await this.panel.disable(ref);
        }
        await this.repo.markExpired(t.trialId); expired++;
        await this.repo.recordEvent({ kind: 'trial_expired', userId: null, panelId: t.panelId, detail: `trial ${t.trialId}${this.panel.capabilities.disable ? '' : ' (expiration gérée par le panel)'}` });
      } catch (e) {
        failed++;
        await this.repo.recordEvent({ kind: 'panel_error', userId: null, panelId: t.panelId, detail: `expiration ${t.trialId}: ${redact((e as Error).message)}` });
      }
    }
    return { expired, failed };
  }

  /** Prolongation : réservée aux abonnés Premium. Un essai n'est jamais prolongé. */
  async extendForPremium(ref: AccountRef, req: ExtendRequest, opts: { hasPremium: boolean }): Promise<{ ok: boolean; reason?: 'not_allowed' | 'panel_unavailable' | 'panel_uncertain' }> {
    if (!opts.hasPremium || !this.panel.capabilities.extend) return { ok: false, reason: 'not_allowed' };
    try { await this.panel.extend(ref, req); return { ok: true }; }
    catch (e) {
      await this.repo.recordEvent({ kind: 'panel_error', userId: null, panelId: this.panelId, detail: redact((e as Error).message) });
      return { ok: false, reason: e instanceof PanelError && e.code === 'outcome_unknown' ? 'panel_uncertain' : 'panel_unavailable' };
    }
  }
}
