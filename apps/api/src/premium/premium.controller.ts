import {
  BadRequestException, Body, Controller, Delete, Get, HttpException, InternalServerErrorException, NotFoundException,
  Param, ParseUUIDPipe, Post, Req,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.guard.js';
import { Public } from '../auth/roles.js';
import { paymentsMode } from '../config/flags.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { PremiumService } from './premium.service.js';

type Req_ = { user: AuthUser };
const checkoutBody = z.object({ planCode: z.string().regex(/^[a-z0-9_]+$/).max(40) });
const simBody = z.object({ outcome: z.enum(['success', 'failure']) });

@Controller()
export class PremiumController {
  constructor(private readonly db: SupabaseService, private readonly premium: PremiumService) {}

  /** Offres proposées : actives et tarifées uniquement (le propriétaire fixe les prix dans l'administration). */
  @Public()
  @Get('plans')
  async plans() {
    const { data, error } = await this.db.admin.from('plans')
      .select('code,name,interval,price_cents,currency,duration_days,description,features,max_devices')
      .eq('is_active', true).gt('price_cents', 0).order('sort_order').order('price_cents');
    if (error) throw new InternalServerErrorException('Lecture des offres impossible');
    return { paymentsMode: paymentsMode(), plans: data };
  }

  @Get('me/subscription')
  async subscription(@Req() req: Req_) {
    const { sub, status } = await this.premium.currentSubscription(req.user.id);
    const { data: pays } = await this.db.admin.from('payments')
      .select('id,amount_cents,currency,provider,status,created_at,paid_at,plans(name)').eq('user_id', req.user.id).order('created_at', { ascending: false }).limit(50);
    return {
      status,
      subscription: sub && { plan: sub.plans?.name ?? null, planCode: sub.plans?.code ?? null, startedAt: sub.started_at, endsAt: sub.ends_at, cancelAtPeriodEnd: sub.cancel_at_period_end, maxDevices: sub.plans?.max_devices ?? null },
      payments: pays ?? [],
    };
  }

  /** Annulation : l'accès reste valable jusqu'à la date de fin déjà payée. */
  @Post('me/subscription/cancel')
  async cancel(@Req() req: Req_) {
    const act = await this.premium.activeSubscription(req.user.id);
    if (!act) throw new NotFoundException('Aucun abonnement actif');
    await this.db.admin.from('subscriptions').update({ cancel_at_period_end: true, cancelled_at: new Date().toISOString() }).eq('id', act.id);
    return { ok: true, endsAt: act.ends_at };
  }

  @Post('me/subscription/resume')
  async resume(@Req() req: Req_) {
    const act = await this.premium.activeSubscription(req.user.id);
    if (!act) throw new NotFoundException('Aucun abonnement actif');
    await this.db.admin.from('subscriptions').update({ cancel_at_period_end: false, cancelled_at: null }).eq('id', act.id);
    return { ok: true };
  }

  @Get('me/devices')
  async devices(@Req() req: Req_) {
    const { data } = await this.db.admin.from('devices').select('id,label,platform,last_seen_at').eq('user_id', req.user.id).not('device_key', 'is', null).order('last_seen_at', { ascending: false });
    const act = await this.premium.activeSubscription(req.user.id);
    return { max: act?.plans?.max_devices ?? null, devices: data ?? [] };
  }

  @Delete('me/devices/:id')
  async removeDevice(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    const { data } = await this.db.admin.from('devices').delete().eq('id', id).eq('user_id', req.user.id).select('id');
    if (!data?.length) throw new NotFoundException();
    return { ok: true };
  }

  /** Crée un paiement « en attente ». Le prix vient de la base : le client n'envoie jamais de montant. */
  @Post('me/checkout')
  async checkout(@Req() req: Req_, @Body() raw: unknown) {
    const p = checkoutBody.safeParse(raw);
    if (!p.success) throw new BadRequestException('Offre invalide');
    const mode = paymentsMode();
    if (mode === 'off') throw new HttpException('Le paiement n\'est pas encore activé sur ce service.', 503);
    const { data: plan } = await this.db.admin.from('plans').select('id,price_cents,currency,name').eq('code', p.data.planCode).eq('is_active', true).gt('price_cents', 0).maybeSingle();
    if (!plan) throw new NotFoundException('Offre introuvable');
    const { data, error } = await this.db.admin.from('payments').insert({
      user_id: req.user.id, plan_id: plan.id, amount_cents: plan.price_cents, currency: plan.currency, provider: 'simulated', provider_ref: `sim_${randomUUID()}`,
    }).select('id').single();
    if (error || !data) throw new InternalServerErrorException('Création du paiement impossible');
    return { paymentId: data.id, provider: 'simulated', test: true, plan: plan.name, amountCents: plan.price_cents, currency: plan.currency };
  }

  /**
   * Paiement de TEST : le backend lui-même enregistre l'issue (aucun argent). Désactivé hors mode `simulated`.
   * Avec un vrai fournisseur, seule la confirmation signée du fournisseur (webhook) pourra activer l'abonnement.
   */
  @Post('me/payments/:id/simulate')
  async simulate(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    if (paymentsMode() !== 'simulated') throw new HttpException('Paiement simulé indisponible', 503);
    const b = simBody.safeParse(raw);
    if (!b.success) throw new BadRequestException('Issue invalide');
    const { data: pay } = await this.db.admin.from('payments').select('id,status,provider').eq('id', id).eq('user_id', req.user.id).maybeSingle();
    if (!pay || pay.provider !== 'simulated') throw new NotFoundException('Paiement introuvable');
    if (b.data.outcome === 'failure') {
      await this.db.admin.from('payments').update({ status: 'failed' }).eq('id', id).eq('status', 'pending');
      return { status: 'failed' };
    }
    await this.premium.activateFromPayment(id);
    return this.paymentStatus(req, id);
  }

  /** État d'un paiement lu en base : c'est ce que le client interroge pour savoir si Premium est actif. */
  @Get('me/payments/:id')
  async paymentStatus(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string) {
    const { data } = await this.db.admin.from('payments').select('id,status,paid_at,subscription_id').eq('id', id).eq('user_id', req.user.id).maybeSingle();
    if (!data) throw new NotFoundException('Paiement introuvable');
    const { status } = await this.premium.currentSubscription(req.user.id);
    return { status: data.status, paidAt: data.paid_at, premiumActive: status === 'active' || status === 'cancelling' };
  }
}
