import { BadRequestException, HttpException, Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { paymentsMode } from '../config/flags.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ActivationService } from './activation.service.js';
import type { DeviceRow } from './device.service.js';
import { OffersService } from './offers.service.js';

/** Achat d'une offre IPTV par un appareil. Le prix vient de la base ; l'activation n'a lieu qu'après confirmation effective du paiement. */
@Injectable()
export class PurchaseService {
  constructor(private readonly db: SupabaseService, private readonly offers: OffersService, private readonly activations: ActivationService) {}

  async checkout(device: DeviceRow, offerCode: string) {
    if (paymentsMode() === 'off') throw new HttpException("Le paiement n'est pas encore activé sur ce service.", 503);
    if (device.status === 'blocked') throw new ForbiddenException('Cet appareil est bloqué. Contactez votre revendeur.');
    const offer = await this.offers.byCode(offerCode);
    if (!offer || offer.kind !== 'paid' || !offer.is_active || offer.price_cents <= 0 || !(await this.offers.resolve(offer))) throw new NotFoundException('Offre introuvable');
    const { data, error } = await this.db.admin.from('payments').insert({
      user_id: null, plan_id: null, offer_id: offer.id, device_uuid: device.id, amount_cents: offer.price_cents, currency: offer.currency, provider: 'simulated', provider_ref: `sim_${randomUUID()}`,
    }).select('id').maybeSingle();
    if (error || !data) throw new BadRequestException('Création du paiement impossible');
    return { paymentId: (data as { id: string }).id, provider: 'simulated', test: true, offer: offer.name, amountCents: offer.price_cents, currency: (offer.currency ?? '').trim() };
  }

  /** Paiement de TEST (aucun argent) : désactivé hors mode `simulated`. Un vrai fournisseur appellera `activations.activateFromPayment` depuis son webhook signé. */
  async simulate(device: DeviceRow, paymentId: string, outcome: 'success' | 'failure') {
    if (paymentsMode() !== 'simulated') throw new HttpException('Paiement simulé indisponible', 503);
    const { data } = await this.db.admin.from('payments').select('id,provider,device_uuid').eq('id', paymentId).maybeSingle();
    const p = data as { id: string; provider: string; device_uuid: string | null } | null;
    if (!p || p.provider !== 'simulated' || p.device_uuid !== device.id) throw new NotFoundException('Paiement introuvable');
    if (outcome === 'failure') { await this.db.admin.from('payments').update({ status: 'failed' }).eq('id', paymentId).eq('status', 'pending'); }
    else await this.activations.activateFromPayment(paymentId);
    return this.status(device, paymentId);
  }

  async status(device: DeviceRow, paymentId: string) {
    const { data } = await this.db.admin.from('payments').select('id,status,paid_at,activation_id,device_uuid').eq('id', paymentId).maybeSingle();
    const p = data as { id: string; status: string; paid_at: string | null; activation_id: string | null; device_uuid: string | null } | null;
    if (!p || p.device_uuid !== device.id) throw new NotFoundException('Paiement introuvable');
    return { status: p.status, paidAt: p.paid_at, activated: !!p.activation_id };
  }
}
