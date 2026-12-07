import { Controller, Get, Headers, Logger, NotFoundException, Param, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { DIAG_LABELS, diagnoseError, diagnoseStatus } from './diagnose.js';
import { redact } from './redact.js';
import { Public } from '../auth/roles.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { canGoDirect, looksLikePlaylist, rewritePlaylist } from './relay.js';
import type { SourceProfile } from './source-profile.js';
import type { PlaybackClaims } from './playback-token.js';

interface RelayCtx { direct: boolean; secrets: string[]; profile: SourceProfile | null; key?: string }
const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';
const MAX_PLAYLIST_BYTES = 2_000_000;

/**
 * Relais de lecture. Le jeton (HMAC, durée limitée) est la seule authentification : le lecteur ne présente pas d'en-tête
 * d'autorisation. Réponses volontairement uniformes (404) pour ne rien révéler sur les chaînes ou le panel.
 */
@Controller('iptv')
export class IptvController {
  private readonly log = new Logger('IptvRelay');
  constructor(private readonly relay: IptvRelayService) {}

  /** Diagnostic sans secret : étape, hôte du fournisseur, code reçu. Jamais d'identifiants ni de chemin complet. */
  private trace(stage: string, url: string, status: number | string) {
    let host = '?'; try { host = new URL(url).host; } catch { /* adresse illisible */ }
    this.log.warn(redact(`${stage} fournisseur=${host} statut=${status}`));
  }

  private deny(res: Response): never { res.setHeader('Cache-Control', 'no-store'); throw new NotFoundException(); }

  /** Point d'entrée : playlist de la chaîne. Revérifie les droits avant chaque envoi. */
  @Public() @SkipThrottle() @Get('play/:token/index.m3u8')
  async play(@Param('token') token: string, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const claims = v.claims;
    const start = await this.relay.resolve(claims); // revérifie droits, chaîne et source avant tout envoi
    if (!start) this.deny(res);
    return this.serve(res, token, claims.sid, start, undefined, await this.ctx(claims));
  }

  /**
   * DASH : manifeste puis segments relatifs au manifeste (…/play/<jeton>/<chemin>). Un manifeste à BaseURL absolue n'est pas relayé
   * (il ferait contourner le relais) : refusé plutôt que laissé fuir.
   */
  @Public() @SkipThrottle() @Get('play/:token/index.mpd')
  async playDash(@Param('token') token: string, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    res.setHeader('Cache-Control', 'no-store');
    let up: Awaited<ReturnType<IptvRelayService['fetchUpstream']>>;
    try { up = await this.relay.fetchUpstream(start); } catch { res.status(502).end(); return; }
    if (!up.res.ok) { await up.res.body?.cancel(); res.status(502).end(); return; }
    const text = await up.res.text();
    if (text.length > MAX_PLAYLIST_BYTES || /<BaseURL[^>]*>\s*(https?:)?\/\//i.test(text)) { res.status(502).end(); return; }
    res.status(200).setHeader('Content-Type', 'application/dash+xml').send(text);
  }

  @Public() @SkipThrottle() @Get('play/:token/*path')
  async dashFile(@Param('token') token: string, @Param('path') path: string | string[], @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    const parts = Array.isArray(path) ? path : [path];
    if (parts.some((p) => p === '' || p === '.' || p === '..' || /%2e|%2f|%5c|[\\/]/i.test(p))) this.deny(res);
    const base = new URL('.', start);
    const target = new URL(parts.map(encodeURIComponent).join('/'), base);
    if (target.origin !== base.origin || !target.href.startsWith(base.href)) this.deny(res);
    return this.serve(res, token, v.claims.sid, target.href, range, await this.ctx(v.claims));
  }

  /** Playlists secondaires et segments : l'adresse amont est chiffrée dans l'URL et liée à la session. */
  @Public() @SkipThrottle() @Get('seg/:token/:blob')
  async seg(@Param('token') token: string, @Param('blob') blob: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    let upstream: string;
    try { upstream = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    const ctx = await this.ctx(v.claims);
    if (v.claims.cn && !ctx) this.deny(res); // connexion d'appareil : accès retiré depuis l'émission du jeton
    return this.serve(res, token, v.claims.sid, upstream, range, ctx);
  }

  /** Film ou direct continu d'une connexion d'appareil : flux relayé tel quel (lecture par morceaux prise en charge), accès revérifié à chaque requête. */
  @Public() @SkipThrottle() @Get('m/:token/:name')
  async media(@Param('token') token: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok || !v.claims.cn) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    return this.serve(res, token, v.claims.sid, start, range, await this.ctx(v.claims));
  }

  /** Contexte d'une connexion d'appareil (identifiants à ne jamais laisser sortir, segments directs permis). */
  private async ctx(claims: PlaybackClaims): Promise<RelayCtx | undefined> {
    if (!claims.cn) return undefined;
    const c = await this.relay.contextFor(claims);
    return c ? { direct: c.direct, secrets: c.secrets, profile: c.profile ?? null, key: c.key } : undefined;
  }

  private async serve(res: Response, token: string, sid: string, url: string, range?: string, ctx?: RelayCtx) {
    res.setHeader('Cache-Control', 'no-store');
    let up: Awaited<ReturnType<IptvRelayService['fetchUpstream']>>;
    const t0 = Date.now();
    try { up = await this.relay.fetchUpstream(url, range, ctx ? { profile: ctx.profile, key: ctx.key } : undefined); const dt = Date.now() - t0; if (dt > 1500) this.trace(`amont lent (${dt} ms)`, up.finalUrl, up.res.status); } catch (e) {
      const d = diagnoseError(e); // code fermé seulement : le message d'origine peut contenir l'adresse du fournisseur
      this.trace(`amont injoignable [${d}] ${DIAG_LABELS[d]}`, url, d);
      res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_error:${d}`); return;
    }
    if (!up.res.ok && up.res.status !== 206) { this.trace(`${up.finalUrl === url ? 'amont refuse (1re demande)' : 'amont refuse (après redirection)'} [${diagnoseStatus(up.res.status)}] ${DIAG_LABELS[diagnoseStatus(up.res.status)]}`, up.finalUrl, up.res.status); await up.res.body?.cancel(); if (up.res.status === 404) { res.status(404).end(); return; } res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_refused:${up.res.status}`); return; }

    const ctype = up.res.headers.get('content-type');
    const asText = /mpegurl|text\//i.test(ctype ?? '') || /\.m3u8?(\?|$)/i.test(up.finalUrl);
    if (asText) {
      const buf = Buffer.from(await up.res.arrayBuffer());
      if (buf.length > MAX_PLAYLIST_BYTES) { res.status(502).end(); return; }
      const text = buf.toString('utf8');
      if (looksLikePlaylist(ctype, up.finalUrl, text.slice(0, 16))) {
        // URL relatives au point d'entrée : …/play/<jeton>/index.m3u8 et …/seg/<jeton>/<blob> partagent le même préfixe /iptv/.
        const body = rewritePlaylist(text, up.finalUrl, (abs, kind) =>
          ctx?.direct && kind === 'media' && canGoDirect(abs, ctx.secrets, this.relay.allowCleartextDirect) ? abs : `../../seg/${token}/${this.relay.encryptUpstream(abs, sid)}`);
        res.status(200).setHeader('Content-Type', PLAYLIST_TYPE).send(body);
        return;
      }
      res.status(200).setHeader('Content-Type', ctype ?? 'application/octet-stream').send(buf);
      return;
    }
    res.status(up.res.status);
    res.setHeader('Content-Type', ctype ?? 'video/mp2t');
    for (const h of ['content-length', 'content-range', 'accept-ranges']) { const x = up.res.headers.get(h); if (x) res.setHeader(h, x); }
    if (!up.res.body) { res.end(); return; }
    const stream = Readable.fromWeb(up.res.body as never);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
}
