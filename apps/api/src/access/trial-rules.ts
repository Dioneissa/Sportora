import { createHmac } from 'node:crypto';

/**
 * Règles de l'essai gratuit : fonctions pures. L'essai démarre tout seul pour un nouveau compte, une seule fois par client.
 * Signaux anti-doublon : appareil, e-mail normalisé, adresse IP (plafond souple : plusieurs clients peuvent partager une IP mobile).
 * Limite assumée : sans vérification par SMS, quelqu'un qui change d'appareil ET d'e-mail peut obtenir un autre essai.
 */
export interface TrialSettings { enabled: boolean; days: number; planId: string | null; enabledAt: string | null; ipDailyCap: number }

export function parseTrialSettings(v: unknown): TrialSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const days = Number(o.days);
  const cap = Number(o.ip_daily_cap);
  return {
    enabled: o.enabled === true,
    days: Number.isInteger(days) && days >= 1 && days <= 365 ? days : 7,
    planId: typeof o.plan_id === 'string' ? o.plan_id : null,
    enabledAt: typeof o.enabled_at === 'string' ? o.enabled_at : null,
    ipDailyCap: Number.isInteger(cap) && cap >= 1 && cap <= 1000 ? cap : 5,
  };
}

/** « Jean.Dupont+promo@Gmail.com » et « jeandupont@googlemail.com » désignent la même boîte. */
export function normalizeEmail(email: string): string {
  const [localRaw, domainRaw] = email.trim().toLowerCase().split('@');
  if (!localRaw || !domainRaw) return email.trim().toLowerCase();
  let domain = domainRaw;
  let local = localRaw.split('+')[0]!;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return `${local}@${domain}`;
}

/** Empreinte HMAC : on conserve de quoi reconnaître un doublon, jamais la valeur elle-même. */
export function hashSignal(secret: string, kind: 'device' | 'email' | 'ip', value: string): string {
  return createHmac('sha256', secret).update(`${kind}:${value}`).digest('hex');
}

export type TrialDenial =
  | 'suspended' | 'disabled' | 'no_plan' | 'already_had_trial' | 'already_subscribed'
  | 'account_before_enabled' | 'device_missing' | 'device_used' | 'email_used' | 'ip_limit';

export const TRIAL_DENIAL_TEXT: Record<TrialDenial, string> = {
  suspended: "Votre compte est suspendu : l'essai gratuit n'est pas disponible.",
  disabled: "L'essai gratuit n'est pas proposé pour le moment.",
  no_plan: "L'essai gratuit n'est pas disponible pour le moment.",
  already_had_trial: "Vous avez déjà bénéficié de l'essai gratuit.",
  already_subscribed: "Vous avez déjà eu un abonnement : l'essai gratuit est réservé aux nouveaux clients.",
  account_before_enabled: "L'essai gratuit est réservé aux comptes créés après son ouverture.",
  device_missing: "Mettez à jour l'application pour activer l'essai gratuit.",
  device_used: "L'essai gratuit a déjà été utilisé depuis cet appareil.",
  email_used: "L'essai gratuit a déjà été utilisé avec cette adresse e-mail.",
  ip_limit: "Trop d'essais ont été activés depuis ce réseau aujourd'hui. Réessayez plus tard ou abonnez-vous.",
};

export interface TrialStartInput {
  settings: TrialSettings; now: Date; accountCreatedAt: string;
  suspended: boolean; hadTrial: boolean; hadSubscription: boolean;
  hasDevice: boolean; deviceTaken: boolean; emailTaken: boolean; ipCountLast24h: number;
  /** Demande explicite du client (bouton « Obtenir mon test gratuit ») : un compte plus ancien qui n'a jamais eu d'essai y a droit. */
  explicitClaim?: boolean;
}
export type TrialStartVerdict = { ok: true; startsAt: Date; endsAt: Date } | { ok: false; reason: TrialDenial };

export function evaluateTrialStart(i: TrialStartInput): TrialStartVerdict {
  const deny = (reason: TrialDenial): TrialStartVerdict => ({ ok: false, reason });
  if (i.suspended) return deny('suspended');
  if (!i.settings.enabled) return deny('disabled');
  if (!i.settings.planId) return deny('no_plan');
  if (i.hadTrial) return deny('already_had_trial');
  if (i.hadSubscription) return deny('already_subscribed');
  if (!i.explicitClaim && i.settings.enabledAt && Date.parse(i.accountCreatedAt) < Date.parse(i.settings.enabledAt)) return deny('account_before_enabled');
  if (!i.hasDevice) return deny('device_missing');
  if (i.deviceTaken) return deny('device_used');
  if (i.emailTaken) return deny('email_used');
  if (i.ipCountLast24h >= i.settings.ipDailyCap) return deny('ip_limit');
  return { ok: true, startsAt: i.now, endsAt: new Date(i.now.getTime() + i.settings.days * 86_400_000) };
}
