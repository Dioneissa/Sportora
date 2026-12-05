import { z } from 'zod';
import {
  PanelError, Secret, type AccountRef, type ExtendRequest, type IptvPanelAdapter, type PanelAccount, type PanelBalance, type PanelBouquet,
  type PanelCapabilities, type PanelChannel, type PanelHealth, type PanelPlan, type PlaybackResolved, type TrialAvailability, type TrialRequest,
} from '../adapter.js';
import { redact } from '../redact.js';

/**
 * Adaptateur du panel « elg-26 » (API revendeur v1.0, 21/06/2024), écrit d'après la documentation du panel ET des réponses réelles
 * observées le 5/12/2026 (packages, modèles, infos revendeur, refus de création pour solde insuffisant).
 *
 * VÉRIFIÉ (réponse réelle) : packages (`id,name,credits,duration,duration_in,connections`), modèles (`status,id,title`),
 *   infos revendeur (`status,username,credits,reseller_dns`), refus « You don't have enough credits… » (`status:false,message`).
 * NON VÉRIFIÉ (documentation seule, à valider avec une ligne de test) : réponse de création réussie (`username,password,url`),
 *   réponse de `user/info` (format de la date d'expiration inconnu), contenu de la playlist, format des URL de flux.
 * ABSENT du panel : désactivation d'un compte, liste de chaînes par API, idempotence de la création, HTTPS (ECONNRESET constaté).
 */
export interface Elg26Config {
  baseUrl: string;               // ex. http://api.elg-26.com  (le chemin /api/dev_api.php est ajouté)
  trialPackageId: string;        // package d'essai (ex. « 101 » EAGLE_24HOURS) : sa durée est celle du panel
  templateId?: string;           // modèle de liste (bouquet) attribué aux essais
  country?: string;              // 2 lettres ou ALL
  /** Solde minimal du revendeur exigé par le panel pour créer un essai (constaté : 60). */
  minTrialCredits: number;
  /** Nécessaire pour utiliser http:// en production : le panel ne répond pas en HTTPS, la clé circule en clair. */
  allowInsecureHttp?: boolean;
}

const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === '1');
const packageRow = z.object({ id: z.coerce.string(), name: z.string(), credits: z.coerce.number().nullable().catch(null), duration: z.coerce.string(), duration_in: z.string(), connections: z.coerce.number().nullable().catch(null) });
const templateRow = z.object({ id: z.coerce.string(), title: z.string(), status: bool.optional() });
const resellerRow = z.object({ status: bool.optional(), username: z.string().optional(), credits: z.coerce.number(), reseller_dns: z.string().optional() });
const createOk = z.object({ status: bool, message: z.string().optional(), username: z.string().min(1), password: z.string().min(1), url: z.string().optional() });
const failure = z.object({ status: z.literal(false), message: z.string().optional() });

const UNIT_MIN: Record<string, number> = { minutes: 1, hours: 60, days: 1440, months: 43200, years: 525600 };
export const planDurationMinutes = (p: PanelPlanRaw) => { const n = Number(p.duration); const u = UNIT_MIN[p.duration_in.toLowerCase()]; return Number.isFinite(n) && u ? n * u : null; };
type PanelPlanRaw = z.infer<typeof packageRow>;

/** Erreurs réseau où la requête n'a CERTAINEMENT pas atteint le panel (réessai sans risque). Tout le reste = issue inconnue. */
const CERTAIN = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH']);

export class Elg26Adapter implements IptvPanelAdapter {
  readonly code = 'elg26';
  readonly capabilities: PanelCapabilities = {
    createTrial: true, extend: true, accountStatus: true, listBouquets: true,
    disable: false,          // aucune action « désactiver » dans l'API
    listChannels: false,     // aucune liste de chaînes dans l'API (uniquement la playlist M3U d'un compte)
    connectionLimit: true,   // « connections » par package
    playback: false,         // format d'URL de flux non vérifié
  };
  private readonly key: Secret;
  private balanceCache: { at: number; credits: number } | null = null;

  constructor(private readonly cfg: Elg26Config, secrets: { apiKey: Secret }, private readonly fetchImpl: typeof fetch = fetch, private readonly now: () => number = Date.now) {
    if (!secrets.apiKey || secrets.apiKey.reveal().length < 4) throw new PanelError('auth', 'clé API du panel absente');
    this.key = secrets.apiKey;
    if (/^http:\/\//i.test(cfg.baseUrl) && process.env.NODE_ENV === 'production' && !cfg.allowInsecureHttp) {
      throw new PanelError('unsupported', 'panel en HTTP non chiffré refusé en production (allowInsecureHttp requis)');
    }
  }

  /** Appel GET. Le message d'erreur ne contient JAMAIS l'URL (clé, identifiants). */
  private async call(params: Record<string, string>, opts: { mutating: boolean }): Promise<unknown> {
    const q = new URLSearchParams({ ...params, api_key: this.key.reveal() });
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.cfg.baseUrl.replace(/\/$/, '')}/api/dev_api.php?${q}`, { signal: AbortSignal.timeout(20_000), redirect: 'manual' });
    } catch (e) {
      const code = String((e as { cause?: { code?: string } }).cause?.code ?? '');
      // Création/extension : sans réponse, on ne sait pas si l'action a eu lieu → issue inconnue. Lecture : toujours sans risque.
      if (!opts.mutating || CERTAIN.has(code)) throw new PanelError('unreachable', `panel injoignable${code ? ` (${code})` : ''}`, true);
      throw new PanelError('outcome_unknown', 'aucune réponse du panel : l\'action a peut-être été exécutée');
    }
    if (res.status === 401 || res.status === 403) throw new PanelError('auth', `panel : accès refusé (HTTP ${res.status})`);
    if (res.status === 429) throw new PanelError('rate_limited', 'panel : trop de requêtes', true);
    if (res.status >= 500) throw new PanelError(opts.mutating ? 'outcome_unknown' : 'unreachable', `panel : erreur serveur (HTTP ${res.status})`, !opts.mutating);
    if (res.status >= 300) throw new PanelError('invalid_response', `panel : réponse inattendue (HTTP ${res.status})`);
    const text = await res.text();
    try { return JSON.parse(text); } catch { throw new PanelError('invalid_response', 'panel : réponse non JSON'); }
  }

  async healthCheck(): Promise<PanelHealth> {
    const t0 = this.now();
    try { const b = await this.getBalance(true); return { ok: true, checkedAt: new Date().toISOString(), latencyMs: this.now() - t0, detail: `solde ${b.credits} crédits` }; }
    catch (e) { return { ok: false, checkedAt: new Date().toISOString(), latencyMs: null, detail: redact((e as Error).message) }; }
  }

  async getBalance(fresh = false): Promise<PanelBalance> {
    if (!fresh && this.balanceCache && this.now() - this.balanceCache.at < 5 * 60_000) return { credits: this.balanceCache.credits };
    const j = await this.call({ action: 'reseller', type: 'info' }, { mutating: false });
    const row = z.array(resellerRow).min(1).safeParse(j);
    const one = row.success ? row.data[0] : resellerRow.safeParse(j).success ? resellerRow.parse(j) : null;
    if (!one) throw new PanelError('invalid_response', 'panel : infos revendeur illisibles');
    this.balanceCache = { at: this.now(), credits: one.credits };
    return { credits: one.credits };
  }

  async trialAvailability(): Promise<TrialAvailability> {
    try {
      const { credits } = await this.getBalance();
      return credits >= this.cfg.minTrialCredits
        ? { available: true, reason: null, credits, minCredits: this.cfg.minTrialCredits }
        : { available: false, reason: 'insufficient_credits', credits, minCredits: this.cfg.minTrialCredits };
    } catch { return { available: false, reason: 'unknown', credits: null, minCredits: this.cfg.minTrialCredits }; }
  }

  private async rawPlans(): Promise<PanelPlanRaw[]> {
    const j = await this.call({ action: 'packages', type: 'list' }, { mutating: false });
    const rows = z.array(packageRow).safeParse(j);
    if (!rows.success) throw new PanelError('invalid_response', 'panel : liste des packages illisible');
    return rows.data;
  }

  async listPlans(): Promise<PanelPlan[]> {
    return (await this.rawPlans()).map((p) => ({ id: p.id, name: p.name, credits: p.credits, durationLabel: `${p.duration} ${p.duration_in}`, connections: p.connections }));
  }

  /** Ici, un « bouquet » = un modèle de liste (templates). */
  async listBouquets(): Promise<PanelBouquet[]> {
    const j = await this.call({ action: 'templates', type: 'list' }, { mutating: false });
    const rows = z.array(templateRow).safeParse(j);
    if (!rows.success) throw new PanelError('invalid_response', 'panel : liste des modèles illisible');
    return rows.data.filter((t) => t.status !== false).map((t) => ({ id: t.id, name: t.title }));
  }

  async listChannels(): Promise<PanelChannel[]> { throw new PanelError('unsupported', 'ce panel ne fournit pas de liste de chaînes par API'); }

  async createTrial(req: TrialRequest): Promise<PanelAccount> {
    // Garde-fou : jamais de création sans solde suffisant (le panel la refuserait de toute façon).
    const av = await this.trialAvailability();
    if (!av.available) throw new PanelError(av.reason === 'insufficient_credits' ? 'insufficient_credits' : 'unreachable', av.reason === 'insufficient_credits' ? `solde revendeur insuffisant (${av.credits}/${av.minCredits})` : 'solde revendeur indisponible');
    const plan = (await this.rawPlans()).find((p) => p.id === this.cfg.trialPackageId);
    if (!plan) throw new PanelError('rejected', `package d'essai ${this.cfg.trialPackageId} introuvable chez le panel`);
    const params: Record<string, string> = { action: 'user', type: 'create', package_id: this.cfg.trialPackageId, note: `sportora:${req.externalRef}` };
    if (this.cfg.templateId) params.template_id = this.cfg.templateId;
    if (this.cfg.country) params.country = this.cfg.country;
    const j = await this.call(params, { mutating: true });
    const ok = createOk.safeParse(j);
    if (!ok.success || !ok.data.status) {
      const f = failure.safeParse(j);
      if (f.success && /credit/i.test(f.data.message ?? '')) { this.balanceCache = null; throw new PanelError('insufficient_credits', 'solde revendeur insuffisant (refus du panel)'); }
      if (f.success) throw new PanelError('rejected', `refus du panel : ${redact(f.data.message ?? 'sans motif')}`);
      throw new PanelError('invalid_response', 'panel : réponse de création inattendue');
    }
    this.balanceCache = null;
    // L'API ne renvoie PAS la date d'expiration : on la déduit de la durée du package (estimation, à confirmer par `getAccount` une fois son format vérifié).
    const mins = planDurationMinutes(plan);
    return {
      panelAccountId: ok.data.username, status: 'active', expiresAt: mins ? new Date(this.now() + mins * 60_000).toISOString() : null,
      maxConnections: plan.connections ?? req.maxConnections, bouquetIds: this.cfg.templateId ? [this.cfg.templateId] : [],
      credentials: { username: new Secret(ok.data.username), password: new Secret(ok.data.password) },
    };
  }

  async getAccount(ref: AccountRef): Promise<PanelAccount> {
    const j = await this.call({ action: 'user', type: 'info', username: ref.credentials.username.reveal(), password: ref.credentials.password.reveal() }, { mutating: false });
    const f = failure.safeParse(j);
    if (f.success) throw new PanelError('not_found', 'compte introuvable chez le panel');
    // Format de la réponse non vérifié : on ne déduit ni statut ni expiration d'un champ deviné.
    return { panelAccountId: ref.panelAccountId, status: 'unknown', expiresAt: null, maxConnections: null, bouquetIds: [], credentials: null };
  }

  async extend(ref: AccountRef, req: ExtendRequest): Promise<PanelAccount> {
    if (!req.packageId) throw new PanelError('unsupported', 'ce panel prolonge par package (packageId requis)');
    const j = await this.call({ action: 'user', type: 'extend', username: ref.credentials.username.reveal(), password: ref.credentials.password.reveal(), package_id: req.packageId }, { mutating: true });
    const f = failure.safeParse(j);
    if (f.success) {
      this.balanceCache = null;
      throw new PanelError(/credit/i.test(f.data.message ?? '') ? 'insufficient_credits' : 'rejected', `refus du panel : ${redact(f.data.message ?? 'sans motif')}`);
    }
    // Format de la réponse de succès non vérifié : sans « status:true » explicite, on ne conclut pas à un succès.
    if (!(j && typeof j === 'object' && bool.safeParse((j as { status?: unknown }).status).data === true)) throw new PanelError('outcome_unknown', 'réponse de prolongation ambiguë : résultat inconnu');
    this.balanceCache = null;
    return { panelAccountId: ref.panelAccountId, status: 'unknown', expiresAt: null, maxConnections: null, bouquetIds: [], credentials: null };
  }

  async disable(): Promise<void> { throw new PanelError('unsupported', 'ce panel ne permet pas de désactiver un compte (expiration par durée du package)'); }

  async resolvePlayback(_a: AccountRef, _c: string): Promise<PlaybackResolved> {
    throw new PanelError('unsupported', "format des URL de lecture non vérifié : à valider avec une ligne de test");
  }
}
