import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Règles pures des appareils et activations (testables sans base). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans 0/O/1/I/L : le code se dicte au téléphone

export function generateActivationCode(): string {
  const b = randomBytes(8);
  const c = Array.from(b, (x) => CODE_ALPHABET[x % CODE_ALPHABET.length]).join('');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
export function normalizeCode(input: string): string {
  const c = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function generateDeviceSecret(): string { return randomBytes(32).toString('base64url'); }
export function hashDeviceSecret(secret: string): string { return createHash('sha256').update(`device-secret:${secret}`).digest('hex'); }
export function secretMatches(secret: string, hash: string): boolean {
  const a = Buffer.from(hashDeviceSecret(secret), 'hex'), b = Buffer.from(hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** MAC « AA:BB:CC:DD:EE:FF », ou null si invalide. Les valeurs factices que renvoient Android/iOS (masquage) sont refusées : jamais d'adresse inventée. */
export function normalizeMac(input: string | null | undefined): string | null {
  if (!input) return null;
  const hex = input.toUpperCase().replace(/[^0-9A-F]/g, '');
  if (hex.length !== 12 || hex !== input.toUpperCase().replace(/[:\-.\s]/g, '')) return null;
  if (/^0+$/.test(hex) || /^F+$/.test(hex) || hex === '020000000000') return null;
  return hex.match(/.{2}/g)!.join(':');
}

export type ActivationKind = 'trial' | 'monthly' | 'quarterly' | 'yearly' | 'custom';
export const KIND_DAYS: Record<'monthly' | 'quarterly' | 'yearly', number> = { monthly: 30, quarterly: 90, yearly: 365 };
const DAY = 86_400_000;

/** Début/fin d'une activation. `custom` exige une fin explicite ou un nombre de jours. */
export function computePeriod(kind: ActivationKind, opts: { startsAt?: Date; endsAt?: Date; days?: number; trialDays?: number }, now: Date): { startsAt: Date; endsAt: Date } {
  const startsAt = opts.startsAt ?? now;
  let endsAt: Date | undefined = opts.endsAt;
  if (!endsAt) {
    const days = kind === 'trial' ? (opts.days ?? opts.trialDays) : kind === 'custom' ? opts.days : KIND_DAYS[kind];
    if (!days || days <= 0) throw new Error('Durée requise');
    endsAt = new Date(startsAt.getTime() + days * DAY);
  }
  if (endsAt.getTime() <= startsAt.getTime()) throw new Error('La date de fin doit suivre la date de début');
  return { startsAt, endsAt };
}

export type DeviceStatus = 'new' | 'scheduled' | 'trial_active' | 'trial_expired' | 'subscription_active' | 'subscription_expired' | 'suspended' | 'revoked' | 'blocked';
export interface ActivationLike { kind: ActivationKind; status: 'active' | 'suspended' | 'revoked'; starts_at: string; ends_at: string }

/** Statut d'accès d'un appareil, calculé avec l'horloge du serveur à chaque requête (aucune tâche planifiée nécessaire). */
export function deviceState(a: ActivationLike | null, now: Date): { status: DeviceStatus; entitled: boolean } {
  if (!a) return { status: 'new', entitled: false };
  if (a.status === 'revoked') return { status: 'revoked', entitled: false };
  if (a.status === 'suspended') return { status: 'suspended', entitled: false };
  const t = now.getTime();
  if (t < Date.parse(a.starts_at)) return { status: 'scheduled', entitled: false };
  const trial = a.kind === 'trial';
  if (t >= Date.parse(a.ends_at)) return { status: trial ? 'trial_expired' : 'subscription_expired', entitled: false };
  return { status: trial ? 'trial_active' : 'subscription_active', entitled: true };
}

export const DEVICE_STATUS_TEXT: Record<DeviceStatus, string> = {
  new: "Aucun test ni abonnement actif sur cet appareil.",
  scheduled: "Votre activation n'a pas encore commencé.",
  trial_active: 'Essai gratuit en cours.',
  trial_expired: "Votre période d'essai est terminée. Abonnez-vous pour continuer.",
  subscription_active: 'Abonnement actif.',
  subscription_expired: 'Votre abonnement a expiré. Renouvelez-le pour continuer.',
  suspended: "L'accès de cet appareil est suspendu. Contactez votre revendeur.",
  revoked: "L'activation de cet appareil a été retirée. Contactez votre revendeur.",
  blocked: "Cet appareil est bloqué. Contactez votre revendeur.",
};
