export type GeoMode = 'header' | 'profile';

/**
 * Pays utilisé pour le contrôle des droits.
 * - header (défaut, production) : en-tête posé par un proxy/CDN de confiance (ex. cf-ipcountry).
 *   Un utilisateur ne peut pas le modifier tant que l'API n'est joignable que via ce proxy.
 * - profile (développement uniquement) : pays déclaré dans le profil, facile à falsifier.
 */
export function resolveCountry(
  headers: Record<string, string | string[] | undefined>,
  profileCountry: string | null | undefined,
  mode: GeoMode,
): string | null {
  const norm = (v: unknown) => {
    const s = (Array.isArray(v) ? v[0] : v)?.toString().trim().toUpperCase();
    return s && /^[A-Z]{2}$/.test(s) && s !== 'XX' && s !== 'T1' ? s : null;
  };
  const fromHeader = () => norm(headers['cf-ipcountry']) ?? norm(headers['x-vercel-ip-country']) ?? norm(headers['x-geo-country']);
  // Développement : le pays du profil d'abord ; un visiteur sans compte retombe sur l'en-tête.
  if (mode === 'profile') return norm(profileCountry) ?? fromHeader();
  return fromHeader();
}
