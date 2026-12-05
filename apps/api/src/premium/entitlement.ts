/** Règles d'abonnement : fonctions pures, appliquées côté serveur uniquement. */
export interface SubLike { status: string; ends_at: string | null }

/** Un abonnement donne accès tant qu'il est actif et non expiré (ends_at nul = sans limite). */
export function isEntitled(sub: SubLike | null | undefined, now = new Date()): boolean {
  if (!sub || sub.status !== 'active') return false;
  return sub.ends_at === null || new Date(sub.ends_at) > now;
}

/** Fin d'un abonnement : une prolongation repart de la fin actuelle si elle est dans le futur (pas de jours perdus). */
export function nextEnd(currentEnd: string | null, durationDays: number, now = new Date()): Date {
  const base = currentEnd && new Date(currentEnd) > now ? new Date(currentEnd) : now;
  return new Date(base.getTime() + durationDays * 86400_000);
}

export type PublicStatus = 'active' | 'cancelling' | 'expired' | 'cancelled' | 'past_due' | 'none';
/** Statut présenté à l'utilisateur. « cancelling » = annulé mais encore valable jusqu'à la date de fin. */
export function publicStatus(sub: (SubLike & { cancel_at_period_end?: boolean }) | null, now = new Date()): PublicStatus {
  if (!sub) return 'none';
  if (sub.status === 'active') {
    if (!isEntitled(sub, now)) return 'expired';
    return sub.cancel_at_period_end ? 'cancelling' : 'active';
  }
  return sub.status as PublicStatus;
}

export const DEVICE_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
