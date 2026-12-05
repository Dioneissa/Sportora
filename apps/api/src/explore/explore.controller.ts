import { BadRequestException, Controller, Get, InternalServerErrorException, Query } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';

const searchQuery = z.object({ q: z.string().trim().min(2).max(60) });

/** Caractères spéciaux du filtre ilike : on les neutralise pour que la saisie reste du texte. */
export const likeEscape = (s: string) => s.replace(/[\\%_,()*]/g, ' ').replace(/\s+/g, ' ').trim();

@Controller()
export class ExploreController {
  private popular: { at: number; data: unknown } | null = null;
  constructor(private readonly db: SupabaseService) {}

  /** Recherche d'équipes et de compétitions par nom. */
  @Public()
  @Get('search')
  async search(@Query() raw: Record<string, unknown>) {
    const p = searchQuery.safeParse(raw);
    if (!p.success) throw new BadRequestException('Saisissez au moins 2 caractères');
    const term = likeEscape(p.data.q);
    if (term.length < 2) return { teams: [], competitions: [] };
    const pattern = `%${term}%`;
    const [teams, comps] = await Promise.all([
      this.db.admin.from('teams').select('id,name,logo_url,sports(name,slug)').ilike('name', pattern).order('name').limit(10),
      this.db.admin.from('competitions').select('id,name,sports(name,slug)').ilike('name', pattern).order('name').limit(10),
    ]);
    if (teams.error || comps.error) throw new InternalServerErrorException('Recherche impossible');
    const sport = (s: unknown) => (s ?? {}) as { name?: string; slug?: string };
    return {
      teams: (teams.data ?? []).map((t) => ({ id: t.id, name: t.name, logoUrl: t.logo_url, sport: sport(t.sports).name ?? null })),
      competitions: (comps.data ?? []).map((c) => ({ id: c.id, name: c.name, sport: sport(c.sports).name ?? null })),
    };
  }

  /** Compétitions les plus actives (matchs en direct ou dans les 48 h). Mis en cache 60 s. */
  @Public()
  @Get('competitions/popular')
  async popularCompetitions() {
    if (this.popular && Date.now() - this.popular.at < 60_000) return this.popular.data;
    const from = new Date(Date.now() - 3 * 3600_000).toISOString();
    const to = new Date(Date.now() + 48 * 3600_000).toISOString();
    const { data, error } = await this.db.admin.from('matches')
      .select('status,competitions!inner(id,name,sports!inner(name,slug))')
      .or(`status.eq.live,and(starts_at.gte.${from},starts_at.lte.${to})`).limit(1000);
    if (error) throw new InternalServerErrorException('Lecture impossible');
    const count = new Map<string, { id: string; name: string; sport: string; matches: number; live: number }>();
    for (const m of data ?? []) {
      const c = m.competitions as unknown as { id: string; name: string; sports: { name: string } };
      const e = count.get(c.id) ?? { id: c.id, name: c.name, sport: c.sports.name, matches: 0, live: 0 };
      e.matches++;
      if (m.status === 'live') e.live++;
      count.set(c.id, e);
    }
    const out = [...count.values()].sort((a, b) => b.live - a.live || b.matches - a.matches).slice(0, 12);
    this.popular = { at: Date.now(), data: out };
    return out;
  }
}
