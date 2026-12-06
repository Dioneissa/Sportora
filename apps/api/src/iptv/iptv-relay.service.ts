import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SupabaseService } from '../supabase/supabase.service.js';
import { checkAccess, type StreamSource } from '../streaming/rights.js';
import { redact } from './redact.js';
import { signPlayback, verifyPlayback, type PlaybackClaims } from './playback-token.js';
import { assertPublicHttpUrl, liveUrl, relayConfigFromEnv, type RelayConfig } from './relay.js';

export interface IptvChannelSource extends StreamSource { channelId: string; name: string }
type Row = { id: string; name: string; external_id: string; is_active: boolean; rights: StreamSource['rights'] };

const MAX_HOPS = 4;
const UPSTREAM_TIMEOUT_MS = 15_000;
const RECHECK_MS = 30_000;

/**
 * Relais IPTV. Les droits sont ceux de `checkAccess` (même moteur que les autres flux) : une chaîne sans référence de licence
 * valide n'est ni proposée ni relayée. Les identifiants de la ligne ne quittent jamais ce service.
 */
@Injectable()
export class IptvRelayService {
  private readonly log = new Logger('IptvRelay');
  readonly cfg: RelayConfig | null;
  private readonly allowPrivate: boolean;
  private readonly recheck = new Map<string, { at: number; ok: boolean }>();
  private warned = false;

  constructor(private readonly db: SupabaseService) {
    try { this.cfg = relayConfigFromEnv(); } catch (e) { this.cfg = null; this.log.error(`Configuration IPTV invalide : ${(e as Error).message}`); }
    this.allowPrivate = process.env.IPTV_ALLOW_PRIVATE_UPSTREAM === 'on' && process.env.NODE_ENV !== 'production'; // tests locaux uniquement
    this.log.log(this.cfg ? 'Relais IPTV actif' : 'Relais IPTV inactif (configuration absente) : aucune chaîne IPTV proposée');
  }

  get enabled() { return this.cfg !== null; }

  /** Chaînes IPTV liées à un match, avec leurs droits. Vide si inactif, ou si la migration 0007 n'est pas appliquée. */
  async channelsForMatch(matchId: string): Promise<IptvChannelSource[]> {
    if (!this.cfg) return [];
    const { data, error } = await this.db.admin.from('iptv_match_channels')
      .select('channel:iptv_channels!inner(id,name,external_id,is_active,rights:iptv_channel_rights(allowed_countries,blocked_countries,valid_from,valid_until,license_reference))')
      .eq('match_id', matchId);
    if (error) { this.warnOnce(error.message); return []; }
    return ((data ?? []) as unknown as { channel: Row }[]).map(({ channel: c }) => ({
      id: `iptv:${c.id}`, channelId: c.id, name: c.name, protocol: 'hls' as const, url: '', priority: 50,
      is_active: c.is_active, requires_plan: 'monthly' as const, rights: c.rights ?? [],
    }));
  }

  private warnOnce(msg: string) { if (!this.warned) { this.warned = true; this.log.warn(`Lecture des chaînes IPTV impossible (migration 0007 appliquée ?) : ${redact(msg)}`); } }

  /** URL de lecture Sportora (jeton signé, durée limitée). L'URL du panel n'apparaît jamais. */
  playbackUrl(origin: string, userId: string, channelId: string, country: string | null): string {
    const cfg = this.cfg!;
    const claims: PlaybackClaims = { sub: userId, ch: channelId, sid: randomUUID(), exp: Math.floor(Date.now() / 1000) + cfg.ttlSeconds, cc: country };
    return `${origin}/v1/iptv/play/${signPlayback(claims, cfg.hmacSecret)}/index.m3u8`;
  }

  verify(token: string) { return this.cfg ? verifyPlayback(token, this.cfg.hmacSecret) : ({ ok: false, reason: 'malformed' } as const); }

  /** Les droits ont pu être retirés depuis l'émission du jeton : revérification (cache 30 s) à chaque lecture de playlist. */
  async stillAllowed(claims: PlaybackClaims): Promise<boolean> {
    const hit = this.recheck.get(claims.ch);
    if (hit && Date.now() - hit.at < RECHECK_MS) return hit.ok;
    const { data, error } = await this.db.admin.from('iptv_channels')
      .select('id,name,external_id,is_active,rights:iptv_channel_rights(allowed_countries,blocked_countries,valid_from,valid_until,license_reference)')
      .eq('id', claims.ch).maybeSingle();
    let ok = false;
    if (!error && data) {
      const c = data as unknown as Row;
      ok = checkAccess({ id: c.id, protocol: 'hls', url: '', priority: 0, is_active: c.is_active, requires_plan: 'monthly', rights: c.rights ?? [] }, claims.cc ?? null, 'yearly', new Date()).ok;
    }
    this.recheck.set(claims.ch, { at: Date.now(), ok });
    return ok;
  }

  async channelStreamUrl(channelId: string): Promise<string | null> {
    const { data } = await this.db.admin.from('iptv_channels').select('external_id').eq('id', channelId).maybeSingle();
    return data ? liveUrl(this.cfg!.line, (data as { external_id: string }).external_id) : null;
  }

  encryptUpstream(url: string, sid: string) { return this.cfg!.box.encrypt(url, sid); }
  decryptUpstream(blob: string, sid: string) { return this.cfg!.box.decrypt(blob, sid); }

  /** Requête amont avec redirections suivies à la main (chaque saut est contrôlé). */
  async fetchUpstream(url: string, range?: string): Promise<{ res: Response; finalUrl: string }> {
    let cur = url;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      await assertPublicHttpUrl(cur, this.allowPrivate || this.isLineHost(cur));
      const res = await fetch(cur, { redirect: 'manual', signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS), headers: { 'User-Agent': 'VLC/3.0.20 LibVLC/3.0.20', ...(range ? { Range: range } : {}) } });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { cur = new URL(res.headers.get('location')!, cur).href; await res.body?.cancel(); continue; }
      return { res, finalUrl: cur };
    }
    throw new Error('trop de redirections amont');
  }

  /** L'hôte de la ligne est fixé par la configuration : on ne lui applique pas le contrôle d'adresse publique. */
  private isLineHost(u: string) { try { return new URL(u).hostname === this.cfg!.line.host; } catch { return false; } }

  /** Parcourir le panel (admin) : lecture seule, jamais d'identifiants dans la réponse. */
  async panelApi(action: string, params: Record<string, string> = {}): Promise<unknown> {
    const { line } = this.cfg!;
    const q = new URLSearchParams({ username: line.username.reveal(), password: line.password.reveal(), action, ...params });
    const { res } = await this.fetchUpstream(`http://${line.host}:${line.port}/player_api.php?${q}`);
    if (!res.ok) throw new Error(`panel : HTTP ${res.status}`);
    return res.json();
  }
}
