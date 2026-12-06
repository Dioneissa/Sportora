import { BadRequestException, Controller, Get, InternalServerErrorException, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { DEVICE_KEY_RE, isEntitled } from '../premium/entitlement.js';
import { PremiumService } from '../premium/premium.service.js';
import { resolveCountry, type GeoMode } from "./geo.js";
import { IptvRelayService } from '../iptv/iptv-relay.service.js';
import { classify, type PlanTier, type StreamSource } from './rights.js';

type R = { user?: AuthUser; headers: Record<string, string | string[] | undefined>; protocol?: string; get?: (h: string) => string | undefined };

@Controller('matches/:id/streams')
export class StreamingController {
  constructor(private readonly db: SupabaseService, private readonly premium: PremiumService, private readonly iptv: IptvRelayService) {}

  /**
   * Accessible sans compte : un visiteur reçoit les flux gratuits et la liste (sans URL) des flux Premium.
   * Les URL des flux Premium ne sont renvoyées qu'après vérification en base de l'abonnement, du territoire
   * et de l'appareil. Aucune décision n'est prise côté client.
   */
  @Public()
  @Get()
  async streams(@Param('id', ParseUUIDPipe) matchId: string, @Req() req: R) {
    const { data, error } = await this.db.admin
      .from('stream_sources')
      .select('id,protocol,url,priority,is_active,requires_plan,drm_scheme,rights:broadcast_rights(allowed_countries,blocked_countries,valid_from,valid_until,license_reference)')
      .eq('match_id', matchId);
    if (error) throw new InternalServerErrorException('Lecture des sources impossible');

    const sub = req.user ? await this.premium.activeSubscription(req.user.id) : null;
    const entitled = isEntitled(sub);
    // « requires_plan » ≠ free signifie Premium : tout abonnement actif et valide donne accès à tous les flux Premium.
    const tier: PlanTier = entitled ? 'yearly' : 'free';

    const mode: GeoMode = process.env.GEO_MODE === 'profile' ? 'profile' : 'header';
    const country = resolveCountry(req.headers, req.user?.country, mode);
    // Chaînes IPTV liées au match : mêmes règles de droits (licence, pays, dates) et Premium obligatoire.
    const iptvChannels = await this.iptv.channelsForMatch(matchId);
    const iptvById = new Map(iptvChannels.map((c) => [c.id, c]));
    const all = [...((data ?? []) as unknown as StreamSource[]), ...iptvChannels];
    const { playable, external, locked, reason } = classify(all, country, tier);

    // Limite d'appareils : uniquement pour la lecture d'un flux Premium.
    const needsDevice = playable.some((s) => s.requires_plan !== 'free');
    if (needsDevice && req.user && sub) {
      const raw = req.headers['x-device-id'];
      const key = (Array.isArray(raw) ? raw[0] : raw) ?? '';
      if (!DEVICE_KEY_RE.test(key)) throw new BadRequestException('Identifiant d\'appareil requis pour un flux Premium');
      const plat = req.headers['x-device-platform'];
      await this.premium.authorizeDevice(req.user.id, key, (Array.isArray(plat) ? plat[0] : plat)?.slice(0, 40) ?? null, sub.plans?.max_devices ?? 2);
    }

    return {
      sources: playable.flatMap((s) => {
        const ch = iptvById.get(s.id);
        if (!ch) return [{ id: s.id, protocol: s.protocol, url: s.url, drm: s.drm_scheme ?? null }];
        // Chaîne IPTV : seulement pour un utilisateur connecté ; l'URL est un jeton Sportora, jamais celle du panel.
        if (!req.user) return [];
        const origin = process.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? `${req.protocol ?? 'https'}://${req.get?.('host') ?? ''}`;
        return [{ id: s.id, protocol: 'hls' as const, url: this.iptv.playbackUrl(origin, req.user.id, ch.channelId, country), drm: null, label: ch.name }];
      }),
      officialLinks: external.map((s) => ({ id: s.id, url: s.url })),
      // Flux Premium non lisibles par ce visiteur : identifiants seulement, jamais d'URL.
      locked: locked.map((id) => ({ id })),
      access: { loggedIn: !!req.user, premium: entitled, reason },
    };
  }
}
