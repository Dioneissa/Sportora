import { Controller, Get, Post, Req } from '@nestjs/common';
import { Public } from '../auth/roles.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { AccessService } from './access.service.js';

type R = { user: AuthUser; headers: Record<string, string | string[] | undefined>; ip?: string };

/** L'essai gratuit est-il proposé ? Public : un visiteur voit le bouton avant d'avoir un compte. Aucune donnée personnelle. */
@Controller('trial')
export class TrialOfferController {
  constructor(private readonly access: AccessService) {}
  @Public() @Get('offer')
  offer() { return this.access.trialOffer(); }
}

/** Accès du client connecté : statut réel, dates, essai. Démarre l'essai gratuit automatiquement s'il est dû (idempotent). */
@Controller('me')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get('access')
  async mine(@Req() req: R) { return this.view(req, false); }

  /** « Obtenir mon test gratuit » : crée et active l'essai tout de suite si le client y a droit (jamais deux fois). */
  @Post('trial')
  async claim(@Req() req: R) { return this.view(req, true); }

  private async view(req: R, claim: boolean) {
    const raw = req.headers['x-device-id'];
    const now = new Date();
    const out = await this.access.ensureTrial({ id: req.user.id, email: req.user.email }, { deviceId: Array.isArray(raw) ? raw[0] : raw, ip: req.ip }, now, { claim });
    const e = out.entitlement;
    const settings = await this.access.settings(now);
    const left = e.endsAt ? Math.max(0, Math.round((Date.parse(e.endsAt) - now.getTime()) / 1000)) : null;
    return {
      status: e.status, entitled: e.entitled, source: e.source, planId: e.planId, planName: e.planName,
      startedAt: e.startedAt, endsAt: e.endsAt, secondsLeft: e.entitled ? left : null, daysLeft: e.entitled && left !== null ? Math.ceil(left / 86400) : null,
      message: e.message, serverTime: now.toISOString(),
      trial: { offered: out.offered, started: out.started, days: settings.days, denied: out.denied ?? null },
    };
  }
}
