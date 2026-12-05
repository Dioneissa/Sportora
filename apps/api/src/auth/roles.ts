import { SetMetadata } from '@nestjs/common';

export type Role = 'user' | 'support' | 'editor' | 'admin' | 'super_admin';
export const ROLE_RANK: Record<Role, number> = {
  user: 0, support: 1, editor: 2, admin: 3, super_admin: 4,
};
export const ROLES_KEY = 'minRole';
/** Exige au minimum ce rôle (hiérarchique). */
export const MinRole = (role: Role) => SetMetadata(ROLES_KEY, role);
export const Public = () => SetMetadata('isPublic', true);

export function hasRole(actual: Role, required: Role): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}
