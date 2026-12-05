import { BadRequestException, Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { MinRole, Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { CompetitionDataService } from '../competition-data/competition-data.service.js';
import { GoalClient } from './goal.client.js';
import { GoalContentService } from './goal-content.service.js';
import { GoalLiveService } from './goal-live.service.js';
import { GoalSyncService } from './goal-sync.service.js';

const track = z.object({ goalLeagueId: z.string().regex(/^[a-z0-9]{20,32}$/), priority: z.number().int().min(0).max(100).default(50), espnKey: z.string().regex(/^[a-z]+-[a-z0-9._]+$/).optional() });
const boost = z.object({ boost: z.number().int().min(0).max(100) });

/** Routes publiques en lecture (jamais d'appel GOAL par utilisateur : base + cache). */
@Controller()
export class GoalPublicController {
  constructor(private readonly content: GoalContentService, private readonly data: CompetitionDataService) {}

  @Public() @Get('teams/:id/squad')
  async squad(@Param('id', new ParseUUIDPipe()) id: string) { const r = await this.content.squad(id); if (!r) throw new NotFoundException('Équipe introuvable'); return r; }

  @Public() @Get('players/:id')
  async player(@Param('id', new ParseUUIDPipe()) id: string) { const r = await this.content.player(id); if (!r) throw new NotFoundException('Joueur introuvable'); return r; }

  @Public() @Get('matches/:id/videos')
  async videos(@Param('id', new ParseUUIDPipe()) id: string) { const r = await this.content.videos(id); if (!r) throw new NotFoundException('Match introuvable'); return r; }
}

/** Administration (rôle admin) : état du quota, compétitions suivies, priorités. */
@Controller('admin/goal')
export class GoalAdminController {
  constructor(private readonly goal: GoalClient, private readonly sync: GoalSyncService, private readonly live: GoalLiveService, private readonly db: SupabaseService) {}

  @MinRole('admin') @Get('status')
  async status() {
    const tracked = await this.sync.tracked();
    return { client: this.goal.status(), live: this.live.info, lastCycle: this.sync.lastCycle, tracked: tracked.map((t) => ({ id: t.id, name: t.name, goalId: t.goalId, priority: t.priority, espnKey: t.espnKey })) };
  }

  @MinRole('admin') @Post('track')
  async track(@Body() raw: unknown) {
    const p = track.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    try { return await this.sync.trackLeague(p.data.goalLeagueId, p.data.priority, p.data.espnKey); } catch (e) { throw new BadRequestException((e as Error).message); }
  }

  @MinRole('admin') @Post('untrack/:id')
  async untrack(@Param('id', new ParseUUIDPipe()) id: string) { await this.sync.untrack(id); return { ok: true }; }

  @MinRole('admin') @Post('sync')
  async runNow(@Query('force') force?: string) {
    return this.sync.runNow(force === '1');
  }

  @MinRole('admin') @Post('matches/:id/boost')
  async boost(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = boost.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { error } = await this.db.admin.from('matches').update({ track_boost: p.data.boost }).eq('id', id);
    if (error) throw new BadRequestException('Mise à jour impossible');
    return { ok: true };
  }
}
