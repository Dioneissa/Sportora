import type { TrialHistoryEntry, TrialIdentity, TrialRules } from './trial-policy.js';

export interface IptvEvent {
  kind: 'trial_activated' | 'trial_denied' | 'trial_failed' | 'trial_expired' | 'panel_error' | 'playback_denied' | 'extension' | 'trial_uncertain' | 'trial_unavailable';
  userId: string | null; panelId: string | null;
  /** Texte DÉJÀ expurgé (voir redact.ts). */
  detail: string | null;
}

export interface ActivatedAccount { panelId: string; panelAccountId: string; credentialsCipher: string; expiresAt: string | null; bouquetIds: string[] }

/** Accès aux données de l'IPTV. Implémentation Postgres écrite avec la migration (non créée à ce stade) ; implémentation mémoire pour les tests. */
export interface IptvRepository {
  getRules(): Promise<TrialRules>;
  /** Historique correspondant à l'identité (utilisateur, appareil, téléphone) + demandes récentes de la même empreinte IP. */
  trialHistory(who: TrialIdentity): Promise<TrialHistoryEntry[]>;
  /**
   * Réserve ATOMIQUEMENT un essai (statut `pending`). Retourne null si un essai actif ou en cours existe déjà pour cette identité
   * (contrainte d'unicité en base) : c'est ce qui empêche la double activation même en cas de requêtes simultanées.
   */
  reserveTrial(who: TrialIdentity): Promise<{ id: string } | null>;
  activateTrial(id: string, acc: ActivatedAccount): Promise<void>;
  failTrial(id: string, code: string): Promise<void>;
  /** Réponse du panel inconnue (délai/coupure) : l'essai reste compté ; l'admin le rapproche manuellement. */
  markUncertain(id: string, code: string): Promise<void>;
  /** Essais créés (hors échecs certains) depuis `since`, tous utilisateurs confondus. */
  countTrialsSince(since: Date): Promise<number>;
  dueForExpiry(now: Date): Promise<{ trialId: string; panelId: string; panelAccountId: string }[]>;
  markExpired(trialId: string): Promise<void>;
  recordEvent(e: IptvEvent): Promise<void>;
}
