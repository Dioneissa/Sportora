import type { AccountStatus } from './account-status.js';

/**
 * Décision d'accès à un contenu en direct : UNE seule fonction pour tous les sports, matchs, événements et chaînes.
 * Elle n'ouvre rien elle-même (les droits de diffusion sont jugés avant, par `classify`/`evaluateChannel`) : elle dit seulement
 * quoi proposer au client quand le contenu est autorisé dans son pays mais que son compte ne suffit pas.
 */
export type GateState =
  | 'open'            // au moins une source est lisible maintenant
  | 'login_required'  // visiteur : compte nécessaire pour l'essai ou l'abonnement
  | 'trial_available' // peut obtenir son essai gratuit en un clic
  | 'subscribe'       // essai terminé / déjà utilisé / abonnement expiré : choisir une offre
  | 'not_included'    // accès actif, mais ce contenu n'est pas dans son offre
  | 'suspended'       // compte suspendu
  | 'unavailable';    // rien à vendre : pas de source autorisée (droits, pays, licence)

export interface GateInput {
  loggedIn: boolean; status: AccountStatus | null; entitled: boolean;
  trialOffered: boolean; playable: number; locked: number;
}
export interface Gate { state: GateState; trialAvailable: boolean; canSubscribe: boolean; message: string }

export function decideGate(i: GateInput): Gate {
  const g = (state: GateState, trialAvailable: boolean, canSubscribe: boolean, message: string): Gate => ({ state, trialAvailable, canSubscribe, message });
  if (i.status === 'suspended') return g('suspended', false, false, "Votre compte est temporairement suspendu : l'accès aux contenus est bloqué.");
  if (i.playable > 0) return g('open', false, false, '');
  if (i.locked === 0) return g('unavailable', false, false, "Ce contenu n'est pas disponible pour le moment.");
  if (i.entitled) return g('not_included', false, true, "Ce contenu n'est pas inclus dans votre offre actuelle. Choisissez une offre qui le comprend.");
  // Contenu autorisé dans le pays, mais fermé pour ce compte.
  if (!i.loggedIn) return i.trialOffered
    ? g('login_required', true, true, 'Obtenez votre test gratuit ou choisissez un abonnement pour regarder ce direct.')
    : g('login_required', false, true, 'Choisissez un abonnement pour regarder ce direct.');
  if (i.status === 'new' && i.trialOffered) return g('trial_available', true, true, 'Obtenez votre test gratuit ou choisissez un abonnement pour regarder ce direct.');
  if (i.status === 'trial_expired') return g('subscribe', false, true, "Votre période d'essai est terminée. Abonnez-vous pour continuer à regarder.");
  if (i.status === 'subscription_expired') return g('subscribe', false, true, 'Votre abonnement a expiré. Renouvelez-le pour continuer à regarder.');
  if (i.status === 'payment_pending') return g('subscribe', false, true, 'Votre paiement est en attente de confirmation. Vous pouvez aussi choisir une autre offre.');
  return g('subscribe', false, true, 'Ce direct est réservé aux abonnés : choisissez une offre.');
}
