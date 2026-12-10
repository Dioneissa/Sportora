import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { DIAG_CODES } from '../iptv/diagnose.js';
import { Public } from '../auth/roles.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { AccessService } from '../access/access.service.js';
import { resolveCountry, type GeoMode } from '../streaming/geo.js';
import type { PlanTier } from '../streaming/rights.js';
import { TvService, type Viewer } from './tv.service.js';

type R = { user?: AuthUser; headers: Record<string, string | string[] | undefined>; protocol?: string; get?: (h: string) => string | undefined };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  country: z.string().regex(/^[A-Za-z]{2}$/).optional(),
  language: z.string().regex(/^[A-Za-z]{2,3}$/).optional(),
  category: z.enum(['sport', 'football', 'basketball', 'tennis', 'motorsport', 'sports-news', 'general']).optional(),
  live: z.enum(['0', '1']).optional(),
  favorites: z.enum(['0', '1']).optional(),
});
const playBody = z.object({ matchId: z.uuid().optional() }).default({});
const playbackErrorCodes = [...DIAG_CODES, 'playback', 'stall', 'unsupported', 'diagnostic'] as const;
export const playbackErrorBody = z.object({
  channelId: z.uuid().optional(), sourceId: z.uuid().optional(), matchId: z.uuid().optional(),
  code: z.enum(playbackErrorCodes), message: z.string().max(300).optional(), platform: z.string().max(40).optional(),
});

/**
 * Chaînes TV. Public (visiteurs inclus) pour le catalogue et la page chaîne ; la lecture est toujours décidée côté serveur
 * (licence, pays, abonnement, appareil). Les URL de sources ne sont jamais renvoyées : seulement des adresses Sportora à jeton.
 */
@Controller('tv')
export class TvController {
  constructor(private readonly tv: TvService, private readonly access: AccessService) {}

  /** Qui regarde, d'après l'état RÉEL du compte (essai, abonnement, offre, suspension) lu à cet instant. */
  private async viewer(req: R): Promise<Viewer> {
    const e = req.user ? await this.access.resolve(req.user.id) : null;
    const mode: GeoMode = process.env.GEO_MODE === 'profile' ? 'profile' : 'header';
    const tier: PlanTier = e?.entitled ? 'yearly' : 'free';
    return { userId: req.user?.id ?? null, country: resolveCountry(req.headers, req.user?.country, mode), tier, hasSub: !!e?.entitled, subMaxDevices: e?.maxDevices ?? null, suspended: e?.suspended ?? false, channelIds: e?.channelIds ?? null };
  }
  private origin(req: R) { return process.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? `${req.protocol ?? 'https'}://${req.get?.('host') ?? ''}`; }

  @Public() @Get('channels')
  async list(@Query() raw: Record<string, unknown>, @Req() req: R) {
    const p = listQuery.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const v = await this.viewer(req);
    if (p.data.favorites === '1' && !v.userId) throw new BadRequestException('Connexion requise pour les favoris');
    return this.tv.catalogue(v, { q: p.data.q, country: p.data.country, language: p.data.language, category: p.data.category, liveOnly: p.data.live === '1', favoritesOnly: p.data.favorites === '1' });
  }

  @Get('history')
  async history(@Req() req: R) { return this.tv.history(await this.viewer(req)); }

  @Public() @Get('channels/:id')
  async page(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) { return this.tv.channelPage(id, await this.viewer(req)); }

  @Public() @Post('channels/:id/play')
  async play(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = playBody.safeParse(raw ?? {}); if (!p.success) throw new BadRequestException('Paramètres invalides');
    return this.tv.play(id, await this.viewer(req), {
      origin: this.origin(req), matchId: p.data.matchId, platform: one(req.headers['x-device-platform']) ?? null, deviceId: one(req.headers['x-device-id']) ?? null,
    });
  }

  @Public() @Get('matches/:id/channels')
  async forMatch(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) { return this.tv.matchChannels(id, await this.viewer(req)); }

  @Post('favorites/:id')
  async fav(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) { return this.tv.setFavorite(await this.viewer(req), id, true); }

  @Delete('favorites/:id')
  async unfav(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) { return this.tv.setFavorite(await this.viewer(req), id, false); }

  /** Erreur de lecture signalée par le lecteur (réseau, décodage…). Texte expurgé et borné ; aucune URL conservée. */
  @Public() @Post('playback-errors')
  async report(@Body() raw: unknown, @Req() req: R) {
    const p = playbackErrorBody.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    await this.tv.logError(await this.viewer(req), { ...p.data, code: `client:${p.data.code}`.slice(0, 60) });
    return { ok: true };
  }
}
