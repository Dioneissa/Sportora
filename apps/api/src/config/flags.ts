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
