import { BadRequestException, Controller, Get, InternalServerErrorException, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { CompetitionDataService } from './competition-data.service.js';

const listQuery = z.object({ sport: z.string().regex(/^[a-z0-9-]+$/).optional(), country: z.string().regex(/^[A-Za-z]{2}$/).optional() });
const matchesQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), tz: z.string().regex(/^[+-]?\d{1,2}(:\d{2})?$/).default('0') });
const scopeQuery = z.object({ scope: z.enum(['overall', 'home', 'away']).default('overall') });

/** « +2 » / « -03:30 » → décalage en minutes. */
const offsetMin = (tz: string) => { const m = /^([+-]?)(\d{1,2})(?::(\d{2}))?$/.exec(tz)!; return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)); };

@Controller()
export class CompetitionsController {
  constructor(private readonly db: SupabaseService, private readonly data: CompetitionDataService) {}

  @Public()
  @Get('competitions')
  async list(@Query() raw: Record<string, unknown>) {
    const p = listQuery.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    let q = this.db.admin.from('competitions').select('id,name,country_code,tier,logo_url,season_label,sports!inner(slug,name)').order('tier').order('name').limit(500);
    if (p.data.sport) q = q.eq('sports.slug', p.data.sport);
    if (p.data.country) q = q.eq('country_code', p.data.country.toUpperCase());
    const { data, error } = await q;
    if (error) throw new InternalServerErrorException('Lecture des compétitions impossible');
    return data;
  }

  @Public()
  @Get('competitions/:id')
  async one(@Param('id', new ParseUUIDPipe()) id: string) {
    const { data, error } = await this.db.admin.from('competitions').select('id,name,country_code,tier,logo_url,season_label,sports(slug,name)').eq('id', id).maybeSingle();
    if (error) throw new InternalServerErrorException('Lecture impossible');
    if (!data) throw new NotFoundException('Compétition introuvable');
    return data;
  }

  @Public()
  @Get('competitions/:id/standings')
  async standings(@Param('id', new ParseUUIDPipe()) id: string, @Query() raw: Record<string, unknown>) {
    const p = scopeQuery.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const env = await this.data.standings(id);
    if (!env) throw new NotFoundException('Compétition introuvable');
    const { data, ...rest } = env;
    const groups = data?.scopes[p.data.scope] ?? null;
    // La portée demandée peut être non fournie par la source : on le dit explicitement.
    return { ...rest, scope: p.data.scope, scopeAvailable: groups !== null, season: data?.season ?? null, groups: groups ?? [] };
  }

  /** Équipes d'une compétition : celles vues dans les matchs synchronisés (jamais une liste inventée). */
  @Public()
  @Get('competitions/:id/teams')
  async teams(@Param('id', new ParseUUIDPipe()) id: string) {
    const { data, error } = await this.db.admin.from('matches').select('home:teams!home_team_id(id,name,logo_url),away:teams!away_team_id(id,name,logo_url)').eq('competition_id', id).limit(1000);
    if (error) throw new InternalServerErrorException('Lecture impossible');
    const map = new Map<string, { id: string; name: string; logo_url: string | null }>();
    for (const r of data ?? []) for (const t of [r.home, r.away] as unknown as ({ id: string; name: string; logo_url: string | null } | null)[]) if (t) map.set(t.id, t);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Meilleurs buteurs/passeurs (source officielle GOAL, lue en base). Sans source : état « unavailable ». */
  @Public()
  @Get('competitions/:id/scorers')
  async scorers(@Param('id', new ParseUUIDPipe()) id: string) {
    const env = await this.data.scorers(id);
    if (!env) throw new NotFoundException('Compétition introuvable');
    return env.data ? { ...env, data: env.data.scorers } : { ...env, reason: 'Buteurs et passeurs non disponibles pour cette compétition.' };
  }

  @Public()
  @Get('matches/:id/details')
  async details(@Param('id', new ParseUUIDPipe()) id: string) {
    const env = await this.data.matchDetails(id);
    if (!env) throw new NotFoundException('Match introuvable');
    return env;
  }

  /** Matchs d'un jour calendaire dans le fuseau du client (tz = décalage UTC, ex. « +2 »). */
  @Public()
  @Get('schedule')
  async schedule(@Query() raw: Record<string, unknown>) {
    const p = matchesQuery.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const off = offsetMin(p.data.tz);
    if (Math.abs(off) > 14 * 60) throw new BadRequestException('Fuseau invalide');
    const start = new Date(Date.parse(`${p.data.date}T00:00:00Z`) - off * 60_000);
    if (Number.isNaN(start.getTime())) throw new BadRequestException('Date invalide');
    const end = new Date(start.getTime() + 86400_000);
    const { data, error } = await this.db.admin.from('matches')
      .select('id,starts_at,status,home_score,away_score,stats,competitions!inner(id,name,country_code,logo_url,tier,sports!inner(slug,name)),home:teams!home_team_id(id,name,logo_url),away:teams!away_team_id(id,name,logo_url)')
      .gte('starts_at', start.toISOString()).lt('starts_at', end.toISOString()).order('starts_at').limit(1000);
    if (error) throw new InternalServerErrorException('Lecture des matchs impossible');
    return data;
  }
}
