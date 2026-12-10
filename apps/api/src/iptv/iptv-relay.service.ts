import { Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccessService } from '../access/access.service.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import type { PlanTier } from '../streaming/rights.js';
import { evaluateChannel, type ChannelAccess, type ChannelRow, type RightRow, type SourceRow } from './channel-access.js';
import { redact } from './redact.js';
import { signPlayback, verifyPlayback, type PlaybackClaims } from './playback-token.js';
import { assertPublicHttpUrl, liveUrl, relayConfigFromEnv, type RelayConfig } from './relay.js';
import { headersFor, Limiter, type SourceProfile } from './source-profile.js';

/** Chaîne telle que lue en base, côté serveur uniquement (les URL de sources ne sortent jamais). */
export interface ChannelFull extends ChannelRow {
  external_id: string; logo_url: string | null; country: string | null; languages: string[]; category: string | null; description: string | null;
}
export const CHANNEL_SELECT = 'id,name,external_id,is_active,is_demo,requires_plan,logo_url,country,languages,category,description,'
  + 'sources:channel_sources(id,kind,protocol,priority,is_active,requires_plan,drm_scheme,url),'
  + 'rights:iptv_channel_rights(source_id,allowed_countries,blocked_countries,valid_from,valid_until,license_reference)';

/** Lecture d'un contenu d'une connexion IPTV d'appareil : URL amont (jamais exposée), identifiants à surveiller, segments directs autorisés ou non. */
export interface ConnectionPlayback { url: string; secrets: string[]; direct: boolean; profile?: SourceProfile | null; key?: string }
export type ConnectionResolver = (claims: PlaybackClaims) => Promise<ConnectionPlayback | null>;

const MAX_HOPS = 4;
const UPSTREAM_TIMEOUT_MS = 15_000;
const RECHECK_MS = 30_000;

/**
 * Relais de lecture. Les droits sont évalués par `evaluateChannel` (même moteur que les autres flux) : une chaîne sans licence
 * valide n'est ni proposée ni relayée. Les identifiants de ligne et les URL de sources ne quittent jamais ce service.
 */
@Injectable()
export class IptvRelayService {
  private readonly log = new Logger('IptvRelay');
  readonly cfg: RelayConfig | null;
  private readonly allowPrivate: boolean;
  readonly allowDemo: boolean;
  private readonly recheck = new Map<string, { at: number; url: string | null }>();
  /** Base amont finale d'un MPD, conservée côté serveur pour résoudre ses URI relatives sans exposer son URL. */
  private readonly dashManifests = new Map<string, { url: string; expiresAt: number }>();
  private warned = false;
  private connResolver?: ConnectionResolver;
  /** Délai de revérification de l'accès d'un appareil (activation, durée, suspension) : court, car c'est lui qui coupe l'accès à l'expiration. */
  connRecheckMs = 5_000;
  private readonly connCache = new Map<string, { at: number; v: ConnectionPlayback | null }>();
  private readonly limiter = new Limiter();

  constructor(private readonly db: SupabaseService, @Optional() private readonly accessSvc?: AccessService) {
    try { this.cfg = relayConfigFromEnv(); } catch (e) { this.cfg = null; this.log.error(`Configuration IPTV invalide : ${(e as Error).message}`); }
    const dev = process.env.NODE_ENV !== 'production';
    this.allowPrivate = process.env.IPTV_ALLOW_PRIVATE_UPSTREAM === 'on' && dev; // tests locaux uniquement
    this.allowDemo = process.env.ALLOW_DEMO_CHANNELS === 'on' && dev;            // jamais en production
    this.log.log(this.cfg ? `Relais IPTV actif (${this.cfg.line ? 'panel + URL' : 'URL seules'})` : 'Relais IPTV inactif (configuration absente) : aucune chaîne relayée');
  }

  get enabled() { return this.cfg !== null; }
  rememberDashManifest(sid: string, url: string) {
    const ttl = this.cfg?.ttlSeconds ?? 7200;
    const now = Date.now();
    for (const [key, value] of this.dashManifests) if (value.expiresAt <= now) this.dashManifests.delete(key);
    while (this.dashManifests.size >= 5000) this.dashManifests.delete(this.dashManifests.keys().next().value!);
    this.dashManifests.set(sid, { url, expiresAt: now + ttl * 1000 });
  }
  dashManifestUrl(sid: string) {
    const item = this.dashManifests.get(sid);
    if (!item) return null;
    if (item.expiresAt <= Date.now()) { this.dashManifests.delete(sid); return null; }
    return item.url;
  }
  warnOnce(msg: string) { if (!this.warned) { this.warned = true; this.log.warn(`Lecture IPTV impossible (migrations 0007/0008 appliquées ?) : ${redact(msg)}`); } }

  /** Une source ne peut être relayée que si sa mécanique existe : panel ⇒ ligne configurée ; url ⇒ relais actif. */
  private relayable(s: SourceRow) { return this.enabled && (s.kind === 'url' || !!this.cfg!.line); }

  /** Évaluation d'une chaîne pour un visiteur ; les sources non relayables sont écartées. */
  access(ch: ChannelRow, country: string | null, tier: PlanTier, now = new Date()): ChannelAccess {
    const a = evaluateChannel(ch, country, tier, now, this.allowDemo);
    if (a.state !== 'available') return a;
    const sources = a.sources.filter((s) => this.relayable(s));
    if (sources.length === 0 && a.external.length === 0) return { state: 'denied', reason: 'no_source' };
    return { ...a, sources };
  }

  async loadChannel(id: string): Promise<ChannelFull | null> {
    const { data, error } = await this.db.admin.from('iptv_channels').select(CHANNEL_SELECT).eq('id', id).maybeSingle();
    if (error) { this.warnOnce(error.message); return null; }
    return data ? this.shape(data as never) : null;
  }

  shape(row: ChannelFull & { sources?: SourceRow[]; rights?: RightRow[] }): ChannelFull {
    return { ...row, sources: row.sources ?? [], rights: row.rights ?? [], languages: row.languages ?? [] };
  }

  /** URL de lecture Sportora (jeton signé, durée limitée). L'URL amont n'apparaît jamais. */
  playbackUrl(origin: string, userId: string, channelId: string, sourceId: string, country: string | null, protocol: 'hls' | 'dash' | 'external_link' = 'hls'): string {
    const claims: PlaybackClaims = { sub: userId, ch: channelId, src: sourceId, sid: randomUUID(), exp: Math.floor(Date.now() / 1000) + this.cfg!.ttlSeconds, cc: country };
    return `${origin}/v1/iptv/play/${signPlayback(claims, this.cfg!.hmacSecret)}/${protocol === 'dash' ? 'index.mpd' : 'index.m3u8'}`;
  }

  verify(token: string) { return this.cfg ? verifyPlayback(token, this.cfg.hmacSecret) : ({ ok: false, reason: 'malformed' } as const); }

  registerConnectionResolver(r: ConnectionResolver) { this.connResolver = r; }
  get allowCleartextDirect() { return process.env.IPTV_DIRECT_CLEARTEXT === 'on'; }

  /** Émet un jeton de lecture signé (durée limitée). */
  mintToken(c: Omit<PlaybackClaims, 'sid' | 'exp'>, ttlSeconds?: number): string {
    return signPlayback({ ...c, sid: randomUUID(), exp: Math.floor(Date.now() / 1000) + (ttlSeconds ?? this.cfg!.ttlSeconds) }, this.cfg!.hmacSecret);
  }

  /** Contexte de lecture d'une connexion d'appareil (cache 30 s) : activation, durée et suspension sont revérifiées à chaque rafraîchissement. */
  async contextFor(claims: PlaybackClaims): Promise<ConnectionPlayback | null> {
    if (!claims.cn || !this.connResolver) return null;
    const key = `${claims.sub}:${claims.cn}:${claims.it}:${claims.cc ?? ''}`;
    const hit = this.connCache.get(key);
    if (hit && Date.now() - hit.at < this.connRecheckMs) return hit.v;
    const v = await this.connResolver(claims);
    if (this.connCache.size > 2000) this.connCache.clear();
    this.connCache.set(key, { at: Date.now(), v });
    return v;
  }

  /** Les droits ont pu être retirés depuis l'émission du jeton : revérification (cache 30 s) à chaque lecture de playlist. */
  async resolve(claims: PlaybackClaims): Promise<string | null> {
    if (claims.cn) return (await this.contextFor(claims))?.url ?? null;
    const key = `${claims.sub}:${claims.ch}:${claims.src ?? ''}:${claims.cc ?? ''}`;
    const hit = this.recheck.get(key);
    if (hit && Date.now() - hit.at < RECHECK_MS) return hit.url;
    const ch = await this.loadChannel(claims.ch);
    let url: string | null = null;
    if (ch) {
      // Abonnement / essai / suspension revérifiés À CHAQUE rafraîchissement : un compte expiré ne lit plus, même avec un jeton encore valide.
      let tier: PlanTier = 'free';
      let ids: string[] | null = null;
      let blocked = false;
      if (claims.sub !== 'anon' && this.accessSvc) {
        const e = await this.accessSvc.resolve(claims.sub);
        blocked = e.suspended;
        if (e.entitled) { tier = 'yearly'; ids = e.channelIds; }
      }
      const eff: PlanTier = tier === 'free' ? 'free' : (!ids || ids.includes(ch.id) ? tier : 'free');
      const a = blocked ? ({ state: 'denied', reason: 'inactive' } as ChannelAccess) : this.access(ch, claims.cc ?? null, eff);
      const src = a.state === 'available' ? a.sources.find((s) => !claims.src || s.id === claims.src) : undefined;
      if (src) url = src.kind === 'panel' ? (this.cfg!.line ? liveUrl(this.cfg!.line, ch.external_id) : null) : (src.url ?? null);
    }
    this.recheck.set(key, { at: Date.now(), url });
    return url;
  }

  encryptUpstream(url: string, sid: string) { return this.cfg!.box.encrypt(url, sid); }
  decryptUpstream(blob: string, sid: string) { return this.cfg!.box.decrypt(blob, sid); }

  /** Requête amont avec redirections suivies à la main (chaque saut est contrôlé). */
  async fetchUpstream(url: string, range?: string, opts?: { profile?: SourceProfile | null; key?: string; sourceOrigin?: string }): Promise<{ res: Response; finalUrl: string }> {
    const profile = opts?.profile ?? null;
    // Limite de simultanéité (facultative) : s'applique jusqu'à la réception des en-têtes, donc à la rafale playlist + sous-playlist + segments.
    return this.limiter.run(opts?.key ?? '', profile?.maxConcurrent, async () => {
      let cur = url;
      let origin = opts?.sourceOrigin ?? ''; try { origin ||= new URL(url).origin; } catch { /* rejeté juste après par le contrôle d'adresse */ }
      for (let hop = 0; hop <= MAX_HOPS; hop++) {
        await assertPublicHttpUrl(cur, this.allowPrivate || this.isLineHost(cur));
        // Le délai ne vaut que jusqu'aux en-têtes : un film ou un direct continu ne doit pas être coupé au bout de 15 s.
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), UPSTREAM_TIMEOUT_MS);
        let res: Response;
        try { res = await fetch(cur, { redirect: 'manual', signal: ctl.signal, headers: headersFor(profile, cur, origin, range) }); }
        finally { clearTimeout(timer); }
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = new URL(res.headers.get('location')!, cur).href; await res.body?.cancel(); continue; }
        return { res, finalUrl: cur };
      }
      throw new Error('trop de redirections amont');
    });
  }

  /** L'hôte de la ligne est fixé par la configuration : on ne lui applique pas le contrôle d'adresse publique. */
  private isLineHost(u: string) { try { return !!this.cfg?.line && new URL(u).hostname === this.cfg.line.host; } catch { return false; } }

  /** Parcourir le panel (admin) : lecture seule, jamais d'identifiants dans la réponse. */
  async panelApi(action: string, params: Record<string, string> = {}): Promise<unknown> {
    const line = this.cfg?.line;
    if (!line) throw new Error('ligne de panel non configurée');
    const q = new URLSearchParams({ username: line.username.reveal(), password: line.password.reveal(), action, ...params });
    const { res } = await this.fetchUpstream(`http://${line.host}:${line.port}/player_api.php?${q}`);
    if (!res.ok) throw new Error(`panel : HTTP ${res.status}`);
    return res.json();
  }
}
