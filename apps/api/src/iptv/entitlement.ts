import type { PlanTier } from '../streaming/rights.js';
import type { TrialRules } from './trial-policy.js';

/**
 * Les 3 situations utilisateur, en réutilisant le niveau Premium existant (`PlanTier`) :
 *  A `none`    : ni essai ni Premium → proposer l'essai si les règles le permettent ;
 *  B `trial`   : essai actif → chaînes des bouquets d'essai uniquement ;
 *  C `premium` : abonnement actif → chaînes des bouquets inclus dans l'offre.
 */
export interface IptvTrial { status: 'pending' | 'active' | 'expired' | 'failed'; expiresAt: string | null }

export type Situation =
  | { kind: 'premium'; tier: Exclude<PlanTier, 'free'> }
  | { kind: 'trial'; expiresAt: string }
  | { kind: 'none'; trialExpired: boolean };

export function situationOf(tier: PlanTier, trial: IptvTrial | null, now = new Date()): Situation {
  if (tier !== 'free') return { kind: 'premium', tier };
  if (trial && trial.status === 'active' && trial.expiresAt && Date.parse(trial.expiresAt) > now.getTime()) return { kind: 'trial', expiresAt: trial.expiresAt };
  return { kind: 'none', trialExpired: !!trial && (trial.status === 'expired' || (trial.status === 'active' && !!trial.expiresAt)) };
}

/** Bouquets autorisés pour la situation. `planBouquets` = bouquets rattachés à chaque offre Premium par l'admin. */
export function allowedBouquets(s: Situation, rules: TrialRules, planBouquets: Record<string, string[]>): Set<string> {
  if (s.kind === 'premium') return new Set(planBouquets[s.tier] ?? []);
  if (s.kind === 'trial') return new Set(rules.bouquetIds);
  return new Set();
}

/** Ce que l'écran « Regarder le match » doit proposer. */
export type MatchCta = 'watch' | 'offer_trial' | 'offer_premium' | 'login' | 'none';
export function matchCta(s: Situation, opts: { trialPossible: boolean; loggedIn: boolean; requireAccount: boolean; hasChannels: boolean }): MatchCta {
  if (s.kind === 'premium' || s.kind === 'trial') return opts.hasChannels ? 'watch' : 'none';
  if (s.trialExpired) return 'offer_premium';
  if (opts.trialPossible) return opts.requireAccount && !opts.loggedIn ? 'login' : 'offer_trial';
  return 'offer_premium';
}
