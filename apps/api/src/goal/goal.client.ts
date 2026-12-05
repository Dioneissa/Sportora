import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { QuotaLedger, type Priority } from './quota.js';

const BASE = 'https://api.goal-api.com/v1';

export class GoalUnavailable extends Error {
  constructor(readonly reason: 'no_key' | 'quota' | 'rate_limited' | 'unauthorized' | 'network' | 'http', message: string, readonly status?: number) { super(message); }
}

export interface GoalResponse<T = unknown> { status: number; body: T; fromCache: boolean }

/**
 * Point d'accès UNIQUE à GOAL API. La clé n'est lue que dans l'environnement du serveur, jamais journalisée,
 * jamais renvoyée. Tout appel passe par : cache mémoire → déduplication des appels simultanés → quota → HTTP.
 * Les 404 sont renvoyés tels quels (« pas de donnée ») ; ils coûtent aussi du quota, donc sont mis en cache.
 */
@Injectable()
export class GoalClient {
  private readonly log = new Logger('GOAL');
  readonly ledger = new QuotaLedger(Number(process.env.GOAL_DAILY_QUOTA) || 1000);
  private readonly cache = new Map<string, { at: number; ttl: number; res: GoalResponse }>();
  private readonly inflight = new Map<string, Promise<GoalResponse>>();
  private authFailed = false;
  private loaded = false;
  private lastPersist = 0;
  stats = { calls: 0, cacheHits: 0, refusedByQuota: 0, errors: 0, lastError: null as string | null };

  constructor(private readonly db: SupabaseService) {}

  enabled() { return !!process.env.GOAL_API_KEY && !this.authFailed && (process.env.GOAL_ENABLED ?? 'on').toLowerCase() !== 'off'; }
  private key() { return process.env.GOAL_API_KEY ?? ''; }

  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const { data } = await this.db.admin.from('provider_quota_usage').select('day,used,remaining').eq('provider', 'goal').eq('day', this.ledger.day).maybeSingle();
      if (data) this.ledger.restore({ day: data.day as string, used: data.used as number, remaining: (data.remaining as number | null) ?? null });
    } catch { /* base indisponible : on repart du compteur mémoire (prudence : les plafonds s'appliquent quand même) */ }
  }

  private async persist(force = false) {
    if (!force && Date.now() - this.lastPersist < 15_000) return;
    this.lastPersist = Date.now();
    const s = this.ledger.snapshot();
    try {
      await this.db.admin.from('provider_quota_usage').upsert(
        { provider: 'goal', day: s.day, used: s.used, remaining: s.remaining, quota: s.quota, updated_at: new Date().toISOString() },
        { onConflict: 'provider,day' });
    } catch { /* non bloquant */ }
  }

  /** Flush à l'arrêt / en fin de cycle. */
  flush() { return this.persist(true); }

  async get<T = unknown>(path: string, opts: { priority?: Priority; ttlMs?: number } = {}): Promise<GoalResponse<T>> {
    if (!this.key()) throw new GoalUnavailable('no_key', 'GOAL_API_KEY non configurée');
    if (this.authFailed) throw new GoalUnavailable('unauthorized', 'Clé GOAL refusée (401)');
    const ttl = opts.ttlMs ?? 60_000;
    const hit = this.cache.get(path);
    if (hit && Date.now() - hit.at < hit.ttl) { this.stats.cacheHits++; return { ...(hit.res as GoalResponse<T>), fromCache: true }; }
    const cur = this.inflight.get(path);
    if (cur) return (await cur) as GoalResponse<T>;
    const p = this.fetchOnce(path, opts.priority ?? 'normal', ttl).finally(() => this.inflight.delete(path));
    this.inflight.set(path, p);
    return (await p) as GoalResponse<T>;
  }

  private async fetchOnce(path: string, priority: Priority, ttl: number): Promise<GoalResponse> {
    await this.load();
    if (!this.ledger.reserve(priority)) {
      this.stats.refusedByQuota++;
      throw new GoalUnavailable('quota', `Quota GOAL protégé (reste ${this.ledger.remaining}, priorité ${priority})`);
    }
    this.stats.calls++;
    let r: Response;
    try {
      r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${this.key()}`, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      this.stats.errors++; this.stats.lastError = (e as Error).message;
      throw new GoalUnavailable('network', `GOAL injoignable : ${(e as Error).message}`);
    }
    const rem = Number(r.headers.get('x-ratelimit-remaining'));
    this.ledger.reconcile(r.headers.get('x-ratelimit-remaining') === null ? null : rem);
    void this.persist();
    if (r.status === 401 || r.status === 403) {
      this.authFailed = true; this.stats.lastError = `HTTP ${r.status}`;
      this.log.error(`GOAL a refusé la clé (HTTP ${r.status}) : appels suspendus jusqu'au redémarrage`);
      throw new GoalUnavailable('unauthorized', `Clé GOAL refusée (${r.status})`, r.status);
    }
    if (r.status === 429) {
      const ra = Number(r.headers.get('retry-after'));
      this.ledger.block(Number.isFinite(ra) && ra > 0 ? ra * 1000 : null);
      this.stats.lastError = 'HTTP 429';
      void this.persist(true);
      throw new GoalUnavailable('rate_limited', 'Quota GOAL atteint (429)', 429);
    }
    let body: unknown = null;
    if (r.status !== 204) { try { body = await r.json(); } catch { body = null; } }
    if (r.status >= 500) { this.stats.errors++; this.stats.lastError = `HTTP ${r.status}`; throw new GoalUnavailable('http', `GOAL HTTP ${r.status}`, r.status); }
    const res: GoalResponse = { status: r.status, body, fromCache: false };
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(path, { at: Date.now(), ttl, res });
    return res;
  }

  /** Jeton WebSocket (compte 1 requête). */
  async wsToken(): Promise<string | null> {
    if (!this.key() || this.authFailed) return null;
    await this.load();
    if (!this.ledger.reserve('critical')) return null;
    this.stats.calls++;
    const r = await fetch(`${BASE}/ws/token`, { method: 'POST', headers: { Authorization: `Bearer ${this.key()}` }, signal: AbortSignal.timeout(15_000) });
    const rem = r.headers.get('x-ratelimit-remaining');
    this.ledger.reconcile(rem === null ? null : Number(rem));
    if (!r.ok) return null;
    const j = (await r.json().catch(() => null)) as { data?: { token?: string } } | null;
    return j?.data?.token ?? null;
  }

  status() {
    return { enabled: this.enabled(), keyConfigured: !!this.key(), authFailed: this.authFailed, ...this.ledger.snapshot(), stats: this.stats };
  }
}
