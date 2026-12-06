/**
 * Statut client : fonction PURE, calculée à chaque requête avec l'horloge du serveur (jamais celle du client).
 * Aucun état n'est « stocké » à l'avance : à l'instant exact de fin, la requête suivante voit déjà « expiré ».
 */
export type AccountStatus =
  | 'new'                   // compte créé, aucun essai ni abonnement
  | 'trial_active'
  | 'trial_expired'
  | 'payment_pending'       // paiement non confirmé
  | 'subscription_active'
  | 'subscription_expired'
  | 'suspended';

export interface TrialRow { started_at: string; ends_at: string; plan_id: string | null }
export interface SubRow { status: string; started_at: string; ends_at: string | null; plan_id: string }
export interface AccountInput { suspendedAt: string | null; trial: TrialRow | null; subscriptions: SubRow[]; pendingPayment: boolean }
export interface AccountState {
  status: AccountStatus; entitled: boolean; source: 'trial' | 'subscription' | null;
  planId: string | null; startedAt: string | null; endsAt: string | null;
}

const t = (s: string | null) => (s ? Date.parse(s) : Infinity);
const liveSub = (s: SubRow, now: number) => s.status === 'active' && Date.parse(s.started_at) <= now && t(s.ends_at) > now;

export function accountState(i: AccountInput, nowDate = new Date()): AccountState {
  const now = nowDate.getTime();
  const base = { entitled: false, source: null, planId: null, startedAt: null, endsAt: null } as const;
  if (i.suspendedAt) return { ...base, status: 'suspended' };

  const live = i.subscriptions.filter((s) => liveSub(s, now)).sort((a, b) => t(b.ends_at) - t(a.ends_at))[0];
  if (live) return { status: 'subscription_active', entitled: true, source: 'subscription', planId: live.plan_id, startedAt: live.started_at, endsAt: live.ends_at };

  const tr = i.trial;
  if (tr && Date.parse(tr.started_at) <= now && Date.parse(tr.ends_at) > now) {
    return { status: 'trial_active', entitled: true, source: 'trial', planId: tr.plan_id, startedAt: tr.started_at, endsAt: tr.ends_at };
  }
  if (i.pendingPayment) return { ...base, status: 'payment_pending' };

  const last = [...i.subscriptions].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0];
  if (last) return { ...base, status: 'subscription_expired', planId: last.plan_id, startedAt: last.started_at, endsAt: last.ends_at };
  if (tr) return { ...base, status: 'trial_expired', planId: tr.plan_id, startedAt: tr.started_at, endsAt: tr.ends_at };
  return { ...base, status: 'new' };
}

/** Messages affichés au client (français, sans jargon). */
export function statusMessage(s: AccountStatus): string {
  switch (s) {
    case 'trial_active': return 'Essai gratuit en cours.';
    case 'trial_expired': return "Votre période d'essai est terminée. Abonnez-vous pour continuer à regarder les contenus payants.";
    case 'subscription_active': return 'Abonnement actif.';
    case 'subscription_expired': return 'Votre abonnement est terminé. Renouvelez-le pour retrouver les contenus payants.';
    case 'payment_pending': return "Paiement en attente de confirmation. L'accès s'ouvre dès qu'il est confirmé.";
    case 'suspended': return "Votre compte est temporairement suspendu : l'accès aux contenus est bloqué.";
    default: return '';
  }
}
