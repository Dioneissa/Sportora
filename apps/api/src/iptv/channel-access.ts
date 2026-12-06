import { classify, type Denial, type PlanTier, type StreamSource } from '../streaming/rights.js';

/**
 * Accès à une chaîne = accès à AU MOINS UNE de ses sources, évalué par le même moteur que les flux de match (`classify`) :
 * source active, licence non vide, pays, dates, abonnement. Les droits d'une chaîne s'appliquent à toutes ses sources,
 * sauf ceux qui visent une source précise (`source_id`). Une chaîne de démonstration n'est jamais servie en production.
 */
export interface SourceRow {
  id: string; kind: 'panel' | 'url'; protocol: 'hls' | 'dash' | 'external_link';
  priority: number; is_active: boolean; requires_plan: PlanTier | null; drm_scheme?: string | null; url?: string | null;
}
export interface RightRow { source_id: string | null; allowed_countries: string[]; blocked_countries: string[]; valid_from: string | null; valid_until: string | null; license_reference: string }
export interface ChannelRow { id: string; name: string; is_active: boolean; is_demo: boolean; requires_plan: PlanTier; sources: SourceRow[]; rights: RightRow[] }

export type ChannelAccess =
  | { state: 'available'; sources: SourceRow[]; external: SourceRow[] }
  | { state: 'locked' }                                                   // autorisée dans ce pays, mais l'abonnement ne suffit pas
  | { state: 'denied'; reason: Denial | 'demo' | 'no_source' };

export function evaluateChannel(ch: ChannelRow, country: string | null, tier: PlanTier, now: Date, allowDemo: boolean): ChannelAccess {
  if (!ch.is_active) return { state: 'denied', reason: 'inactive' };
  if (ch.is_demo && !allowDemo) return { state: 'denied', reason: 'demo' };
  if (ch.sources.length === 0) return { state: 'denied', reason: 'no_source' };
  const byId = new Map(ch.sources.map((s) => [s.id, s]));
  const asStream = ch.sources.map((s): StreamSource => ({
    id: s.id, protocol: s.protocol, url: '', priority: s.priority, is_active: s.is_active,
    requires_plan: s.requires_plan ?? ch.requires_plan, drm_scheme: s.drm_scheme ?? null,
    rights: ch.rights.filter((r) => r.source_id === null || r.source_id === s.id)
      .map((r) => ({ allowed_countries: r.allowed_countries, blocked_countries: r.blocked_countries, valid_from: r.valid_from, valid_until: r.valid_until, license_reference: r.license_reference })),
  }));
  const c = classify(asStream, country, tier, now);
  const playable = c.playable.map((p) => byId.get(p.id)!);
  const external = c.external.map((p) => byId.get(p.id)!);
  if (playable.length > 0 || external.length > 0) return { state: 'available', sources: playable, external };
  if (c.locked.length > 0) return { state: 'locked' };
  return { state: 'denied', reason: c.reason ?? 'inactive' };
}

/** Message clair côté client pour chaque refus. */
export function denialText(reason: Denial | 'demo' | 'no_source' | 'plan' | 'suspended'): string {
  switch (reason) {
    case 'territory': return "Cette chaîne n'est pas disponible dans votre pays (restriction de droits de diffusion).";
    case 'expired': return 'Les droits de diffusion de cette chaîne ont expiré ou ne sont pas encore ouverts.';
    case 'no_license': return "Cette chaîne n'est pas encore validée (licence de diffusion manquante).";
    case 'plan': return "Cette chaîne est réservée aux abonnés : choisissez une offre pour la regarder.";
    case 'suspended': return "Votre compte est temporairement suspendu : l'accès aux contenus est bloqué.";
    case 'demo': return 'Chaîne de démonstration : non diffusable.';
    case 'no_source': return "Aucune source vidéo n'est configurée pour cette chaîne.";
    default: return 'Cette chaîne est temporairement désactivée.';
  }
}
