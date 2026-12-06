import { BadRequestException, Controller, Get, InternalServerErrorException, Param, ParseUUIDPipe, Req } from '@nestjs/common';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import type { AuthUser } from '../auth/auth.guard.js';
import { AccessService } from '../access/access.service.js';
import { decideGate } from '../access/gate.js';
import { DEVICE_KEY_RE } from '../premium/entitlement.js';
import { PremiumService } from '../premium/premium.service.js';
import { resolveCountry, type GeoMode } from "./geo.js";
import { TvService } from '../tv/tv.service.js';
import { classify, type PlanTier, type StreamSource } from './rights.js';

type R = { user?: AuthUser; headers: Record<string, string | string[] | undefined>; protocol?: string; get?: (h: string) => string | undefined };

@Controller('matches/:id/streams')
export class StreamingController {
  constructor(private readonly db: SupabaseService, private readonly premium: PremiumService, private readonly tv: TvService, private readonly access: AccessService) {}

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

    // Accès RÉEL du client (abonnement OU essai, suspension), calculé maintenant avec l'horloge du serveur.
    const ent = req.user ? await this.access.resolve(req.user.id) : null;
    const entitled = !!ent?.entitled;
    // « requires_plan » ≠ free signifie Premium : tout abonnement actif et valide donne accès à tous les flux Premium.
    const tier: PlanTier = entitled ? 'yearly' : 'free';

    const mode: GeoMode = process.env.GEO_MODE === 'profile' ? 'profile' : 'header';
    const country = resolveCountry(req.headers, req.user?.country, mode);
    const { playable, external, locked, reason } = classify((data ?? []) as unknown as StreamSource[], country, tier);

    // Chaînes TV programmées pour ce match : mêmes règles (licence, pays, dates, abonnement) via le module TV.
    const origin = process.env.PUBLIC_API_URL?.replace(/\/$/, '') ?? `${req.protocol ?? 'https'}://${req.get?.('host') ?? ''}`;
    const tvPlay = await this.tv.matchPlayables(matchId, { userId: req.user?.id ?? null, country, tier, suspended: ent?.suspended ?? false, channelIds: ent?.channelIds ?? null }, origin);

    // Limite d'appareils : uniquement pour la lecture d'un flux Premium.
    const needsDevice = playable.some((s) => s.requires_plan !== 'free') || tvPlay.needsDevice;
    if (needsDevice && req.user && entitled) {
      const raw = req.headers['x-device-id'];
      const key = (Array.isArray(raw) ? raw[0] : raw) ?? '';
      if (!DEVICE_KEY_RE.test(key)) throw new BadRequestException('Identifiant d\'appareil requis pour un flux Premium');
      const plat = req.headers['x-device-platform'];
      await this.premium.authorizeDevice(req.user.id, key, (Array.isArray(plat) ? plat[0] : plat)?.slice(0, 40) ?? null, ent?.maxDevices ?? 2);
    }

    const sources = [
        ...playable.map((s) => ({ id: s.id, protocol: s.protocol, url: s.url, drm: s.drm_scheme ?? null })),
        ...tvPlay.sources,
    ];
    const lockedIds = [...locked, ...tvPlay.locked];
    // Décision unique « que proposer ? » (même fonction pour tous les sports et pour les chaînes) : voir access/gate.ts.
    const gate = decideGate({ loggedIn: !!req.user, status: ent?.status ?? null, entitled, trialOffered: (await this.access.trialOffer()).offered, playable: sources.length, locked: lockedIds.length });
    return {
      sources,
      officialLinks: external.map((s) => ({ id: s.id, url: s.url })),
      // Flux Premium non lisibles par ce visiteur : identifiants seulement, jamais d'URL.
      locked: lockedIds.map((id) => ({ id })),
      access: { loggedIn: !!req.user, premium: entitled, reason, status: ent?.status ?? null, gate },
    };
  }
}
