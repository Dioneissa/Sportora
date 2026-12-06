import { BadRequestException, Body, Controller, Get, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Public } from '../auth/roles.js';
import { ActivationService } from './activation.service.js';
import { ConnectionsService } from './connections.service.js';
import { DeviceService, type DeviceRow } from './device.service.js';
import { OffersService } from './offers.service.js';
import { PanelTrialService } from './panel-trial.service.js';
import { PurchaseService } from './purchase.service.js';
import { paymentsMode } from '../config/flags.js';

type R = { headers: Record<string, string | string[] | undefined>; ip?: string };
const registerBody = z.object({ deviceId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), name: z.string().trim().max(80).optional(), platform: z.string().trim().max(40).optional(), mac: z.string().max(40).optional() });

/** Identité et synchronisation de l'appareil. L'appareil s'authentifie avec X-Device-Id + X-Device-Secret : pas de compte client nécessaire. */
@Controller('device')
export class DeviceController {
  constructor(private readonly devices: DeviceService, private readonly activations: ActivationService, private readonly connections: ConnectionsService, private readonly offers: OffersService, private readonly purchases: PurchaseService, private readonly panelTrial: PanelTrialService) {}

  /** Première ouverture : renvoie la clé secrète (UNE seule fois) et le code d'activation à donner au revendeur. */
  @Public() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post('register')
  async register(@Body() raw: unknown, @Req() req: R) {
    const p = registerBody.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { device, secret } = await this.devices.register(p.data, req.ip ?? null);
    return { deviceId: device.device_id, deviceSecret: secret, activationCode: device.activation_code };
  }

  /** Appelé à l'ouverture, au retour au premier plan et au retour de connexion : état réel de l'accès (horloge du serveur). */
  @Public() @Get('sync')
  async sync(@Req() req: R) { return this.view(await this.devices.require(req.headers, req.ip ?? null)); }

  /** « Obtenir mon test » : crée et active l'essai de l'appareil immédiatement s'il y a droit (une seule fois). */
  @Public() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post('trial')
  async trial(@Req() req: R) {
    const d = await this.devices.require(req.headers, req.ip ?? null);
    const st = await this.activations.trialStatus(d, req.ip ?? null);
    const r = st.panel && st.state === 'available' ? await this.panelTrial.start(d, req.ip ?? null) : await this.activations.startTrial(d, req.ip ?? null);
    return { ...(await this.view(d)), trialStarted: r.started, trialDenied: r.denied ?? null };
  }

  /** Offres proposées (publiques) : l'essai gratuit s'il est ouvert, et les abonnements vendables. Aucune adresse ni identifiant de connexion. */
  @Public() @Get('offers')
  async offersList(@Req() req: R) {
    const d = await this.devices.authenticate(req.headers, req.ip ?? null);   // facultatif : sans appareil identifié, seule la configuration est décrite
    const t = await this.activations.trialStatus(d, req.ip ?? null);
    return { paymentsMode: paymentsMode(), trial: { offered: t.state === 'available', days: t.days, state: t.state, message: t.message }, offers: await this.offers.catalogue() };
  }

  /** Choix d'une offre : crée un paiement en attente (prix lu en base). L'accès n'est ouvert qu'après confirmation du paiement. */
  @Public() @Throttle({ default: { limit: 10, ttl: 60_000 } }) @Post('checkout')
  async checkout(@Body() raw: unknown, @Req() req: R) {
    const p = z.object({ offerCode: z.string().regex(/^[a-z0-9_]{2,40}$/) }).safeParse(raw); if (!p.success) throw new BadRequestException('Offre invalide');
    return this.purchases.checkout(await this.devices.require(req.headers, req.ip ?? null), p.data.offerCode);
  }
  @Public() @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Post('payments/:id/simulate')
  async simulate(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = z.object({ outcome: z.enum(['success', 'failure']) }).safeParse(raw); if (!p.success) throw new BadRequestException('Issue invalide');
    const d = await this.devices.require(req.headers, req.ip ?? null);
    return { ...(await this.purchases.simulate(d, id, p.data.outcome)), access: await this.view(d) };
  }
  @Public() @Get('payments/:id')
  async payment(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) {
    const d = await this.devices.require(req.headers, req.ip ?? null);
    return { ...(await this.purchases.status(d, id)), access: await this.view(d) };
  }

  private async view(d0: DeviceRow) {
    const now = new Date();
    const e = await this.activations.entitlementFor(d0, now);
    // Le code d'activation n'est montré qu'à un appareil sans activation en cours ; un code expiré est remplacé.
    const live = !!e.activation && ['subscription_active', 'suspended', 'scheduled'].includes(e.status);   // pendant un essai, le code reste affiché pour le revendeur
    const d = live ? d0 : await this.devices.refreshCodeIfExpired(d0, now);
    const offer = await this.activations.trialStatus(d, null, now);
    const left = e.endsAt ? Math.max(0, Math.round((Date.parse(e.endsAt) - now.getTime()) / 1000)) : null;
    const conn = e.connectionId ? await this.connections.getAny(e.connectionId) : null;
    return {
      status: e.status, entitled: e.entitled, kind: e.kind, startsAt: e.startsAt, endsAt: e.endsAt, secondsLeft: e.entitled ? left : null,
      message: e.message, serverTime: now.toISOString(), activationCode: live ? null : d.activation_code, activationCodeExpiresAt: live ? null : d.code_expires_at, deviceName: d.name,
      // Aucune information sur la connexion hors type et nom d'affichage : jamais d'adresse ni d'identifiant.
      connection: conn ? { kind: conn.kind, name: conn.name } : null,
      trial: { offered: offer.state === 'available', days: offer.days, state: offer.state, message: offer.message },
    };
  }
}
