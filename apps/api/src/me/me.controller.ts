import { BadRequestException, Body, Controller, Delete, Get, InternalServerErrorException, Param, ParseUUIDPipe, Patch, Put, Req } from '@nestjs/common';
import { z } from 'zod';
import type { AuthUser } from '../auth/auth.guard.js';
import { SupabaseService } from '../supabase/supabase.service.js';

type Req_ = { user: AuthUser };
const favorite = z.object({ kind: z.enum(['sport', 'team', 'competition']), refId: z.string().uuid() });
const profilePatch = z.object({ displayName: z.string().trim().min(1).max(60).optional(), countryCode: z.string().regex(/^[A-Za-z]{2}$/).optional(), preferredQuality: z.enum(["auto","1080p","720p","480p","360p"]).optional() });
const progress = z.object({ positionSeconds: z.number().int().min(0).max(60 * 60 * 24) });

/** Espace utilisateur. Le client serveur contourne la RLS : chaque requête filtre donc sur req.user.id. */
@Controller('me')
export class MeController {
  constructor(private readonly db: SupabaseService) {}

  @Get('profile')
  async profile(@Req() req: Req_) {
    const { data, error } = await this.db.admin.from('profiles').select('display_name,country_code,preferred_quality,role').eq('id', req.user.id).single();
    if (error) throw new InternalServerErrorException();
    return data;
  }

  /** Le rôle n'est jamais modifiable ici. Le pays est une préférence : il ne sert pas de preuve de territoire. */
  @Patch('profile')
  async updateProfile(@Req() req: Req_, @Body() raw: unknown) {
    const p = profilePatch.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const patch: Record<string, unknown> = {};
    if (p.data.displayName !== undefined) patch.display_name = p.data.displayName;
    if (p.data.countryCode !== undefined) patch.country_code = p.data.countryCode.toUpperCase();
    if (p.data.preferredQuality !== undefined) patch.preferred_quality = p.data.preferredQuality;
    if (Object.keys(patch).length === 0) throw new BadRequestException('Rien à modifier');
    const { error } = await this.db.admin.from('profiles').update(patch).eq('id', req.user.id);
    if (error) throw new InternalServerErrorException();
    return { ok: true };
  }

  @Get('favorites')
  async favorites(@Req() req: Req_) {
    const { data, error } = await this.db.admin.from('favorites').select('kind,ref_id').eq('user_id', req.user.id);
    if (error) throw new InternalServerErrorException();
    return data;
  }


  /** Favoris avec noms et prochain match de chaque équipe, pour l'écran « Favoris ». */
  @Get('favorites/details')
  async favoriteDetails(@Req() req: Req_) {
    const { data: favs, error } = await this.db.admin.from('favorites').select('kind,ref_id').eq('user_id', req.user.id);
    if (error) throw new InternalServerErrorException();
    const ids = (kind: string) => (favs ?? []).filter((f) => f.kind === kind).map((f) => f.ref_id as string);
    const [teamIds, compIds, sportIds] = [ids('team'), ids('competition'), ids('sport')];
    const [teams, comps, sports] = await Promise.all([
      teamIds.length ? this.db.admin.from('teams').select('id,name,logo_url').in('id', teamIds) : { data: [], error: null },
      compIds.length ? this.db.admin.from('competitions').select('id,name').in('id', compIds) : { data: [], error: null },
      sportIds.length ? this.db.admin.from('sports').select('id,slug,name').in('id', sportIds) : { data: [], error: null },
    ]);
    if (teams.error || comps.error || sports.error) throw new InternalServerErrorException();

    // Prochain match (en direct ou à venir) de chaque équipe suivie, en une seule requête.
    const next = new Map<string, { matchId: string; startsAt: string; status: string; opponent: string }>();
    if (teamIds.length) {
      const list = teamIds.join(',');
      const { data: ms } = await this.db.admin.from('matches')
        .select('id,starts_at,status,home_team_id,away_team_id,home:teams!home_team_id(name),away:teams!away_team_id(name)')
        .or(`home_team_id.in.(${list}),away_team_id.in.(${list})`)
        .in('status', ['live', 'scheduled'])
        .gte('starts_at', new Date(Date.now() - 3 * 3600_000).toISOString())
        .order('starts_at', { ascending: true }).limit(200);
      for (const m of ms ?? []) {
        for (const [tid, opp] of [[m.home_team_id, m.away], [m.away_team_id, m.home]] as const) {
          if (teamIds.includes(tid as string) && !next.has(tid as string)) {
            next.set(tid as string, { matchId: m.id as string, startsAt: m.starts_at as string, status: m.status as string,
              opponent: ((opp as unknown as { name?: string })?.name) ?? '' });
          }
        }
      }
    }
    return {
      teams: (teams.data ?? []).map((t) => ({ id: t.id, name: t.name, logoUrl: t.logo_url, next: next.get(t.id as string) ?? null })),
      competitions: comps.data ?? [],
      sports: sports.data ?? [],
    };
  }

  @Put('favorites')
  async addFavorite(@Req() req: Req_, @Body() raw: unknown) {
    const p = favorite.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { error } = await this.db.admin.from('favorites')
      .upsert({ user_id: req.user.id, kind: p.data.kind, ref_id: p.data.refId });
    if (error) throw new InternalServerErrorException();
    return { ok: true };
  }

  @Delete('favorites/:kind/:refId')
  async removeFavorite(@Req() req: Req_, @Param('kind') kind: string, @Param('refId', ParseUUIDPipe) refId: string) {
    if (!['sport', 'team', 'competition'].includes(kind)) throw new BadRequestException('Type invalide');
    const { error } = await this.db.admin.from('favorites').delete()
      .eq('user_id', req.user.id).eq('kind', kind).eq('ref_id', refId);
    if (error) throw new InternalServerErrorException();
    return { ok: true };
  }

  @Get('history')
  async history(@Req() req: Req_) {
    const { data, error } = await this.db.admin.from('watch_history')
      .select('match_id,position_seconds,updated_at').eq('user_id', req.user.id)
      .order('updated_at', { ascending: false }).limit(50);
    if (error) throw new InternalServerErrorException();
    return data;
  }

  /** Reprise de lecture : mémorise la position pour un match. */
  @Put('history/:matchId')
  async saveProgress(@Req() req: Req_, @Param('matchId', ParseUUIDPipe) matchId: string, @Body() raw: unknown) {
    const p = progress.safeParse(raw);
    if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { error } = await this.db.admin.from('watch_history').upsert(
      { user_id: req.user.id, match_id: matchId, position_seconds: p.data.positionSeconds, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,match_id' });
    if (error) throw new BadRequestException('Match introuvable');
    return { ok: true };
  }
}
