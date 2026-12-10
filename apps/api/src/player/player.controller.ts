import { BadGatewayException, BadRequestException, Body, Controller, ForbiddenException, Get, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/roles.js';
import { resolveCountry, type GeoMode } from '../streaming/geo.js';
import { ActivationService, type DeviceEntitlement } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { DeviceService } from './device.service.js';
import { PlayerService } from './player.service.js';
import { XtreamError } from './xtream.js';

type R = { headers: Record<string, string | string[] | undefined>; ip?: string; protocol?: string; get?: (h: string) => string | undefined };
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const typeQ = z.enum(['live', 'movie', 'series', 'unknown']);
const itemsQ = z.object({ type: typeQ, category: z.string().max(200).optional(), q: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(60) });
const playBody = z.object({ type: z.enum(['live', 'movie', 'episode']), id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), seriesId: z.string().regex(/^\d{1,12}$/).optional() })
  .refine((b) => b.type !== 'episode' || !!b.seriesId, 'seriesId requis pour un épisode');

/** Lecteur IPTV : catégories, chaînes, films, séries, programme TV et lecture, selon la connexion de l'appareil activé. */
@Controller('player')
export class PlayerController {
  constructor(private readonly devices: DeviceService, private readonly activations: ActivationService, private readonly catalog: CatalogService, private readonly player: PlayerService) {}

  private async gate(req: R): Promise<{ device: Awaited<ReturnType<DeviceService['require']>>; ent: DeviceEntitlement & { connectionId: string } }> {
    const device = await this.devices.require(req.headers, req.ip ?? null);
    const ent = await this.activations.entitlementFor(device);
    if (!ent.entitled || !ent.connectionId) throw new ForbiddenException({ reason: 'no_access', status: ent.status, message: ent.message });
    return { device, ent: ent as DeviceEntitlement & { connectionId: string } };
  }
  private wrap<T>(p: Promise<T>): Promise<T> {
    return p.catch((e) => { if (e instanceof XtreamError) throw new BadGatewayException("Le fournisseur IPTV ne répond pas correctement. Réessayez dans un instant."); throw e; });
  }

  @Public() @Get('categories')
  async categories(@Query('type') type: string, @Req() req: R) {
    const t = typeQ.safeParse(type); if (!t.success) throw new BadRequestException('Type invalide');
    const { ent } = await this.gate(req);
    return this.wrap(this.catalog.categories(ent.connectionId, t.data, ent.bouquetId));
  }

  @Public() @Get('items')
  async items(@Query() raw: Record<string, unknown>, @Req() req: R) {
    const p = itemsQ.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { ent } = await this.gate(req);
    return this.wrap(this.catalog.items(ent.connectionId, p.data.type, ent.bouquetId, { categoryId: p.data.category, q: p.data.q, page: p.data.page, pageSize: p.data.pageSize }));
  }

  @Public() @Get('series/:id')
  async series(@Param('id') id: string, @Req() req: R) {
    if (!/^\d{1,12}$/.test(id)) throw new BadRequestException('Série invalide');
    const { ent } = await this.gate(req);
    if (!(await this.catalog.find(ent.connectionId, 'series', id, ent.bouquetId))) throw new ForbiddenException({ reason: 'not_in_bouquet', message: 'Cette série ne fait pas partie de votre bouquet.' });
    const s = await this.wrap(this.catalog.series(ent.connectionId, id));
    return s ?? { name: null, plot: null, cover: null, seasons: [] };
  }

  /** Programme TV de la chaîne ; « disponible: false » quand le fournisseur n'en donne pas (jamais de programme inventé). */
  @Public() @Get('epg/:streamId')
  async epg(@Param('streamId') id: string, @Req() req: R) {
    if (!/^\d{1,12}$/.test(id)) throw new BadRequestException('Chaîne invalide');
    const { ent } = await this.gate(req);
    return this.catalog.epg(ent.connectionId, id);
  }

  @Public() @Post('play')
  async play(@Body() raw: unknown, @Req() req: R) {
    const p = playBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const device = await this.devices.require(req.headers, req.ip ?? null);
    const mode: GeoMode = process.env.GEO_MODE === 'profile' ? 'profile' : 'header';
    const origin = process.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? `${req.protocol ?? 'https'}://${req.get?.('host') ?? ''}`;
    return this.wrap(this.player.play(device, p.data, { origin, country: resolveCountry(req.headers, null, mode), platform: one(req.headers['x-device-platform'])?.toLowerCase() ?? null }));
  }
}
