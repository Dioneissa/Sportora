/**
 * Profil de source : exigences HTTP DOCUMENTÉES d'un fournisseur (User-Agent, Referer, en-têtes, limite de connexions).
 * Stocké chiffré avec les identifiants de la connexion (jamais en clair, jamais renvoyé par une API d'administration).
 * Ne sert qu'à se présenter comme le fournisseur le demande : aucun contournement d'un contrôle d'accès, d'un DRM ou d'une limite.
 */
export interface SourceProfile {
  userAgent?: string;
  referer?: string;
  /** En-têtes fixes (ex. Origin, Accept-Language, Authorization, Cookie fournis par le fournisseur). */
  headers?: Record<string, string>;
  /** Origines CDN explicitement autorisées à recevoir ce profil fournisseur. Exactes (schéma + hôte + port), jamais des motifs. */
  allowedOrigins?: string[];
  /** Requêtes simultanées vers le fournisseur pour cette connexion (1–20). Absent = pas de limite. */
  maxConcurrent?: number;
}

export const DEFAULT_USER_AGENT = 'VLC/3.0.20 LibVLC/3.0.20';
const FORBIDDEN = /^(host|content-length|transfer-encoding|connection|upgrade|te|trailer|expect|keep-alive|proxy-.*|sec-.*|x-forwarded-.*|forwarded|range|accept-encoding)$/i;
const NAME = /^[A-Za-z0-9-]{1,40}$/;
const CTRL = /[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export class ProfileError extends Error {}

const clean = (s: string, max: number, what: string): string => {
  const v = s.trim();
  if (!v) throw new ProfileError(`${what} vide`);
  if (v.length > max) throw new ProfileError(`${what} trop long`);
  if (CTRL.test(v)) throw new ProfileError(`${what} : caractères interdits`);
  return v;
};

/** Valide une saisie (administrateur ou M3U). Lève ProfileError ; retourne null si rien d'utile n'est renseigné. */
export function sanitizeProfile(input: unknown): SourceProfile | null {
  if (input === null || input === undefined) return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new ProfileError('profil invalide');
  const o = input as Record<string, unknown>;
  const out: SourceProfile = {};
  if (typeof o.userAgent === 'string' && o.userAgent.trim()) out.userAgent = clean(o.userAgent, 200, 'User-Agent');
  if (typeof o.referer === 'string' && o.referer.trim()) {
    const r = clean(o.referer, 500, 'Referer');
    let u: URL; try { u = new URL(r); } catch { throw new ProfileError('Referer : adresse invalide'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ProfileError('Referer : http(s) seulement');
    out.referer = r;
  }
  if (o.headers !== undefined && o.headers !== null) {
    if (typeof o.headers !== 'object' || Array.isArray(o.headers)) throw new ProfileError('en-têtes invalides');
    const h: Record<string, string> = {};
    const entries = Object.entries(o.headers as Record<string, unknown>);
    if (entries.length > 10) throw new ProfileError('10 en-têtes au maximum');
    for (const [k, v] of entries) {
      if (!NAME.test(k)) throw new ProfileError(`en-tête « ${k.slice(0, 20)} » : nom invalide`);
      if (FORBIDDEN.test(k)) throw new ProfileError(`en-tête « ${k} » : non modifiable`);
      if (/^user-agent$/i.test(k) || /^referer$/i.test(k)) continue; // champs dédiés
      if (typeof v !== 'string') throw new ProfileError(`en-tête « ${k} » : valeur invalide`);
      h[k] = clean(v, 1000, `en-tête ${k}`);
    }
    if (Object.keys(h).length) out.headers = h;
  }
  if (o.allowedOrigins !== undefined && o.allowedOrigins !== null) {
    if (!Array.isArray(o.allowedOrigins) || o.allowedOrigins.length > 10) throw new ProfileError('10 origines autorisées au maximum');
    const origins = new Set<string>();
    for (const raw of o.allowedOrigins) {
      if (typeof raw !== 'string') throw new ProfileError('origine autorisée invalide');
      const value = clean(raw, 300, 'origine autorisée');
      let u: URL; try { u = new URL(value); } catch { throw new ProfileError('origine autorisée : adresse invalide'); }
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
        throw new ProfileError('origine autorisée : une origine http(s) exacte est requise');
      }
      origins.add(u.origin);
    }
    if (origins.size) out.allowedOrigins = [...origins];
  }
  if (o.maxConcurrent !== undefined && o.maxConcurrent !== null && o.maxConcurrent !== '') {
    const n = Number(o.maxConcurrent);
    if (!Number.isInteger(n) || n < 1 || n > 20) throw new ProfileError('limite de requêtes simultanées : entier de 1 à 20');
    out.maxConcurrent = n;
  }
  return Object.keys(out).length ? out : null;
}

/** Le plus précis l'emporte (option propre à une chaîne > profil de la connexion). */
export function mergeProfiles(base?: SourceProfile | null, over?: SourceProfile | null): SourceProfile | null {
  if (!base && !over) return null;
  const m: SourceProfile = { ...base, ...over };
  if (base?.headers || over?.headers) m.headers = { ...base?.headers, ...over?.headers };
  return m;
}

/** En-têtes vers l'origine initiale ou un CDN explicitement autorisé dans le profil chiffré. */
export function headersFor(profile: SourceProfile | null | undefined, url: string, origin: string, range?: string): Record<string, string> {
  let targetOrigin = ''; try { targetOrigin = new URL(url).origin; } catch { /* URL illisible : profil non autorisé */ }
  let authorized = targetOrigin === origin;
  if (!authorized && targetOrigin) authorized = profile?.allowedOrigins?.includes(targetOrigin) ?? false;
  const h: Record<string, string> = { 'User-Agent': authorized ? profile?.userAgent ?? DEFAULT_USER_AGENT : DEFAULT_USER_AGENT };
  if (authorized && profile?.referer) h.Referer = profile.referer;
  if (authorized) Object.assign(h, profile?.headers);
  if (range) h.Range = range;
  return h;
}

/** Ce que l'application a le droit de recevoir en lecture directe : User-Agent et Referer seulement (jamais Cookie/Authorization). */
export function publicHeaders(profile: SourceProfile | null | undefined): Record<string, string> {
  const h: Record<string, string> = {};
  if (profile?.userAgent) h['User-Agent'] = profile.userAgent;
  if (profile?.referer) h.Referer = profile.referer;
  return h;
}

/** Limite de requêtes simultanées par clé (connexion). Attente bornée : au-delà, la requête part quand même plutôt que de bloquer la lecture. */
export class Limiter {
  private readonly active = new Map<string, number>();
  private readonly waiters = new Map<string, (() => void)[]>();
  constructor(private readonly maxWaitMs = 10_000) {}

  async run<T>(key: string, max: number | undefined, fn: () => Promise<T>): Promise<T> {
    if (!max) return fn();
    if ((this.active.get(key) ?? 0) >= max) {
      await new Promise<void>((resolve) => {
        const q = this.waiters.get(key) ?? []; this.waiters.set(key, q);
        const t = setTimeout(() => { const i = q.indexOf(go); if (i >= 0) q.splice(i, 1); resolve(); }, this.maxWaitMs);
        const go = () => { clearTimeout(t); resolve(); };
        q.push(go);
      });
    }
    this.active.set(key, (this.active.get(key) ?? 0) + 1);
    try { return await fn(); }
    finally {
      const n = (this.active.get(key) ?? 1) - 1;
      if (n <= 0) this.active.delete(key); else this.active.set(key, n);
      this.waiters.get(key)?.shift()?.();
    }
  }
}
