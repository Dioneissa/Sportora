import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { IptvRelayService, type ConnectionPlayback } from '../iptv/iptv-relay.service.js';
import type { PlaybackClaims } from '../iptv/playback-token.js';
import { mergeProfiles } from '../iptv/source-profile.js';
import { classifyStreamProtocol } from './m3u.js';
import { ActivationService } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { ConnectionsService } from './connections.service.js';
import type { DeviceRow, } from './device.service.js';
import { DeviceService } from './device.service.js';
import type { XType } from './xtream.js';

export type PlayType = XType | 'episode';
export interface PlayRequest { type: PlayType; id: string; seriesId?: string }
export interface PlayContext { origin: string; country: string | null; platform: string | null }

/** Lecture d'un contenu d'une connexion IPTV : vérifie l'accès de l'appareil, émet une URL SPORTORA à jeton (jamais l'URL ni les identifiants du fournisseur). */
@Injectable()
export class PlayerService {
  private readonly log = new Logger('Player');
  constructor(
    private readonly relay: IptvRelayService, private readonly activations: ActivationService, private readonly connections: ConnectionsService,
    private readonly catalog: CatalogService, private readonly devices: DeviceService,
  ) { this.relay.registerConnectionResolver((c) => this.resolveClaims(c)); }

  private geoOk(row: { allowed_countries: string[]; blocked_countries: string[] }, country: string | null): boolean {
    const c = country?.toUpperCase() ?? null;
    if (c && row.blocked_countries.includes(c)) return false;
    if (row.allowed_countries.length > 0 && (!c || !row.allowed_countries.includes(c))) return false;
    return true; // restrictions FACULTATIVES : sans liste, aucune restriction
  }

  async play(device: DeviceRow, req: PlayRequest, ctx: PlayContext, now = new Date()) {
    if (!this.relay.cfg) throw new ForbiddenException({ reason: 'relay_off', message: "La lecture IPTV n'est pas activée sur ce serveur." });
    const ent = await this.activations.entitlementFor(device, now);
    if (!ent.entitled || !ent.connectionId) throw new ForbiddenException({ reason: 'no_access', status: ent.status, message: ent.message });
    const conn = await this.connections.secrets(ent.connectionId);
    if (!conn || !conn.row.is_active) throw new ForbiddenException({ reason: 'connection_off', message: "La connexion IPTV de cet appareil est désactivée. Contactez votre revendeur." });
    if (!this.geoOk(conn.row, ctx.country)) throw new ForbiddenException({ reason: 'territory', message: "Ce contenu n'est pas disponible dans votre pays (restriction du fournisseur)." });

    // L'élément doit exister ET appartenir au bouquet de l'appareil.
    const baseType: XType = req.type === 'episode' ? 'series' : req.type;
    const t0 = Date.now();
    const item = await this.catalog.find(ent.connectionId, baseType, req.type === 'episode' ? (req.seriesId ?? '') : req.id, ent.bouquetId);
    const dt = Date.now() - t0;
    if (dt > 1000) this.log.warn(`catalogue lu en ${dt} ms (cache froid) avant lecture`);
    if (!item) throw new NotFoundException('Contenu introuvable dans votre bouquet');

    let ext: string | null = null; let kind: 'hls' | 'dash' | 'media' = 'media';
    if (conn.secrets.kind === 'xtream') {
      if (req.type === 'live') kind = 'hls';
      else if (req.type === 'movie') ext = item.ext ?? 'mp4';
      else if (req.type === 'episode') {
        const ep = await this.catalog.episode(ent.connectionId, req.seriesId!, req.id);
        if (!ep) throw new NotFoundException('Épisode introuvable');
        ext = ep.ext;
      } else throw new NotFoundException('Une série se lit épisode par épisode');
    } else {
      const e = await this.catalog.m3uEntry(ent.connectionId, req.id);
      if (!e || req.type === 'episode' || e.type !== req.type) throw new NotFoundException('Contenu introuvable');
      const protocol = classifyStreamProtocol(e.url);
      if (protocol === 'unknown') throw new NotFoundException('Format de flux indéterminé dans la playlist');
      kind = protocol === 'progressive' ? 'media' : protocol;
      ext = e.ext ?? (kind === 'media' ? 'ts' : null);
    }
    // Les URL Xtream contiennent toujours le nom d'utilisateur et le mot de passe, et une URL M3U
    // peut contenir un jeton impossible à distinguer d'un chemin opaque. Même si la connexion a
    // historiquement choisi « direct », la lecture passe donc par le relais SPORTORA : l'adresse
    // amont et ses secrets ne sont jamais remis à l'application. Les profils autorisés sont appliqués
    // côté relais. Le réglage et les données de connexion sont conservés.
    const direct = conn.row.delivery === 'auto' && ctx.platform !== 'web' && conn.secrets.kind === 'xtream';
    const ttl = kind === 'media' ? Math.max(this.relay.cfg.ttlSeconds, 6 * 3600) : this.relay.cfg.ttlSeconds;
    const token = this.relay.mintToken({ sub: `dev:${device.id}`, ch: `cn:${ent.connectionId}`, cn: ent.connectionId, it: `${req.type}:${req.id}${ext ? `:${ext}` : ''}`, dr: direct, cc: ctx.country }, ttl);
    const playUrl = kind === 'hls' ? `${ctx.origin}/v1/iptv/play/${token}/index.m3u8`
      : kind === 'dash' ? `${ctx.origin}/v1/iptv/play/${token}/index.mpd`
        : `${ctx.origin}/v1/iptv/m/${token}/video.${ext ?? 'mp4'}`;
    return { playUrl, protocol: kind === 'media' ? 'progressive' : kind, expiresInSeconds: ttl };
  }

  /** Appelé par le relais à CHAQUE rafraîchissement : revérifie activation, durée, suspension, connexion et pays. Null = refus. */
  async resolveClaims(c: PlaybackClaims): Promise<ConnectionPlayback | null> {
    if (!c.cn || !c.it || !c.sub.startsWith('dev:')) return null;
    const device = await this.devices.byId(c.sub.slice(4));
    if (!device) return null;
    const ent = await this.activations.entitlementFor(device);
    if (!ent.entitled || ent.connectionId !== c.cn) return null;
    const conn = await this.connections.secrets(c.cn);
    if (!conn || !conn.row.is_active || !this.geoOk(conn.row, c.cc ?? null)) return null;
    const [type, id, ext] = c.it.split(':') as [string, string, string | undefined];
    try {
      if (conn.secrets.kind === 'xtream') {
        const x = this.connections.xtream(conn.secrets, c.cn);
        const url = type === 'live' ? x.liveUrl(id, 'm3u8') : type === 'movie' ? x.movieUrl(id, ext ?? 'mp4') : type === 'episode' ? x.episodeUrl(id, ext ?? 'mp4') : null;
        return url ? { url, secrets: x.secrets, direct: c.dr === true && conn.row.delivery === 'auto', profile: conn.secrets.profile ?? null, key: c.cn } : null;
      }
      const e = await this.catalog.m3uEntry(c.cn, id);
      return e ? { url: e.url, secrets: [], direct: false, profile: mergeProfiles(conn.secrets.profile, e.profile), key: c.cn } : null; // M3U : les identifiants sont dans l'URL, on relaie tout
    } catch { return null; }
  }
}
