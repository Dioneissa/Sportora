import { describe, expect, it } from 'vitest';
import { canChangeRole } from './permissions.js';
import { RESOURCES } from './resources.js';

const a = (role: any, id = 'a') => ({ id, role });

describe('canChangeRole', () => {
  it('refuse de modifier son propre rôle', () => expect(canChangeRole(a('super_admin', 'x'), a('user', 'x'), 'admin').ok).toBe(false));
  it('un admin gère user/support/editor', () => expect(canChangeRole(a('admin'), a('user', 'b'), 'editor').ok).toBe(true));
  it('un admin ne peut pas créer un admin', () => expect(canChangeRole(a('admin'), a('user', 'b'), 'admin').ok).toBe(false));
  it('un admin ne peut pas rétrograder un admin', () => expect(canChangeRole(a('admin'), a('admin', 'b'), 'user').ok).toBe(false));
  it('un super_admin peut tout faire sur les autres', () => expect(canChangeRole(a('super_admin'), a('admin', 'b'), 'user').ok).toBe(true));
  it('un editor ou user ne peut rien changer', () => {
    expect(canChangeRole(a('editor'), a('user', 'b'), 'support').ok).toBe(false);
    expect(canChangeRole(a('user'), a('user', 'b'), 'support').ok).toBe(false);
  });
});

describe('ressources admin', () => {
  it('une licence vide est refusée', () => {
    const base = { source_id: '11111111-1111-4111-8111-111111111111', license_reference: '   ' };
    expect(RESOURCES['broadcast-rights'].create.safeParse(base).success).toBe(false);
    expect(RESOURCES['broadcast-rights'].create.safeParse({ ...base, license_reference: 'CONTRAT-2026-014' }).success).toBe(true);
  });
  it('une source vidéo exige https et refuse les champs inconnus', () => {
    const ok = { match_id: '11111111-1111-4111-8111-111111111111', provider_id: '22222222-2222-4222-8222-222222222222', protocol: 'hls', url: 'https://cdn.example/x.m3u8' };
    const s = RESOURCES['stream-sources'].create;
    expect(s.safeParse(ok).success).toBe(true);
    expect(s.safeParse({ ...ok, url: 'http://cdn.example/x.m3u8' }).success).toBe(false);
    expect(s.safeParse({ ...ok, id: 'forge' }).success).toBe(false);
  });
  it('les abonnements sont en lecture seule', () => expect(RESOURCES.subscriptions.write).toBeNull());
});
