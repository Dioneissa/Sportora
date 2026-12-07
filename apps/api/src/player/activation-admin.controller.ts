import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.guard.js';
import { MinRole } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ActivationService } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { ConnectionsService } from './connections.service.js';
import { DeviceService } from './device.service.js';
import { OffersService, offerSchema } from './offers.service.js';
import { PanelService } from './panel.service.js';

type R = { user: AuthUser };
const uuid = z.uuid();
const kind = z.enum(['trial', 'monthly', 'quarterly', 'yearly', 'custom']);
const dateStr = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const activateBody = z.object({ deviceUuid: uuid, connectionId: uuid, bouquetId: uuid.nullish(), kind, startsAt: dateStr.optional(), endsAt: dateStr.optional(), days: z.number().int().min(1).max(3650).optional(), maxDevices: z.number().int().min(1).max(20).optional(), note: z.string().max(300).nullish() });
const connectionBody = z.object({
  name: z.string().trim().min(1).max(80), kind: z.enum(['xtream', 'm3u']), server: z.string().max(300).optional(), username: z.string().min(1).max(200).optional(), password: z.string().min(1).max(200).optional(),
  url: z.string().max(2000).optional(), content: z.string().max(8_000_000).optional(), delivery: z.enum(['auto', 'relay', 'direct']).optional(),
  profile: z.record(z.string(), z.unknown()).nullish(), // profil de source (User-Agent, Referer, en-têtes, limite) : validé et chiffré par le service
  allowedCountries: z.array(z.string().length(2)).max(250).optional(), blockedCountries: z.array(z.string().length(2)).max(250).optional(), confirmSourceAuthorized: z.literal(true, { error: 'Confirmez que la source est autorisée' }),
});
const bouquetBody = z.object({ code: z.string().regex(/^[A-Z0-9_]{2,40}$/), name: z.string().trim().min(1).max(80), description: z.string().max(300).nullish(), live: z.array(z.string().max(200)).max(2000).default([]), movie: z.array(z.string().max(200)).max(2000).default([]), series: z.array(z.string().max(200)).max(2000).default([]), isActive: z.boolean().default(true) });

/** Gestion des activations IPTV. Lecture dès « support » ; toute action d'écriture est réservée aux administrateurs et historisée. */
@Controller('admin')
export class ActivationAdminController {
  constructor(private readonly devices: DeviceService, private readonly activations: ActivationService, private readonly connections: ConnectionsService, private readonly catalog: CatalogService, private readonly db: SupabaseService, private readonly offers: OffersService, private readonly panel: PanelService) {}
  private parse<T>(s: z.ZodType<T>, raw: unknown): T { const p = s.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides'); return p.data; }

  // ───────── appareils
  @MinRole('support') @Get('devices')
  list(@Query('q') q?: string) { return this.activations.adminList(q ?? ''); }

  @MinRole('support') @Get('devices/:id')
  async one(@Param('id', new ParseUUIDPipe()) id: string) {
    const d = await this.devices.byId(id); if (!d) throw new NotFoundException('Appareil introuvable');
    return { ...(await this.activations.adminView(d)), history: await this.activations.history(id) };
  }
  @MinRole('admin') @Post('devices/:id/mac')
  async mac(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { await this.devices.setMac(r.user.id, id, this.parse(z.object({ mac: z.string().max(40).nullable() }), raw).mac); return { ok: true }; }
  @MinRole('admin') @Post('devices/:id/rename')
  async rename(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { await this.devices.rename(r.user.id, id, this.parse(z.object({ name: z.string().max(80) }), raw).name); return { ok: true }; }
  @MinRole('admin') @Post('devices/:id/block')
  async block(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { await this.devices.setBlocked(r.user.id, id, this.parse(z.object({ blocked: z.boolean() }), raw).blocked); return { ok: true }; }

  // ───────── activations
  @MinRole('admin') @Post('activations')
  async activate(@Body() raw: unknown, @Req() r: R) { const b = this.parse(activateBody, raw); return this.activations.activate(r.user.id, { ...b, bouquetId: b.bouquetId ?? null }); }
  @MinRole('admin') @Post('activations/:id/extend')
  async extend(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { const b = this.parse(z.object({ days: z.number().int().min(1).max(3650).optional(), endsAt: dateStr.optional() }), raw); return this.activations.extend(r.user.id, id, b); }
  @MinRole('admin') @Post('activations/:id/renew')
  async renew(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { const b = this.parse(z.object({ kind: z.enum(['monthly', 'quarterly', 'yearly', 'custom']), days: z.number().int().min(1).max(3650).optional() }), raw); return this.activations.renew(r.user.id, id, b); }
  @MinRole('admin') @Post('activations/:id/suspend')
  async suspend(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.activations.suspend(r.user.id, id, this.parse(z.object({ reason: z.string().max(300).optional() }), raw ?? {}).reason); }
  @MinRole('admin') @Post('activations/:id/reactivate')
  reactivate(@Param('id', new ParseUUIDPipe()) id: string, @Req() r: R) { return this.activations.reactivate(r.user.id, id); }
  @MinRole('admin') @Post('activations/:id/revoke')
  async revoke(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.activations.revoke(r.user.id, id, this.parse(z.object({ reason: z.string().max(300).optional() }), raw ?? {}).reason); }
  @MinRole('admin') @Post('activations/:id/transfer')
  async transfer(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { const b = this.parse(z.object({ fromDeviceUuid: uuid, toDeviceUuid: uuid }), raw); await this.activations.transfer(r.user.id, id, b.fromDeviceUuid, b.toDeviceUuid); return { ok: true }; }
  @MinRole('admin') @Post('activations/:id/link')
  async link(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { await this.activations.link(r.user.id, id, this.parse(z.object({ deviceUuid: uuid }), raw).deviceUuid); return { ok: true }; }
  @MinRole('admin') @Post('activations/:id/unlink')
  async unlink(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { await this.activations.unlink(r.user.id, id, this.parse(z.object({ deviceUuid: uuid }), raw).deviceUuid); return { ok: true }; }
  @MinRole('admin') @Patch('activations/:id')
  async edit(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.activations.edit(r.user.id, id, this.parse(z.object({ connectionId: uuid.optional(), bouquetId: uuid.nullable().optional(), maxDevices: z.number().int().min(1).max(20).optional(), note: z.string().max(300).nullable().optional() }), raw)); }

  // ───────── essai automatique des appareils
  @MinRole('admin') @Get('device-trial')
  async trialGet() { return this.activations.trialSettings(); }
  @MinRole('admin') @Put('device-trial')
  async trialPut(@Body() raw: unknown, @Req() r: R) { return this.activations.saveTrialSettings(r.user.id, (({ connectionId, bouquetId, ...x }) => ({ ...x, connectionId: connectionId ?? null, bouquetId: bouquetId ?? null }))(this.parse(z.object({ enabled: z.boolean(), days: z.number().int().min(1).max(90), connectionId: uuid.nullish(), bouquetId: uuid.nullish(), ipDailyCap: z.number().int().min(1).max(1000).optional(), offerId: uuid.nullish(), source: z.enum(['connection', 'panel']).optional(), panelPackageId: z.string().regex(/^\d{1,9}$/).nullish(), panelTemplateId: z.string().regex(/^\d{1,9}$/).nullish(), panelCountry: z.string().regex(/^([A-Za-z]{2}|ALL)$/).nullish().transform((c) => c?.toUpperCase() ?? null) }), raw))); }

  // ───────── panel (clé API côté serveur uniquement)
  @MinRole('admin') @Get('panel/status')
  panelStatus() { return { configured: this.panel.configured() }; }
  @MinRole('admin') @Get('panel/packages')
  panelPackages() { return this.panel.packages(); }
  @MinRole('admin') @Get('panel/templates')
  panelTemplates() { return this.panel.templates(); }

  // ───────── connexions (Xtream / M3U) : aucune réponse ne contient d'identifiant ni d'URL
  @MinRole('admin') @Get('iptv-connections')
  conns() { return this.connections.list(); }
  @MinRole('admin') @Post('iptv-connections')
  createConn(@Body() raw: unknown, @Req() r: R) { return this.connections.create(r.user.id, this.parse(connectionBody, raw)); }
  @MinRole('admin') @Patch('iptv-connections/:id')
  async updConn(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) {
    const b = this.parse(z.object({ name: z.string().max(80).optional(), isActive: z.boolean().optional(), delivery: z.enum(['auto', 'relay', 'direct']).optional(), allowedCountries: z.array(z.string().length(2)).optional(), blockedCountries: z.array(z.string().length(2)).optional() }), raw);
    const out = await this.connections.update(r.user.id, id, b); this.catalog.clear(id); return out;
  }
  @MinRole('admin') @Post('iptv-connections/:id/test')
  testConn(@Param('id', new ParseUUIDPipe()) id: string, @Req() r: R) { this.catalog.clear(id); return this.connections.test(r.user.id, id); }
  @MinRole('admin') @Delete('iptv-connections/:id')
  async delConn(@Param('id', new ParseUUIDPipe()) id: string, @Req() r: R) { await this.connections.remove(r.user.id, id); return { ok: true }; }
  /** Catégories fournies par la connexion (pour composer un bouquet). */
  @MinRole('admin') @Get('iptv-connections/:id/categories')
  async connCats(@Param('id', new ParseUUIDPipe()) id: string, @Query('type') type: string) {
    const t = z.enum(['live', 'movie', 'series']).safeParse(type); if (!t.success) throw new BadRequestException('Type invalide');
    return this.catalog.categories(id, t.data, null);
  }

  // ───────── offres IPTV (essai gratuit et abonnements)
  @MinRole('support') @Get('iptv-offers')
  offersList() { return this.offers.list(); }
  @MinRole('admin') @Post('iptv-offers')
  createOffer(@Body() raw: unknown, @Req() r: R) { return this.offers.create(r.user.id, this.parse(offerSchema, raw)); }
  @MinRole('admin') @Put('iptv-offers/:id')
  updateOffer(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.offers.update(r.user.id, id, this.parse(offerSchema.omit({ code: true }), raw)); }

  // ───────── bouquets : ajoutables sans toucher au code
  @MinRole('support') @Get('bouquets')
  async bouquets() { const { data } = await this.db.admin.from('bouquets').select('id,code,name,description,category_filter,is_active').order('code'); return data ?? []; }
  @MinRole('admin') @Post('bouquets')
  async createBouquet(@Body() raw: unknown, @Req() r: R) {
    const b = this.parse(bouquetBody, raw);
    const { data, error } = await this.db.admin.from('bouquets').insert({ code: b.code, name: b.name, description: b.description ?? null, category_filter: { live: b.live, movie: b.movie, series: b.series }, is_active: b.isActive }).select('id').maybeSingle();
    if (error || !data) throw new BadRequestException('Ce code de bouquet existe déjà');
    await this.db.admin.from('audit_logs').insert({ actor_id: r.user.id, action: 'create', entity: 'bouquets', entity_id: (data as { id: string }).id, meta: { code: b.code } });
    return data;
  }
  @MinRole('admin') @Put('bouquets/:id')
  async updateBouquet(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) {
    const b = this.parse(bouquetBody.omit({ code: true }), raw);
    await this.db.admin.from('bouquets').update({ name: b.name, description: b.description ?? null, category_filter: { live: b.live, movie: b.movie, series: b.series }, is_active: b.isActive }).eq('id', id);
    await this.db.admin.from('audit_logs').insert({ actor_id: r.user.id, action: 'update', entity: 'bouquets', entity_id: id, meta: {} });
    return { ok: true };
  }
}
