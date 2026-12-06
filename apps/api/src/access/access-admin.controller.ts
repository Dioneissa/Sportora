import { BadRequestException, Body, Controller, Get, InternalServerErrorException, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { MinRole } from '../auth/roles.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { accountState, type AccountStatus, type SubRow, type TrialRow } from './account-status.js';
import { AccessService } from './access.service.js';

type R = { user: AuthUser };
const settingsBody = z.object({ enabled: z.boolean(), days: z.number().int().min(1).max(365), planId: z.uuid().nullable(), ipDailyCap: z.number().int().min(1).max(1000).optional() });
const grantBody = z.object({ planId: z.uuid(), days: z.number().int().min(1).max(3650), reason: z.string().trim().min(3).max(300) });
const trialBody = z.object({ days: z.number().int().min(1).max(365), planId: z.uuid().optional() });
const suspendBody = z.object({ reason: z.string().trim().max(300).optional() });
const planChannels = z.object({ includesAll: z.boolean(), channelIds: z.array(z.uuid()).max(2000).default([]) });
const STATUSES: AccountStatus[] = ['new', 'trial_active', 'trial_expired', 'payment_pending', 'subscription_active', 'subscription_expired', 'suspended'];

/** Administration des essais, offres et statuts clients. Chaque action est inscrite au journal d'audit. */
@Controller('admin/access')
export class AccessAdminController {
  constructor(private readonly access: AccessService, private readonly db: SupabaseService) {}

  @MinRole('admin') @Get('settings')
  async settings() {
    const [s, plans] = await Promise.all([this.access.settings(), this.db.admin.from('plans').select('id,code,name,interval,price_cents,currency,is_active,includes_all_channels').order('sort_order')]);
    return { settings: s, plans: plans.data ?? [] };
  }

  @MinRole('admin') @Put('settings')
  async saveSettings(@Body() raw: unknown, @Req() req: R) {
    const p = settingsBody.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    return this.access.saveSettings(req.user.id, p.data);
  }

  /** Clients avec statut et dates, calculés à l'instant présent (même fonction que pour l'accès réel). */
  @MinRole('support') @Get('users')
  async users(@Query('status') status?: string, @Query('q') q?: string) {
    const now = new Date();
    const db = this.db.admin;
    const [profiles, trials, subs, pays, plans] = await Promise.all([
      db.from('profiles').select('id,display_name,role,created_at,suspended_at,suspended_reason').order('created_at', { ascending: false }).limit(1000),
      db.from('trials').select('user_id,started_at,ends_at,plan_id').limit(5000),
      db.from('subscriptions').select('user_id,status,started_at,ends_at,plan_id').limit(5000),
      db.from('payments').select('user_id').eq('status', 'pending').gte('created_at', new Date(now.getTime() - 86_400_000).toISOString()).limit(5000),
      db.from('plans').select('id,name'),
    ]);
    if (profiles.error) throw new InternalServerErrorException('Lecture impossible (migration 0009 appliquée ?)');
    const emails = new Map<string, string>();
    for (let page = 1; page <= 5; page++) {
      const { data } = await db.auth.admin.listUsers({ page, perPage: 200 });
      for (const u of data?.users ?? []) emails.set(u.id, u.email ?? '');
      if ((data?.users.length ?? 0) < 200) break;
    }
    const by = <T extends { user_id: string }>(rows: T[] | null) => { const m = new Map<string, T[]>(); for (const r of rows ?? []) (m.get(r.user_id) ?? m.set(r.user_id, []).get(r.user_id)!).push(r); return m; };
    const tMap = by(trials.data as { user_id: string; started_at: string; ends_at: string; plan_id: string | null }[] | null);
    const sMap = by(subs.data as (SubRow & { user_id: string })[] | null);
    const pending = new Set((pays.data ?? []).map((r) => r.user_id as string));
    const planName = new Map((plans.data ?? []).map((p) => [p.id as string, p.name as string]));
    const needle = q?.trim().toLowerCase();

    const rows = (profiles.data ?? []).map((p) => {
      const st = accountState({ suspendedAt: p.suspended_at as string | null, trial: (tMap.get(p.id as string)?.[0] as TrialRow | undefined) ?? null, subscriptions: sMap.get(p.id as string) ?? [], pendingPayment: pending.has(p.id as string) }, now);
      return { id: p.id, email: emails.get(p.id as string) ?? null, displayName: p.display_name, role: p.role, createdAt: p.created_at, status: st.status, source: st.source,
        planId: st.planId, planName: st.planId ? (planName.get(st.planId) ?? null) : null, startedAt: st.startedAt, endsAt: st.endsAt, suspendedReason: p.suspended_reason };
    });
    return rows.filter((r) => (!status || r.status === status) && (!needle || (r.email ?? '').toLowerCase().includes(needle) || String(r.displayName ?? '').toLowerCase().includes(needle)));
  }

  @MinRole('admin') @Post('users/:id/grant')
  async grant(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = grantBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    return this.access.grant(req.user.id, id, p.data.planId, p.data.days, p.data.reason);
  }

  @MinRole('admin') @Post('users/:id/trial')
  async trial(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = trialBody.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const planId = p.data.planId ?? (await this.access.settings()).planId;
    if (!planId) throw new BadRequestException("Choisissez l'offre de l'essai");
    return this.access.startManualTrial(req.user.id, id, p.data.days, planId);
  }

  @MinRole('admin') @Post('users/:id/suspend')
  async suspend(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = suspendBody.safeParse(raw ?? {}); if (!p.success) throw new BadRequestException('Paramètres invalides');
    if (id === req.user.id) throw new BadRequestException('Vous ne pouvez pas suspendre votre propre compte');
    return this.access.setSuspended(req.user.id, id, true, p.data.reason);
  }

  @MinRole('admin') @Post('users/:id/unsuspend')
  unsuspend(@Param('id', new ParseUUIDPipe()) id: string, @Req() req: R) { return this.access.setSuspended(req.user.id, id, false); }

  @MinRole('admin') @Get('plans/:id/channels')
  async getPlanChannels(@Param('id', new ParseUUIDPipe()) id: string) {
    const [plan, rows] = await Promise.all([this.db.admin.from('plans').select('includes_all_channels').eq('id', id).maybeSingle(), this.db.admin.from('plan_channels').select('channel_id').eq('plan_id', id)]);
    if (!plan.data) throw new BadRequestException('Offre introuvable');
    return { includesAll: plan.data.includes_all_channels !== false, channelIds: (rows.data ?? []).map((r) => r.channel_id as string) };
  }

  @MinRole('admin') @Put('plans/:id/channels')
  async setPlanChannels(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown, @Req() req: R) {
    const p = planChannels.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    await this.access.setPlanChannels(req.user.id, id, p.data.includesAll, p.data.channelIds);
    return { ok: true };
  }
}

export { STATUSES };
