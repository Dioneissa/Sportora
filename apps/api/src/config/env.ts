import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  CORS_ORIGINS: z.string().default(''),
  /** header = pays lu dans l'en-tête posé par le proxy/CDN (production) ; profile = pays déclaré (développement seulement). */
  GEO_MODE: z.enum(['header', 'profile']).default('header'),
  AUTO_SYNC: z.enum(['on', 'off']).default('on'),
  /** Nombre de proxys de confiance devant l'API (pour lire la vraie IP du client). */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
}).superRefine((v, ctx) => {
  // Le pays déclaré par l'utilisateur permettrait de contourner les restrictions territoriales : interdit en production.
  if (v.NODE_ENV === 'production' && v.GEO_MODE === 'profile') {
    ctx.addIssue({ code: 'custom', path: ['GEO_MODE'], message: 'GEO_MODE=profile est interdit en production' });
  }
  if (v.NODE_ENV === 'production' && v.CORS_ORIGINS.trim() === '') {
    ctx.addIssue({ code: 'custom', path: ['CORS_ORIGINS'], message: 'CORS_ORIGINS est obligatoire en production' });
  }
});

export type Env = z.infer<typeof schema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => `${i.path.join('.')} (${i.message})`).join(', ');
    throw new Error(`Configuration invalide : ${fields}`);
  }
  return parsed.data;
}
