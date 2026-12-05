import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { GoalClient } from './goal.client.js';
import { GoalSyncService } from './goal-sync.service.js';
import { MAX_LIVE, parseMatchUpdate, pickLive, wsStatus, type LiveCandidate } from './live-selection.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * UNE seule connexion WebSocket GOAL pour toute l'application. Les utilisateurs ne se connectent jamais à GOAL :
 * les mises à jour sont écrites dans la table `matches`, que l'API Sportora redistribue (cache 5 s).
 * La connexion n'est ouverte que s'il y a des matchs à suivre (le jeton coûte 1 requête), et se ferme sinon.
 */
@Injectable()
export class GoalLiveService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('GoalLive');
  private ws: WebSocket | null = null;
  private timer?: NodeJS.Timeout;
  private subscribed = new Set<string>();           // apiId abonnés
  private apiToMatch = new Map<string, string>();   // apiId → matches.id
  private authed = false;
  private connecting = false;
  private backoff = 5_000;
  private nextTry = 0;
  private idleSince: number | null = null;
  info = { connected: false, subscriptions: 0, lastMessageAt: null as string | null, messages: 0, updatesWritten: 0, types: {} as Record<string, number>, lastError: null as string | null };

  constructor(private readonly db: SupabaseService, private readonly goal: GoalClient, sync: GoalSyncService) {
    sync.wsConnected = () => this.authed;
  }

  onModuleInit() {
    if ((process.env.GOAL_LIVE ?? 'on').toLowerCase() === 'off' || !this.goal.enabled()) return;
    this.timer = setInterval(() => void this.tick(), 30_000); this.timer.unref();
    setTimeout(() => void this.tick(), 12_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); this.close(); }

  private close() { try { this.ws?.close(); } catch { /* déjà fermé */ } this.ws = null; this.authed = false; this.info.connected = false; }

  /** Candidats : matchs GOAL en cours ou commençant dans l'heure, dans une compétition suivie. */
  async candidates(): Promise<LiveCandidate[]> {
    const now = Date.now();
    const { data, error } = await this.db.admin.from('matches')
      .select('id,starts_at,status,track_boost,stats,home_team_id,away_team_id,competition_id,competitions!inner(tracked,track_priority)')
      .not('stats->>goalApiId', 'is', null).eq('competitions.tracked', true)
      .or(`status.eq.live,and(status.eq.scheduled,starts_at.gte.${new Date(now - 10 * 60_000).toISOString()},starts_at.lte.${new Date(now + 3600_000).toISOString()})`)
      .limit(200);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const refs = [...new Set(rows.flatMap((r) => [r.home_team_id, r.away_team_id, r.competition_id].filter(Boolean) as string[]))];
    const followers = new Map<string, number>();
    if (refs.length) {
      const { data: favs } = await this.db.admin.from('favorites').select('ref_id').in('ref_id', refs).limit(5000);
      for (const f of favs ?? []) followers.set(f.ref_id as string, (followers.get(f.ref_id as string) ?? 0) + 1);
    }
    return rows.map((r) => ({
      matchId: r.id as string, apiId: String((r.stats as Obj).goalApiId), live: r.status === 'live', startsAt: Date.parse(r.starts_at as string),
      compPriority: ((r.competitions as unknown as Obj)?.track_priority as number) ?? 0, boost: (r.track_boost as number) ?? 0,
      followers: (followers.get(r.home_team_id as string) ?? 0) + (followers.get(r.away_team_id as string) ?? 0) + (followers.get(r.competition_id as string) ?? 0),
    }));
  }

  private async tick() {
    try {
      const wanted = pickLive(await this.candidates());
      if (wanted.length === 0) {
        this.idleSince ??= Date.now();
        if (this.ws && Date.now() - this.idleSince > 10 * 60_000) { this.log.log('plus aucun match à suivre : WebSocket fermé'); this.close(); }
        return;
      }
      this.idleSince = null;
      this.apiToMatch = new Map(wanted.map((w) => [w.apiId, w.matchId]));
      if (!this.ws) { await this.connect(); return; }
      if (this.authed) this.syncSubscriptions(wanted.map((w) => w.apiId));
    } catch (e) { this.info.lastError = (e as Error).message; this.log.warn(`live: ${(e as Error).message}`); }
  }

  private syncSubscriptions(want: string[]) {
    const ws = this.ws; if (!ws || ws.readyState !== 1) return;
    const target = new Set(want.slice(0, MAX_LIVE));
    for (const id of [...this.subscribed]) if (!target.has(id)) { ws.send(JSON.stringify({ type: 'unsubscribe', resource: 'match', matchId: id })); this.subscribed.delete(id); }
    for (const id of target) if (!this.subscribed.has(id) && this.subscribed.size < MAX_LIVE) { ws.send(JSON.stringify({ type: 'subscribe', resource: 'match', matchId: id })); this.subscribed.add(id); }
    this.info.subscriptions = this.subscribed.size;
  }

  private async connect() {
    if (this.connecting || Date.now() < this.nextTry) return;
    this.connecting = true;
    try {
      const token = await this.goal.wsToken();
      if (!token) { this.nextTry = Date.now() + 5 * 60_000; this.info.lastError = 'jeton WebSocket indisponible (quota ou clé)'; return; }
      const ws = new WebSocket(`wss://api.goal-api.com/ws?wsToken=${token}`);
      this.ws = ws; this.subscribed.clear();
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
      ws.onmessage = (e) => void this.onMessage(String(e.data));
      ws.onerror = () => { this.info.lastError = 'erreur WebSocket'; };
      ws.onclose = (e) => {
        this.log.warn(`WebSocket fermé (${e.code})`);
        this.ws = null; this.authed = false; this.info.connected = false; this.subscribed.clear(); this.info.subscriptions = 0;
        this.nextTry = Date.now() + this.backoff; this.backoff = Math.min(this.backoff * 2, 5 * 60_000);
      };
    } catch (e) { this.info.lastError = (e as Error).message; this.nextTry = Date.now() + this.backoff; this.backoff = Math.min(this.backoff * 2, 5 * 60_000); }
    finally { this.connecting = false; }
  }

  private async onMessage(raw: string) {
    let msg: Obj; try { msg = JSON.parse(raw); } catch { return; }
    this.info.messages++; this.info.lastMessageAt = new Date().toISOString();
    const t = String(msg.type ?? '?'); this.info.types[t] = (this.info.types[t] ?? 0) + 1;
    if (t === 'auth_success') {
      this.authed = true; this.info.connected = true; this.backoff = 5_000;
      this.syncSubscriptions([...this.apiToMatch.keys()]);
      return;
    }
    if (t !== 'match_update') return;
    const u = parseMatchUpdate(msg); if (!u) return;
    const id = this.apiToMatch.get(u.apiId); if (!id) return;
    const patch: Obj = { updated_at: new Date().toISOString() };
    if (u.home !== undefined && u.away !== undefined) { patch.home_score = u.home; patch.away_score = u.away; }
    if (u.status) {
      const st = wsStatus(u.status);
      if (st) patch.status = st;
    }
    if (u.minute || u.period) {
      const { data: cur } = await this.db.admin.from('matches').select('stats').eq('id', id).single();
      const stats = { ...(cur?.stats as Obj) };
      if (u.minute) stats.clock = /^\d/.test(u.minute) ? `${u.minute}'` : u.minute;
      patch.stats = stats;
    }
    const r = await this.db.admin.from('matches').update(patch).eq('id', id);
    if (r.error) this.info.lastError = r.error.message; else this.info.updatesWritten++;
  }
}
