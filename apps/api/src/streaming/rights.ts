/** Contrôle de droits vidéo : fonction pure, testable, appliquée côté serveur uniquement. */
export type PlanTier = 'free' | 'monthly' | 'quarterly' | 'yearly';
const TIER_RANK: Record<PlanTier, number> = { free: 0, monthly: 1, quarterly: 2, yearly: 3 };

export interface StreamSource {
  id: string;
  protocol: 'hls' | 'dash' | 'external_link';
  url: string;
  priority: number;
  is_active: boolean;
  requires_plan: PlanTier;
  drm_scheme?: string | null;
  rights: Array<{
    allowed_countries: string[];
    blocked_countries: string[];
    valid_from: string | null;
    valid_until: string | null;
    license_reference: string;
  }>;
}

export type Denial = 'inactive' | 'no_license' | 'territory' | 'expired' | 'plan';

export function checkAccess(
  src: StreamSource, country: string | null, userTier: PlanTier, now: Date,
): { ok: true } | { ok: false; reason: Denial } {
  if (!src.is_active) return { ok: false, reason: 'inactive' };
  // Un lien vers le diffuseur officiel n'est pas un flux : pas de droit à vérifier.
  if (src.protocol === 'external_link') return { ok: true };
  const valid = src.rights.filter((r) => r.license_reference.trim() !== '');
  if (valid.length === 0) return { ok: false, reason: 'no_license' };

  let reason: Denial = 'territory';
  for (const r of valid) {
    if (r.valid_from && now < new Date(r.valid_from)) { reason = 'expired'; continue; }
    if (r.valid_until && now > new Date(r.valid_until)) { reason = 'expired'; continue; }
    const c = country?.toUpperCase() ?? null;
    if (!c) continue; // pays inconnu : refus par défaut
    if (r.blocked_countries.includes(c)) continue;
    if (r.allowed_countries.length > 0 && !r.allowed_countries.includes(c)) continue;
    if (TIER_RANK[userTier] < TIER_RANK[src.requires_plan]) return { ok: false, reason: 'plan' };
    return { ok: true };
  }
  return { ok: false, reason };
}

/** Sources lisibles triées par priorité ; la première est la source automatique. */
export function selectSources(
  sources: StreamSource[], country: string | null, tier: PlanTier, now = new Date(),
) {
  const playable = sources
    .filter((s) => s.protocol !== 'external_link' && checkAccess(s, country, tier, now).ok)
    .sort((a, b) => a.priority - b.priority);
  const external = sources.filter((s) => s.protocol === 'external_link' && s.is_active);
  return { playable, external };
}

/**
 * Sources réservées aux abonnés (autorisées sur le territoire mais refusées pour l'offre) et motif global
 * quand rien n'est lisible. Ne renvoie jamais d'URL : seul le backend sait que la source existe.
 */
export function classify(sources: StreamSource[], country: string | null, tier: PlanTier, now = new Date()) {
  const { playable, external } = selectSources(sources, country, tier, now);
  const locked: string[] = [];
  const reasons: Denial[] = [];
  for (const s of sources.filter((x) => x.protocol !== 'external_link')) {
    const r = checkAccess(s, country, tier, now);
    if (r.ok) continue;
    if (r.reason === 'plan') locked.push(s.id); else reasons.push(r.reason);
  }
  const order: Denial[] = ['territory', 'expired', 'no_license', 'inactive'];
  const reason = playable.length > 0 || locked.length > 0 ? null : (order.find((o) => reasons.includes(o)) ?? null);
  return { playable, external, locked, reason };
}
