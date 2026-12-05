import { z } from 'zod';

/**
 * CONTRAT DES ENDPOINTS IPTV (schémas zod). Les contrôleurs NestJS seront écrits après validation, avec la migration.
 * Aucun champ de réponse ne contient d'identifiant, de mot de passe, d'URL de panel ou de clé : c'est testé (voir iptv.spec.ts).
 */
const uuid = z.string().uuid();

// ---------- côté utilisateur (préfixe /v1) ----------
export const iptvStatusResponse = z.object({
  situation: z.enum(['none', 'trial', 'premium']),
  trial: z.object({ possible: z.boolean(), denial: z.string().nullable(), expiresAt: z.string().nullable(), expired: z.boolean(), durationMinutes: z.number() }),
  needsLogin: z.boolean(),
});                                                           // GET  /iptv/status

export const activateTrialBody = z.object({ confirm: z.literal(true), panelId: uuid.optional() }).strict();   // POST /iptv/trial/activate  (confirm obligatoire)
export const activateTrialResponse = z.object({ ok: z.boolean(), reason: z.string().nullable(), message: z.string(), expiresAt: z.string().nullable() });

export const channelsQuery = z.object({
  q: z.string().trim().min(1).max(60).optional(), category: z.string().max(60).optional(),
  favorites: z.enum(['1']).optional(), limit: z.coerce.number().int().min(1).max(200).default(100), offset: z.coerce.number().int().min(0).default(0),
});                                                           // GET  /iptv/channels
export const channelView = z.object({ id: uuid, name: z.string(), category: z.string().nullable(), logoUrl: z.string().nullable(), isFavorite: z.boolean(), isSport: z.boolean() });

export const favoriteBody = z.object({ channelId: uuid }).strict(); // PUT/DELETE /iptv/favorites

export const matchChannelsResponse = z.object({
  cta: z.enum(['watch', 'offer_trial', 'offer_premium', 'login', 'none']),
  channels: z.array(z.object({ channelId: uuid, name: z.string(), origin: z.enum(['manual', 'rule']) })),
  /** Raison globale quand aucune chaîne n'est proposée : jamais de correspondance inventée. */
  reason: z.enum(['no_mapping', 'territory', 'not_in_bouquet', 'no_license', 'none']).nullable(),
});                                                           // GET  /matches/:id/iptv-channels

export const playbackResponse = z.object({
  /** URL Sportora signée et courte (jamais l'URL du panel) */
  playUrl: z.string().url(), expiresInSeconds: z.number(), sessionId: z.string(),
});                                                           // POST /iptv/channels/:id/playback
// GET /iptv/stream/:token  → relais (ou 302 si le panel fournit des URL à jeton) ; vérifie droits + session AVANT chaque lecture
// POST /iptv/sessions/:id/heartbeat, DELETE /iptv/sessions/:id  → limite de connexions simultanées

// ---------- administration (rôle admin, préfixe /v1/admin/iptv) ----------
export const panelCreate = z.object({
  name: z.string().min(1).max(80), adapter: z.string().regex(/^[a-z0-9-]+$/), baseUrl: z.string().url(),
  /** Secrets envoyés une seule fois, chiffrés côté serveur, jamais relus. */
  secrets: z.record(z.string(), z.string().min(1).max(500)), config: z.record(z.string(), z.unknown()).default({}), isActive: z.boolean().default(false),
}).strict();                                                  // POST /panels ; GET /panels (sans secrets) ; POST /panels/:id/test (healthCheck) ; POST /panels/:id/sync (bouquets+chaînes)

export const trialRulesBody = z.object({
  enabled: z.boolean(), durationMinutes: z.number().int().min(5).max(7 * 1440), bouquetIds: z.array(z.string()).max(50), maxConnections: z.number().int().min(1).max(5),
  maxTrialsPerUser: z.number().int().min(0).max(5), maxTrialsPerDevice: z.number().int().min(0).max(5), maxTrialsPerPhone: z.number().int().min(0).max(5),
  requireAccount: z.boolean(), requireVerifiedPhone: z.boolean(), cooldownDays: z.number().int().min(0).max(365), maxPerIpPerDay: z.number().int().min(1).max(50), maxTrialsPerHour: z.number().int().min(1).max(500),
}).strict();                                                  // GET/PUT /trial-rules

export const channelRuleBody = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('competition'), competitionId: uuid, channelId: uuid }).strict(),
  z.object({ kind: z.literal('team'), teamId: uuid, channelId: uuid }).strict(),
  z.object({ kind: z.literal('broadcaster'), name: z.string().min(2).max(80), channelId: uuid }).strict(),
]);                                                           // GET/POST/DELETE /channel-rules
export const manualLinkBody = z.object({ matchId: uuid, channelId: uuid, validFrom: z.string().nullish(), validUntil: z.string().nullish() }).strict(); // /match-links
export const channelRightsBody = z.object({
  allowedCountries: z.array(z.string().length(2)).max(250), blockedCountries: z.array(z.string().length(2)).max(250),
  validFrom: z.string().nullish(), validUntil: z.string().nullish(), licenseReference: z.string().min(1).max(200),
}).strict();                                                  // PUT /channels/:id/rights  (sans licence => chaîne refusée à la lecture)
export const planBouquetsBody = z.object({ planId: uuid, bouquetIds: z.array(z.string()).max(100) }).strict(); // PUT /plan-bouquets
// GET /trials (filtres statut), /accounts (actifs/expirés), /events (activations + erreurs API), /stats (essais → Premium)
