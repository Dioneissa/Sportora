import { ROLE_RANK, type Role } from '../auth/roles.js';

/**
 * Qui peut changer le rôle de qui ?
 * - jamais son propre rôle ;
 * - seul un super_admin peut accorder/retirer les rôles admin et super_admin, ou modifier un admin/super_admin ;
 * - un admin gère uniquement user / support / editor.
 */
export function canChangeRole(actor: { id: string; role: Role }, target: { id: string; role: Role }, next: Role): { ok: true } | { ok: false; reason: string } {
  if (actor.id === target.id) return { ok: false, reason: 'Impossible de modifier son propre rôle' };
  if (ROLE_RANK[actor.role] < ROLE_RANK.admin) return { ok: false, reason: 'Permissions insuffisantes' };
  const privileged = (r: Role) => ROLE_RANK[r] >= ROLE_RANK.admin;
  if ((privileged(next) || privileged(target.role)) && actor.role !== 'super_admin') {
    return { ok: false, reason: 'Seul un super_admin gère les rôles admin' };
  }
  return { ok: true };
}
