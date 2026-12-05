import { ForbiddenException, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { isEntitled, nextEnd, publicStatus } from './entitlement.js';

interface SubRow { id: string; plan_id: string; status: string; started_at: string; ends_at: string | null; cancel_at_period_end: boolean; cancelled_at: string | null; plans?: { name: string; code: string; max_devices: number; interval: string } | null }

@Injectable()
export class PremiumService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Premium');
  private timer?: NodeJS.Timeout;

  onModuleInit() {
    if (process.env.AUTO_SYNC === 'off') return;
    this.timer = setInterval(() => void this.expireDue().catch((e) => this.log.warn(`expiration: ${e.message}`)), 3600_000);
  }
  onModuleDestroy() { clearInterval(this.timer); }

  constructor(private readonly db: SupabaseService) {}

  /** Abonnement actif non expiré de l'utilisateur, ou null. Toujours lu en base : jamais d'état local. */
  async activeSubscription(userId: string): Promise<SubRow | null> {
    const { data } = await this.db.admin.from('subscriptions')
      .select('id,plan_id,status,started_at,ends_at,cancel_at_period_end,cancelled_at,plans(name,code,max_devices,interval)')
      .eq('user_id', userId).eq('status', 'active').order('ends_at', { ascending: false, nullsFirst: true }).limit(5);
    return ((data ?? []) as unknown as SubRow[]).find((s) => isEntitled(s)) ?? null;
  }

  async currentSubscription(userId: string) {
    const act = await this.activeSubscription(userId);
    if (act) return { sub: act, status: publicStatus(act) };
    const { data } = await this.db.admin.from('subscriptions')
      .select('id,plan_id,status,started_at,ends_at,cancel_at_period_end,cancelled_at,plans(name,code,max_devices,interval)')
      .eq('user_id', userId).order('started_at', { ascending: false }).limit(1).maybeSingle();
    const last = data as unknown as SubRow | null;
    return { sub: last, status: publicStatus(last) };
  }

  /**
   * Active (ou prolonge) l'abonnement d'un paiement CONFIRMÉ par le backend. Idempotent :
   * seule la transition pending → paid réussit, un second appel ne fait rien.
   */
  async activateFromPayment(paymentId: string): Promise<{ activated: boolean; subscriptionId: string | null }> {
    const { data: claimed, error } = await this.db.admin.from('payments')
      .update({ status: 'paid', paid_at: new Date().toISOString() })
      .eq('id', paymentId).eq('status', 'pending').select('id,user_id,plan_id').maybeSingle();
    if (error || !claimed) return { activated: false, subscriptionId: null };

    const { data: plan } = await this.db.admin.from('plans').select('duration_days').eq('id', claimed.plan_id).single();
    const days = plan?.duration_days ?? 30;
    const existing = await this.activeSubscription(claimed.user_id);
    let subId: string;
    if (existing) {
      const ends = nextEnd(existing.ends_at, days);
      await this.db.admin.from('subscriptions').update({ plan_id: claimed.plan_id, ends_at: ends.toISOString(), cancel_at_period_end: false, cancelled_at: null, payment_id: paymentId }).eq('id', existing.id);
      subId = existing.id;
    } else {
      const { data: ins, error: e2 } = await this.db.admin.from('subscriptions').insert({
        user_id: claimed.user_id, plan_id: claimed.plan_id, status: 'active', payment_provider: 'simulated',
        ends_at: nextEnd(null, days).toISOString(), payment_id: paymentId,
      }).select('id').single();
      if (e2 || !ins) { this.log.error(`activation impossible pour le paiement ${paymentId}: ${e2?.message}`); throw new Error('activation'); }
      subId = ins.id;
    }
    await this.db.admin.from('payments').update({ subscription_id: subId }).eq('id', paymentId);
    return { activated: true, subscriptionId: subId };
  }

  /**
   * Appareil autorisé pour un flux premium. Un appareil déjà connu passe toujours ;
   * un nouvel appareil est refusé au-delà de la limite du plan.
   */
  async authorizeDevice(userId: string, key: string, platform: string | null, max: number): Promise<void> {
    const { data: rows } = await this.db.admin.from('devices').select('id,device_key').eq('user_id', userId).is('revoked_at', null);
    const known = (rows ?? []).find((d) => d.device_key === key);
    if (known) { await this.db.admin.from('devices').update({ last_seen_at: new Date().toISOString() }).eq('id', known.id); return; }
    if ((rows ?? []).filter((d) => d.device_key).length >= max) {
      throw new ForbiddenException({ code: 'device_limit', message: `Limite de ${max} appareils atteinte. Retirez un appareil depuis votre compte.` });
    }
    await this.db.admin.from('devices').insert({ user_id: userId, device_key: key, platform, label: platform });
  }

  /** Marque « expiré » les abonnements dont la date de fin est passée (l'accès est de toute façon refusé à la lecture). */
  async expireDue(): Promise<number> {
    const { data } = await this.db.admin.from('subscriptions').update({ status: 'expired' })
      .eq('status', 'active').lt('ends_at', new Date().toISOString()).select('id');
    return data?.length ?? 0;
  }
}
