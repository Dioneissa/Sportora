import { Controller, Get, InternalServerErrorException, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { resolveCountry, type GeoMode } from "./geo.js";
import { selectSources, type PlanTier, type StreamSource } from './rights.js';

@Controller('matches/:id/streams')
export class StreamingController {
  constructor(private readonly db: SupabaseService) {}

  /** Renvoie uniquement les sources que l'utilisateur a le droit de lire (pays + abonnement). */
  @Get()
  async streams(@Param('id', ParseUUIDPipe) matchId: string, @Req() req: { user: AuthUser; headers: Record<string, string | string[] | undefined> }) {
    const { data, error } = await this.db.admin
      .from('stream_sources')
      .select('id,protocol,url,priority,is_active,requires_plan,drm_scheme,rights:broadcast_rights(allowed_countries,blocked_countries,valid_from,valid_until,license_reference)')
      .eq('match_id', matchId);
    if (error) throw new InternalServerErrorException('Lecture des sources impossible');

    const { data: sub } = await this.db.admin
      .from('subscriptions').select('plans(interval)')
      .eq('user_id', req.user.id).eq('status', 'active').limit(1).maybeSingle();
    const tier = ((sub as { plans?: { interval?: PlanTier } } | null)?.plans?.interval ?? 'free') as PlanTier;

    const mode: GeoMode = process.env.GEO_MODE === "profile" ? "profile" : "header";
    const country = resolveCountry(req.headers, req.user.country, mode);
    const { playable, external } = selectSources((data ?? []) as unknown as StreamSource[], country, tier);
    return {
      // La première source est la sélection automatique ; les suivantes servent de repli.
      sources: playable.map((s) => ({ id: s.id, protocol: s.protocol, url: s.url, drm: s.drm_scheme ?? null })),
      officialLinks: external.map((s) => ({ id: s.id, url: s.url })),
    };
  }
}
