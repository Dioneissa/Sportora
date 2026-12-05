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
