/**
 * CONTRAT D'UN PANEL IPTV. Chaque fournisseur (Xtream, XUI, panel maison…) implémente cette interface dans son propre
 * fichier ; le reste du backend ne connaît QUE ce contrat. Aucune implémentation réelle n'existe encore : elle sera écrite
 * d'après la documentation officielle du panel, jamais d'après des suppositions.
 */

/** Valeur sensible : ne s'affiche jamais (JSON, logs, erreurs, console). Seul `reveal()` lit la valeur, au dernier moment. */
export class Secret {
  readonly #v: string;
  constructor(value: string) { this.#v = value; }
  reveal(): string { return this.#v; }
  toString() { return '[REDACTED]'; }
  toJSON() { return '[REDACTED]'; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '[REDACTED]'; }
}

export type PanelErrorCode =
  | 'unreachable'           // la requête n'a CERTAINEMENT pas atteint le panel (DNS, connexion refusée) : réessai sans risque
  | 'outcome_unknown'       // requête partie, pas de réponse (délai, coupure) : l'action a peut-être eu lieu → JAMAIS de réessai automatique
  | 'insufficient_credits'  // solde revendeur insuffisant (essais indisponibles)
  | 'auth' | 'rejected' | 'rate_limited' | 'unsupported' | 'not_found' | 'invalid_response';

/** Erreur de panel : le message est TOUJOURS déjà expurgé (pas d'identifiant, pas d'URL avec mot de passe). */
export class PanelError extends Error {
  constructor(readonly code: PanelErrorCode, message: string, readonly retryable = false) { super(message); this.name = 'PanelError'; }
}

export interface PanelCapabilities {
  createTrial: boolean; extend: boolean; disable: boolean; accountStatus: boolean;
  listBouquets: boolean; listChannels: boolean;
  /** Le panel sait-il limiter les connexions simultanées d'un compte ? Sinon c'est Sportora qui les compte. */
  connectionLimit: boolean;
  /** Sait-il résoudre l'URL de lecture d'une chaîne ? (false tant que le format réel n'est pas vérifié) */
  playback: boolean;
}

export interface PanelHealth { ok: boolean; checkedAt: string; latencyMs: number | null; detail: string | null }

export interface PanelBouquet { id: string; name: string }
export interface PanelChannel {
  id: string; name: string; categoryId: string | null; categoryName: string | null; logoUrl: string | null;
  /** Bouquets du panel qui contiennent cette chaîne. */
  bouquetIds: string[];
}

export type PanelAccountStatus = 'active' | 'expired' | 'disabled' | 'unknown';

export interface PanelCredentials { username: Secret; password: Secret }

export interface PanelAccount {
  panelAccountId: string;
  status: PanelAccountStatus;
  expiresAt: string | null;
  maxConnections: number | null;
  bouquetIds: string[];
  /** Fournis UNIQUEMENT à la création ; chiffrés avant stockage, jamais renvoyés à un client. */
  credentials: PanelCredentials | null;
}

export interface TrialRequest {
  /** Clé d'idempotence = identifiant de l'essai Sportora : rejouer la même demande ne crée pas un 2e compte. */
  externalRef: string;
  durationMinutes: number;
  bouquetIds: string[];
  maxConnections: number;
}

/**
 * `tokenized` : l'URL ne contient aucun identifiant réutilisable (jeton court) → peut être transmise au lecteur.
 * `credentialed` : l'URL contient identifiant/mot de passe → ne doit JAMAIS quitter le serveur (flux relayé par le backend).
 */
/** Référence d'un compte chez le panel : certains panels exigent identifiant ET mot de passe pour toute opération. */
export interface AccountRef { panelAccountId: string; credentials: PanelCredentials }

/** Offre du panel (package) : sa durée et son coût sont fixés par le panel, pas par Sportora. */
export interface PanelPlan { id: string; name: string; credits: number | null; durationLabel: string; connections: number | null }
export interface PanelBalance { credits: number }
export interface TrialAvailability { available: boolean; reason: 'insufficient_credits' | 'unknown' | null; credits: number | null; minCredits: number | null }
/** Prolongation : par package (panels à offres) et/ou en minutes (panels à durée libre). */
export interface ExtendRequest { packageId?: string; additionalMinutes?: number }

export interface PlaybackResolved { url: Secret; protocol: 'hls' | 'ts' | 'dash'; exposure: 'tokenized' | 'credentialed'; expiresAt: string | null }

export interface IptvPanelAdapter {
  readonly code: string;
  readonly capabilities: PanelCapabilities;
  healthCheck(): Promise<PanelHealth>;
  listBouquets(): Promise<PanelBouquet[]>;
  listChannels(): Promise<PanelChannel[]>;
  /** Offres du panel (pour que l'admin choisisse l'offre d'essai). */
  listPlans?(): Promise<PanelPlan[]>;
  /** Solde du revendeur (crédits). */
  getBalance?(): Promise<PanelBalance>;
  /** Un essai est-il possible MAINTENANT (solde suffisant…) ? Appelé avant toute réservation. */
  trialAvailability?(): Promise<TrialAvailability>;
  /** Idempotent sur `externalRef` si le panel le permet ; sinon une coupure donne `outcome_unknown`. Jamais de succès fictif. */
  createTrial(req: TrialRequest): Promise<PanelAccount>;
  getAccount(ref: AccountRef): Promise<PanelAccount>;
  /** À n'appeler que si les règles commerciales l'autorisent (décidé par le service, pas par l'adaptateur). */
  extend(ref: AccountRef, req: ExtendRequest): Promise<PanelAccount>;
  /** Peut lever `unsupported` : voir `capabilities.disable`. */
  disable(ref: AccountRef): Promise<void>;
  resolvePlayback(account: AccountRef, channelId: string): Promise<PlaybackResolved>;
}

/** Registre multi-panels : un adaptateur par fournisseur, choisi par `panel.adapter` en base. */
export class PanelRegistry {
  private readonly factories = new Map<string, (config: Record<string, unknown>, secrets: Record<string, Secret>) => IptvPanelAdapter>();
  register(code: string, factory: (config: Record<string, unknown>, secrets: Record<string, Secret>) => IptvPanelAdapter) {
    if (this.factories.has(code)) throw new Error(`adaptateur déjà enregistré : ${code}`);
    this.factories.set(code, factory);
  }
  has(code: string) { return this.factories.has(code); }
  create(code: string, config: Record<string, unknown>, secrets: Record<string, Secret>): IptvPanelAdapter {
    const f = this.factories.get(code);
    if (!f) throw new PanelError('unsupported', `adaptateur IPTV inconnu : ${code}`);
    return f(config, secrets);
  }
}
