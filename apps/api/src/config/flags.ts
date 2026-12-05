/**
 * Sources de données non autorisées contractuellement (API publiques non documentées, ex. ESPN).
 * Autorisées par défaut en développement ; en production elles doivent être activées explicitement
 * (ALLOW_UNOFFICIAL_DATA=on) APRÈS vérification de leurs conditions d'utilisation, sinon seuls les
 * fournisseurs officiels (clé API) sont interrogés.
 */
export function unofficialDataAllowed(env: Record<string, string | undefined> = process.env): boolean {
  const v = (env.ALLOW_UNOFFICIAL_DATA ?? '').toLowerCase();
  if (v === 'on') return true;
  if (v === 'off') return false;
  return env.NODE_ENV !== 'production';
}

/**
 * Mode de paiement. `simulated` = paiement de TEST confirmé par le backend (aucun argent réel) ;
 * `off` = aucun paiement possible. Par défaut : simulé en développement, coupé en production
 * (un vrai fournisseur — Wave, Orange Money, carte — exige les identifiants marchands du propriétaire).
 */
export function paymentsMode(env: Record<string, string | undefined> = process.env): 'simulated' | 'off' {
  const v = (env.PAYMENTS_MODE ?? '').toLowerCase();
  if (v === 'simulated') return 'simulated';
  if (v === 'off') return 'off';
  return env.NODE_ENV === 'production' ? 'off' : 'simulated';
}
