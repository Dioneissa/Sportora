/**
 * Comptabilité du quota GOAL (plan gratuit : 1 000 requêtes / jour, jour UTC).
 * Logique pure (testable) : la persistance est faite par GoalClient.
 * Chaque priorité garde une réserve : une tâche peu importante ne peut JAMAIS consommer
 * les requêtes nécessaires au live ou à l'ouverture d'un match.
 */
export type Priority = 'critical' | 'high' | 'normal' | 'low';

/** Requêtes restantes en dessous desquelles la priorité est refusée. */
export const FLOORS: Record<Priority, number> = { critical: 15, high: 100, normal: 250, low: 500 };

export const utcDay = (d = new Date()) => d.toISOString().slice(0, 10);

export class QuotaLedger {
  day: string;
  used = 0;
  remaining: number;
  /** Jusqu'à cet instant (ms), plus aucun appel (429 reçu). */
  blockedUntil = 0;

  constructor(readonly quota = 1000, now = new Date()) {
    this.day = utcDay(now);
    this.remaining = quota;
  }

  private roll(now: Date) {
    const d = utcDay(now);
    if (d !== this.day) { this.day = d; this.used = 0; this.remaining = this.quota; this.blockedUntil = 0; }
  }

  /** Réserve une requête avant l'appel (optimiste). false = refusé : on n'appelle pas. */
  reserve(p: Priority, now = new Date()): boolean {
    this.roll(now);
    if (now.getTime() < this.blockedUntil) return false;
    if (this.remaining - 1 < FLOORS[p]) return false;
    this.used++; this.remaining--;
    return true;
  }

  /** Aligne sur la valeur réelle renvoyée par le serveur (X-RateLimit-Remaining) quand elle est plus basse. */
  reconcile(serverRemaining: number | null, now = new Date()) {
    this.roll(now);
    if (serverRemaining === null || !Number.isFinite(serverRemaining)) return;
    // On ne retient que la valeur la plus basse : jamais d'optimisme.
    if (serverRemaining < this.remaining) { this.used += this.remaining - serverRemaining; this.remaining = serverRemaining; }
  }

  /** Le serveur a refusé (429) : on arrête jusqu'à `ms` plus tard (par défaut jusqu'au prochain jour UTC). */
  block(ms: number | null, now = new Date()) {
    const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    this.blockedUntil = ms ? now.getTime() + ms : nextDay;
    if (!ms) { this.remaining = 0; }
  }

  restore(row: { day: string; used: number; remaining: number | null }, now = new Date()) {
    if (row.day !== utcDay(now)) return;
    this.used = Math.max(this.used, row.used);
    if (row.remaining !== null) this.remaining = Math.min(this.remaining, row.remaining);
  }

  snapshot() { return { day: this.day, used: this.used, remaining: this.remaining, quota: this.quota }; }
}
