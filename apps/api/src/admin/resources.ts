import { z } from 'zod';
import type { Role } from '../auth/roles.js';

export interface ResourceConfig {
  table: string;
  /** Rôle minimal pour lire / écrire. */
  read: Role;
  write: Role | null; // null = lecture seule
  create: z.ZodObject;
  orderBy: string;
  /** Colonnes sensibles à ne pas inscrire dans le journal d'audit. */
  secretFields?: string[];
}

const uuid = z.string().uuid();
const country = z.string().regex(/^[A-Z]{2}$/);
const planTier = z.enum(['free', 'monthly', 'quarterly', 'yearly']);

export const RESOURCES: Record<string, ResourceConfig> = {
  sports: {
    table: 'sports', read: 'editor', write: 'admin', orderBy: 'name',
    create: z.object({ slug: z.string().regex(/^[a-z0-9-]+$/).max(40), name: z.string().min(1).max(60), icon: z.string().max(100).nullish(), is_active: z.boolean().optional() }).strict(),
  },
  competitions: {
    table: 'competitions', read: 'editor', write: 'editor', orderBy: 'name',
    create: z.object({ sport_id: uuid, name: z.string().min(1).max(120), country_code: country.nullish(), tier: z.number().int().min(1).max(10).optional(), is_amateur: z.boolean().optional() }).strict(),
  },
  teams: {
    table: 'teams', read: 'editor', write: 'editor', orderBy: 'name',
    create: z.object({ sport_id: uuid, name: z.string().min(1).max(120), short_name: z.string().max(30).nullish(), country_code: country.nullish(), logo_url: z.string().url().nullish() }).strict(),
  },
  matches: {
    table: 'matches', read: 'editor', write: 'editor', orderBy: 'starts_at',
    create: z.object({
      competition_id: uuid, home_team_id: uuid.nullish(), away_team_id: uuid.nullish(),
      starts_at: z.string().datetime({ offset: true }),
      status: z.enum(['scheduled', 'live', 'finished', 'postponed', 'cancelled']).optional(),
      home_score: z.number().int().min(0).nullish(), away_score: z.number().int().min(0).nullish(),
    }).strict(),
  },
  'data-providers': {
    table: 'data_providers', read: 'admin', write: 'admin', orderBy: 'priority',
    create: z.object({ code: z.string().regex(/^[a-z0-9_]+$/).max(40), name: z.string().min(1).max(80), is_active: z.boolean().optional(), priority: z.number().int().min(1).max(1000).optional() }).strict(),
  },
  'video-providers': {
    table: 'video_providers', read: 'admin', write: 'admin', orderBy: 'name',
    create: z.object({ code: z.string().regex(/^[a-z0-9_]+$/).max(40), name: z.string().min(1).max(80), is_active: z.boolean().optional() }).strict(),
  },
  'stream-sources': {
    table: 'stream_sources', read: 'admin', write: 'admin', orderBy: 'priority', secretFields: ['url'],
    create: z.object({
      match_id: uuid, provider_id: uuid, protocol: z.enum(['hls', 'dash', 'external_link']),
      url: z.string().url().max(2000).refine((u) => u.startsWith('https://'), 'URL https obligatoire'),
      drm_scheme: z.string().max(30).nullish(), priority: z.number().int().min(1).max(1000).optional(),
      is_active: z.boolean().optional(), requires_plan: planTier.optional(),
    }).strict(),
  },
  'broadcast-rights': {
    table: 'broadcast_rights', read: 'admin', write: 'admin', orderBy: 'valid_until',
    create: z.object({
      source_id: uuid, allowed_countries: z.array(country).max(250).optional(), blocked_countries: z.array(country).max(250).optional(),
      valid_from: z.string().datetime({ offset: true }).nullish(), valid_until: z.string().datetime({ offset: true }).nullish(),
      // Preuve de droit obligatoire : pas de licence documentée, pas de flux.
      license_reference: z.string().trim().min(5).max(300),
    }).strict(),
  },
  plans: {
    table: 'plans', read: 'admin', write: 'admin', orderBy: 'sort_order',
    create: z.object({
      code: z.string().regex(/^[a-z0-9_]+$/).max(40), name: z.string().min(1).max(60), interval: planTier,
      price_cents: z.number().int().min(0), currency: z.string().regex(/^[A-Z]{3}$/).optional(), is_premium: z.boolean().optional(),
      duration_days: z.number().int().min(1).max(3660).nullish(), description: z.string().max(300).nullish(),
      features: z.array(z.string().max(120)).max(12).optional(), is_active: z.boolean().optional(),
      sort_order: z.number().int().optional(), max_devices: z.number().int().min(1).max(20).optional(),
    }).strict(),
  },
  subscriptions: {
    table: 'subscriptions', read: 'admin', write: null, orderBy: 'started_at',
    create: z.object({}).strict(),
  },
  payments: {
    table: 'payments', read: 'admin', write: null, orderBy: 'created_at',
    create: z.object({}).strict(),
  },
  devices: {
    table: 'devices', read: 'admin', write: null, orderBy: 'last_seen_at',
    create: z.object({}).strict(),
  },
};
