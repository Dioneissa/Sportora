import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.guard.js';
import { MinRole } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { publicStatus } from './entitlement.js';

@Controller('admin/premium')
export class AdminPremiumController {
  constructor(private readonly db: SupabaseService) {}

  private count(table: string, f?: (q: any) => any) { // eslint-disable-line @typescript-eslint/no-explicit-any
    let q = this.db.admin.from(table).select('id', { count: 'exact', head: true });
    if (f) q = f(q);
    return q.then((r) => r.count ?? 0);
  }

  /** Abonnés avec statut calculé (un abonnement « active » dont la date est passée est présenté « expired »). */
  @MinRole('admin')
  @Get('subscribers')
  async subscribers() {
    const { data } = await this.db.admin.from('subscriptions')
      .select('id,user_id,status,started_at,ends_at,cancel_at_period_end,payment_provider,plans(name,code),profiles(display_name,country_code)')
      .order('started_at', { ascending: false }).limit(200);
    const { data: list } = await this.db.admin.auth.admin.listUsers({ perPage: 1000 });
    const emails = new Map((list?.users ?? []).map((u) => [u.id, u.email ?? '']));
    return (data ?? []).map((s) => ({ ...s, email: emails.get(s.user_id as string) ?? null, publicStatus: publicStatus(s as never) }));
  }

  @MinRole('admin')
  @Post('subscriptions/:id/cancel')
  async cancelNow(@Req() req: { user: AuthUser }, @Param('id', ParseUUIDPipe) id: string) {
    const { data } = await this.db.admin.from('subscriptions').update({ status: 'cancelled', cancelled_at: new Date().toISOString() }).eq('id', id).select('id');
    if (!data?.length) throw new NotFoundException();
    await this.db.admin.from('audit_logs').insert({ actor_id: req.user.id, action: 'cancel', entity: 'subscriptions', entity_id: id, meta: {} });
    return { ok: true };
  }

  /** Conversion gratuit → Premium : utilisateurs ayant au moins un paiement confirmé / utilisateurs inscrits. */
  @MinRole('admin')
  @Get('stats')
  async stats() {
    const now = new Date().toISOString();
    const in7 = new Date(Date.now() + 7 * 86400_000).toISOString();
    const [users, active, expired, cancelling, expiringSoon] = await Promise.all([
      this.count('profiles'),
      this.count('subscriptions', (q) => q.eq('status', 'active').or(`ends_at.is.null,ends_at.gt.${now}`)),
      this.count('subscriptions', (q) => q.or(`status.eq.expired,and(status.eq.active,ends_at.lt.${now})`)),
      this.count('subscriptions', (q) => q.eq('status', 'active').eq('cancel_at_period_end', true).gt('ends_at', now)),
      this.count('subscriptions', (q) => q.eq('status', 'active').gt('ends_at', now).lt('ends_at', in7)),
    ]);
    const { data: paid } = await this.db.admin.from('payments').select('user_id,amount_cents,currency').eq('status', 'paid').limit(10000);
    const payers = new Set((paid ?? []).map((p) => p.user_id));
    const revenue: Record<string, number> = {};
    for (const p of paid ?? []) revenue[p.currency as string] = (revenue[p.currency as string] ?? 0) + (p.amount_cents as number);
    const [pending, failed] = await Promise.all([this.count('payments', (q) => q.eq('status', 'pending')), this.count('payments', (q) => q.eq('status', 'failed'))]);
    return {
      users, activeSubscriptions: active, expiredSubscriptions: expired, cancellingSubscriptions: cancelling, expiringIn7Days: expiringSoon,
      payingUsers: payers.size, conversionRate: users > 0 ? payers.size / users : null,
      revenueCents: revenue, paymentsPaid: paid?.length ?? 0, paymentsPending: pending, paymentsFailed: failed,
      note: 'Les paiements de test (mode simulé) sont inclus tant que PAYMENTS_MODE=simulated.',
    };
  }
}
