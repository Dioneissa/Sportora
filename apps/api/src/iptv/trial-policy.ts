/** Règles d'essai gratuit et prévention des essais multiples. Fonctions pures : aucune base, aucun panel. */

export interface TrialRules {
  enabled: boolean;
  durationMinutes: number;
  /** Bouquets accessibles pendant l'essai (choisis par l'admin). */
  bouquetIds: string[];
  maxConnections: number;
  maxTrialsPerUser: number;
  maxTrialsPerDevice: number;
  maxTrialsPerPhone: number;
  requireAccount: boolean;
  requireVerifiedPhone: boolean;
  /** Délai minimal entre deux essais d'une même identité (jours). 0 = pas de nouvel essai possible après le 1er (voir max*). */
  cooldownDays: number;
  /** Anti-abus : demandes d'essai par empreinte IP et par jour. */
  maxPerIpPerDay: number;
  /** Plafond GLOBAL d'essais par heure (protège le solde du revendeur contre un pic d'activations). */
  maxTrialsPerHour: number;
}

export interface TrialIdentity {
  userId: string | null;
  deviceId: string | null;
  /** Empreinte (hash salé) d'un numéro de téléphone VÉRIFIÉ par SMS/OTP ; jamais le numéro en clair. */
  phoneHash: string | null;
  ipHash: string | null;
}

/** `uncertain` : le panel n'a pas répondu à la création ; une ligne existe peut-être → compte comme un essai utilisé, à rapprocher par l'admin. */
export type TrialStatus = 'pending' | 'active' | 'expired' | 'failed' | 'uncertain';
export interface TrialHistoryEntry { id: string; userId: string | null; deviceId: string | null; phoneHash: string | null; ipHash: string | null; status: TrialStatus; createdAt: string }

export type TrialDenial =
  | 'disabled' | 'account_required' | 'phone_required' | 'already_subscribed'
  | 'user_limit' | 'device_limit' | 'phone_limit' | 'cooldown' | 'ip_rate' | 'in_progress' | 'global_rate' | 'panel_no_credits';

export type TrialVerdict = { ok: true } | { ok: false; reason: TrialDenial };

/** Un essai échoué côté panel n'a jamais donné d'accès : il ne consomme pas le droit à l'essai. */
const counts = (h: TrialHistoryEntry) => h.status !== 'failed';

export function evaluateTrial(
  rules: TrialRules, who: TrialIdentity, history: TrialHistoryEntry[], opts: { hasPremium: boolean; now?: Date },
): TrialVerdict {
  const now = opts.now ?? new Date();
  if (!rules.enabled) return { ok: false, reason: 'disabled' };
  if (opts.hasPremium) return { ok: false, reason: 'already_subscribed' };
  if (rules.requireAccount && !who.userId) return { ok: false, reason: 'account_required' };
  if (rules.requireVerifiedPhone && !who.phoneHash) return { ok: false, reason: 'phone_required' };

  const real = history.filter(counts);
  // Un essai déjà en cours de création pour la même identité (double clic, double appareil) : refusé tout de suite.
  const same = (h: TrialHistoryEntry) => (who.userId && h.userId === who.userId) || (who.deviceId && h.deviceId === who.deviceId) || (who.phoneHash && h.phoneHash === who.phoneHash);
  if (real.some((h) => h.status === 'pending' && same(h))) return { ok: false, reason: 'in_progress' };

  const byUser = who.userId ? real.filter((h) => h.userId === who.userId) : [];
  const byDevice = who.deviceId ? real.filter((h) => h.deviceId === who.deviceId) : [];
  const byPhone = who.phoneHash ? real.filter((h) => h.phoneHash === who.phoneHash) : [];
  if (byUser.length >= rules.maxTrialsPerUser) return { ok: false, reason: 'user_limit' };
  if (byDevice.length >= rules.maxTrialsPerDevice) return { ok: false, reason: 'device_limit' };
  if (byPhone.length >= rules.maxTrialsPerPhone) return { ok: false, reason: 'phone_limit' };

  if (rules.cooldownDays > 0) {
    const last = Math.max(0, ...[...byUser, ...byDevice, ...byPhone].map((h) => Date.parse(h.createdAt)));
    if (last && now.getTime() - last < rules.cooldownDays * 86400_000) return { ok: false, reason: 'cooldown' };
  }
  if (who.ipHash) {
    const since = now.getTime() - 86400_000;
    if (history.filter((h) => h.ipHash === who.ipHash && Date.parse(h.createdAt) >= since).length >= rules.maxPerIpPerDay) return { ok: false, reason: 'ip_rate' };
  }
  return { ok: true };
}

export const TRIAL_DENIAL_TEXT: Record<TrialDenial, string> = {
  disabled: "Les essais gratuits ne sont pas disponibles pour le moment.",
  account_required: 'Créez un compte ou connectez-vous pour activer votre essai gratuit.',
  phone_required: 'Vérifiez votre numéro de téléphone pour activer votre essai gratuit.',
  already_subscribed: 'Vous avez déjà un abonnement actif.',
  user_limit: 'Vous avez déjà utilisé votre essai gratuit.',
  device_limit: 'Un essai gratuit a déjà été utilisé sur cet appareil.',
  phone_limit: 'Un essai gratuit a déjà été utilisé avec ce numéro.',
  cooldown: "Un nouvel essai n'est pas encore possible.",
  ip_rate: 'Trop de demandes depuis votre connexion. Réessayez plus tard.',
  in_progress: 'Votre essai est déjà en cours d\'activation.',
  global_rate: 'Beaucoup de demandes en ce moment. Réessayez dans quelques minutes.',
  panel_no_credits: 'Les essais gratuits sont momentanément indisponibles.',
};
