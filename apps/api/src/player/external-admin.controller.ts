import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.guard.js';
import { MinRole } from '../auth/roles.js';
import { DeviceService } from './device.service.js';
import { ExternalService } from './external.service.js';

type R = { user: AuthUser };
const uuid = z.uuid();
const dateStr = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const source = z.object({
  kind: z.enum(['xtream', 'm3u']), server: z.string().max(300).optional(), username: z.string().min(1).max(200).optional(), password: z.string().min(1).max(200).optional(),
  url: z.string().max(2000).optional(), content: z.string().max(8_000_000).optional(), label: z.string().max(80).nullish(), delivery: z.enum(['auto', 'relay', 'direct']).optional(),
  profile: z.record(z.string(), z.unknown()).nullish(), // profil de source : validé et chiffré par le service
  confirmSourceAuthorized: z.literal(true, { error: 'Confirmez que la playlist est autorisée' }),
});
const activateBody = source.extend({
  device: z.object({ deviceId: z.string().max(64).nullish(), activationCode: z.string().max(20).nullish(), mac: z.string().max(40).nullish() }),
  plan: z.enum(['trial', 'monthly', 'quarterly', 'yearly', 'custom']), startsAt: dateStr.optional(), endsAt: dateStr.optional(), days: z.number().int().min(1).max(3650).optional(),
  maxDevices: z.number().int().min(1).max(20).optional(), note: z.string().max(300).nullish(), bouquetId: uuid.nullish(),
});

/** « ACTIVATION DIRECTE — PLAYLIST EXTERNE » : troisième parcours, séparé du catalogue des connexions et de l'activation automatique. Aucune réponse ne contient d'identifiant ni d'URL. */
@Controller('admin/external')
export class ExternalAdminController {
  constructor(private readonly external: ExternalService, private readonly devices: DeviceService) {}
  private parse<T>(s: z.ZodType<T>, raw: unknown): T { const p = s.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides'); return p.data; }

  /** Recherche d'un code d'activation (sans le consommer). Codes introuvable / expiré / déjà utilisé : erreurs distinctes. */
  @MinRole('admin') @Get('code/:code')
  code(@Param('code') code: string) { return this.external.codeInfo(code); }
  @MinRole('admin') @Get('code-settings')
  async codeSettings() { return { ttlHours: await this.devices.codeTtlHours() }; }
  @MinRole('admin') @Put('code-settings')
  async setCodeSettings(@Body() raw: unknown, @Req() r: R) { const b = this.parse(z.object({ ttlHours: z.number().int().min(1).max(8760) }), raw); await this.devices.setCodeTtlHours(r.user.id, b.ttlHours); return { ttlHours: b.ttlHours }; }

  @MinRole('admin') @Post('validate')
  validate(@Body() raw: unknown) { return this.external.validate(this.parse(source.omit({ confirmSourceAuthorized: true }).extend({ confirmSourceAuthorized: z.boolean().optional() }), raw) as never); }

  @MinRole('admin') @Post('activations')
  activate(@Body() raw: unknown, @Req() r: R) { const b = this.parse(activateBody, raw); return this.external.activate(r.user.id, b as never); }

  @MinRole('support') @Get('activations')
  list(@Query('q') q?: string) { return this.external.list(q ?? ''); }

  @MinRole('support') @Get('activations/:id/history')
  history(@Param('id', new ParseUUIDPipe()) id: string) { return this.external.history(id); }

  @MinRole('admin') @Post('activations/:id/extend')
  extend(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.external.extend(r.user.id, id, this.parse(z.object({ days: z.number().int().min(1).max(3650).optional(), endsAt: dateStr.optional() }), raw)); }
  @MinRole('admin') @Post('activations/:id/renew')
  renew(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.external.renew(r.user.id, id, this.parse(z.object({ kind: z.enum(['monthly', 'quarterly', 'yearly', 'custom']), days: z.number().int().min(1).max(3650).optional() }), raw)); }
  @MinRole('admin') @Post('activations/:id/suspend')
  suspend(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.external.suspend(r.user.id, id, this.parse(z.object({ reason: z.string().max(300).optional() }), raw ?? {}).reason); }
  @MinRole('admin') @Post('activations/:id/reactivate')
  reactivate(@Param('id', new ParseUUIDPipe()) id: string, @Req() r: R) { return this.external.reactivate(r.user.id, id); }
  @MinRole('admin') @Post('activations/:id/revoke')
  revoke(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.external.revoke(r.user.id, id, this.parse(z.object({ reason: z.string().max(300).optional() }), raw ?? {}).reason); }
  @MinRole('admin') @Post('activations/:id/transfer')
  async transfer(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { const b = this.parse(z.object({ fromDeviceUuid: uuid, toDeviceUuid: uuid }), raw); await this.external.transfer(r.user.id, id, b.fromDeviceUuid, b.toDeviceUuid); return { ok: true }; }
  @MinRole('admin') @Post('activations/:id/replace')
  replace(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() r: R) { return this.external.replace(r.user.id, id, this.parse(source, raw)); }
}
