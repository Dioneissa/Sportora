import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.js';

const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k'.repeat(30) };

describe('validateEnv', () => {
  it('accepte une config de développement minimale', () => {
    expect(validateEnv(base)).toMatchObject({ NODE_ENV: 'development', GEO_MODE: 'header', AUTO_SYNC: 'on', PORT: 3000 });
  });
  it('refuse GEO_MODE=profile en production (contournement des territoires)', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production', CORS_ORIGINS: 'https://a.com', GEO_MODE: 'profile' })).toThrow(/GEO_MODE/);
  });
  it('exige CORS_ORIGINS en production', () => {
    expect(() => validateEnv({ ...base, NODE_ENV: 'production' })).toThrow(/CORS_ORIGINS/);
  });
  it('accepte une config de production correcte', () => {
    expect(validateEnv({ ...base, NODE_ENV: 'production', CORS_ORIGINS: 'https://a.com' }).GEO_MODE).toBe('header');
  });
  it('refuse une clé trop courte ou une URL invalide', () => {
    expect(() => validateEnv({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'court' })).toThrow();
    expect(() => validateEnv({ ...base, SUPABASE_URL: 'pas-une-url' })).toThrow();
  });
});
