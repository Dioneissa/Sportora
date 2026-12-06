import { Controller, Get, Headers, NotFoundException, Param, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { Public } from '../auth/roles.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { looksLikePlaylist, rewritePlaylist } from './relay.js';

const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';
const MAX_PLAYLIST_BYTES = 2_000_000;

/**
 * Relais de lecture. Le jeton (HMAC, durée limitée) est la seule authentification : le lecteur ne présente pas d'en-tête
 * d'autorisation. Réponses volontairement uniformes (404) pour ne rien révéler sur les chaînes ou le panel.
 */
@Controller('iptv')
export class IptvController {
  constructor(private readonly relay: IptvRelayService) {}

  private deny(res: Response): never { res.setHeader('Cache-Control', 'no-store'); throw new NotFoundException(); }

  /** Point d'entrée : playlist de la chaîne. Revérifie les droits avant chaque envoi. */
  @Public() @SkipThrottle() @Get('play/:token/index.m3u8')
  async play(@Param('token') token: string, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const claims = v.claims;
    if (!(await this.relay.stillAllowed(claims))) this.deny(res);
    const start = await this.relay.channelStreamUrl(claims.ch);
    if (!start) this.deny(res);
    return this.serve(res, token, claims.sid, start);
  }

  /** Playlists secondaires et segments : l'adresse amont est chiffrée dans l'URL et liée à la session. */
  @Public() @SkipThrottle() @Get('seg/:token/:blob')
  async seg(@Param('token') token: string, @Param('blob') blob: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    let upstream: string;
    try { upstream = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    return this.serve(res, token, v.claims.sid, upstream, range);
  }

  private async serve(res: Response, token: string, sid: string, url: string, range?: string) {
    res.setHeader('Cache-Control', 'no-store');
    let up: Awaited<ReturnType<IptvRelayService['fetchUpstream']>>;
    try { up = await this.relay.fetchUpstream(url, range); } catch { res.status(502).end(); return; }
    if (!up.res.ok && up.res.status !== 206) { await up.res.body?.cancel(); res.status(up.res.status === 404 ? 404 : 502).end(); return; }

    const ctype = up.res.headers.get('content-type');
    const asText = /mpegurl|text\//i.test(ctype ?? '') || /\.m3u8?(\?|$)/i.test(up.finalUrl);
    if (asText) {
      const buf = Buffer.from(await up.res.arrayBuffer());
      if (buf.length > MAX_PLAYLIST_BYTES) { res.status(502).end(); return; }
      const text = buf.toString('utf8');
      if (looksLikePlaylist(ctype, up.finalUrl, text.slice(0, 16))) {
        // URL relatives au point d'entrée : …/play/<jeton>/index.m3u8 et …/seg/<jeton>/<blob> partagent le même préfixe /iptv/.
        const body = rewritePlaylist(text, up.finalUrl, (abs) => `../../seg/${token}/${this.relay.encryptUpstream(abs, sid)}`);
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
