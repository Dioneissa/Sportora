import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, InternalServerErrorException,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req,
} from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.guard.js';
import { hasRole, MinRole, type Role } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { canChangeRole } from './permissions.js';
import { RESOURCES } from './resources.js';

type Req_ = { user: AuthUser };
const page = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) });
const roleBody = z.object({ role: z.enum(['user', 'support', 'editor', 'admin', 'super_admin']) });

@Controller('admin')
export class AdminApiController {
  constructor(private readonly db: SupabaseService) {}

  private async audit(actor: string, action: string, entity: string, entityId: string | null, meta: Record<string, unknown> = {}) {
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action, entity, entity_id: entityId, meta });
  }

  @MinRole('editor')
  @Get('stats')
  async stats() {
    const count = async (table: string, f?: (q: any) => any) => {
      let q: any = this.db.admin.from(table).select('*', { count: 'exact', head: true });
      if (f) q = f(q);
      const { count: c, error } = await q;
      if (error) throw new InternalServerErrorException();
      return c ?? 0;
    };
    const [users, matches, live, sources, subs, favorites] = await Promise.all([
      count('profiles'), count('matches'), count('matches', (q) => q.eq('status', 'live')),
      count('stream_sources', (q) => q.eq('is_active', true)), count('subscriptions', (q) => q.eq('status', 'active')),
      count('favorites'),
    ]);
    return { users, matches, liveMatches: live, activeSources: sources, activeSubscriptions: subs, favorites };
  }

  @MinRole('admin')
  @Get('users')
  async users(@Query() raw: Record<string, unknown>) {
    const p = page.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { data, error } = await this.db.admin.from('profiles')
      .select('id,display_name,country_code,role,created_at').order('created_at', { ascending: false })
      .range(p.data.offset, p.data.offset + p.data.limit - 1);
    if (error) throw new InternalServerErrorException();
    // Les e-mails sont dans auth.users : on les joint côté serveur, jamais exposés aux apps publiques.
    const emails = new Map<string, string>();
    const { data: list } = await this.db.admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    for (const u of list?.users ?? []) emails.set(u.id, u.email ?? '');
    return (data ?? []).map((u) => ({ ...u, email: emails.get(u.id) ?? null }));
  }

  @MinRole('admin')
  @Patch('users/:id/role')
  async setRole(@Req() req: Req_, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const b = roleBody.safeParse(raw);
    if (!b.success) throw new BadRequestException('Rôle invalide');
    const { data: target } = await this.db.admin.from('profiles').select('id,role').eq('id', id).maybeSingle();
    if (!target) throw new NotFoundException('Utilisateur introuvable');
    const check = canChangeRole(req.user, { id, role: target.role as Role }, b.data.role);
    if (!check.ok) throw new ForbiddenException(check.reason);
    const { error } = await this.db.admin.from('profiles').update({ role: b.data.role }).eq('id', id);
    if (error) throw new InternalServerErrorException();
    await this.audit(req.user.id, 'role_change', 'profiles', id, { from: target.role, to: b.data.role });
    return { ok: true };
  }

  @MinRole('admin')
  @Get('audit-logs')
  async auditLogs(@Query() raw: Record<string, unknown>) {
    const p = page.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { data, error } = await this.db.admin.from('audit_logs').select('*')
      .order('id', { ascending: false }).range(p.data.offset, p.data.offset + p.data.limit - 1);
    if (error) throw new InternalServerErrorException();
    return data;
  }

  // ---- Ressources génériques (liste blanche : resources.ts) ----
  private cfg(name: string, user: AuthUser, write: boolean) {
    const c = RESOURCES[name];
    if (!c) throw new NotFoundException('Ressource inconnue');
    const need = write ? c.write : c.read;
    if (need === null) throw new ForbiddenException('Ressource en lecture seule');
    if (!hasRole(user.role, need)) throw new ForbiddenException('Permissions insuffisantes');
    return c;
  }

  @Get('resources/:name')
  async list(@Req() req: Req_, @Param('name') name: string, @Query() raw: Record<string, unknown>) {
    const c = this.cfg(name, req.user, false);
    const p = page.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { data, error, count } = await this.db.admin.from(c.table).select('*', { count: 'exact' })
      .order(c.orderBy, { ascending: true }).range(p.data.offset, p.data.offset + p.data.limit - 1);
    if (error) throw new InternalServerErrorException();
    return { items: data, total: count ?? 0 };
  }

  @Post('resources/:name')
  async create(@Req() req: Req_, @Param('name') name: string, @Body() raw: unknown) {
    const c = this.cfg(name, req.user, true);
    const p = c.create.safeParse(raw);
    if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const { data, error } = await this.db.admin.from(c.table).insert(p.data).select('id').single();
    if (error) throw new BadRequestException('Création impossible (données en conflit ou références invalides)');
    await this.audit(req.user.id, 'create', c.table, data.id, { fields: Object.keys(p.data).filter((k) => !c.secretFields?.includes(k)) });
    return { id: data.id };
  }

  @Patch('resources/:name/:id')
  async update(@Req() req: Req_, @Param('name') name: string, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const c = this.cfg(name, req.user, true);
    const p = c.create.partial().safeParse(raw);
    if (!p.success) throw new BadRequestException(p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    if (Object.keys(p.data).length === 0) throw new BadRequestException('Rien à modifier');
    const { data, error } = await this.db.admin.from(c.table).update(p.data).eq('id', id).select('id');
    if (error) throw new BadRequestException('Modification impossible');
    if (!data?.length) throw new NotFoundException();
    await this.audit(req.user.id, 'update', c.table, id, { fields: Object.keys(p.data).filter((k) => !c.secretFields?.includes(k)) });
    return { ok: true };
  }

  @Delete('resources/:name/:id')
  async remove(@Req() req: Req_, @Param('name') name: string, @Param('id', ParseUUIDPipe) id: string) {
    const c = this.cfg(name, req.user, true);
    const { data, error } = await this.db.admin.from(c.table).delete().eq('id', id).select('id');
    if (error) throw new BadRequestException('Suppression impossible (des éléments en dépendent)');
    if (!data?.length) throw new NotFoundException();
    await this.audit(req.user.id, 'delete', c.table, id);
    return { ok: true };
  }
}
