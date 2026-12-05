import { BadRequestException, Controller, Get, InternalServerErrorException, Query } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';

const query = z.object({
  status: z.enum(['scheduled', 'live', 'finished', 'postponed', 'cancelled']).optional(),
  sport: z.string().regex(/^[a-z0-9-]+$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  competition: z.string().uuid().optional(),
  team: z.string().uuid().optional(),
});

@Controller('matches')
export class MatchesController {
  /** Cache court : la liste publique est identique pour tous et les scores bougent à la minute. */
  private readonly cache = new Map<string, { at: number; data: unknown }>();
  private static readonly TTL_MS = 5_000;

  constructor(private readonly db: SupabaseService) {}

  @Public()
  @Get()
  async list(@Query() raw: Record<string, unknown>) {
    const parsed = query.safeParse(raw);
    if (!parsed.success) throw new BadRequestException('Paramètres invalides');
    const { status, sport, limit, competition, team } = parsed.data;
    const key = `${status ?? ''}|${sport ?? ''}|${limit}|${competition ?? ''}|${team ?? ''}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < MatchesController.TTL_MS) return hit.data;

    let q = this.db.admin
      .from('matches')
      .select('id,starts_at,status,home_score,away_score,stats,competitions!inner(id,name,sports!inner(slug)),home:teams!home_team_id(id,name,logo_url),away:teams!away_team_id(id,name,logo_url)')
      .order('starts_at', { ascending: true })
      .limit(limit);
    if (status) q = q.eq('status', status);
    // Filtre par compétition ou équipe : les 7 derniers jours et à venir. Sinon (accueil) : en direct + commencés depuis < 6 h ou à venir.
    if (competition) q = q.eq('competition_id', competition);
    if (team) q = q.or(`home_team_id.eq.${team},away_team_id.eq.${team}`);
    if (!status) {
      if (competition || team) q = q.gte('starts_at', new Date(Date.now() - 7 * 86400_000).toISOString());
      else q = q.or(`status.eq.live,starts_at.gte.${new Date(Date.now() - 6 * 3600_000).toISOString()}`);
    }
    if (sport) q = q.eq('competitions.sports.slug', sport);

    const { data, error } = await q;
    if (error) throw new InternalServerErrorException('Lecture des matchs impossible');
    if (this.cache.size > 200) this.cache.clear(); // borne la mémoire
    this.cache.set(key, { at: Date.now(), data });
    return data;
  }
}
