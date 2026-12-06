import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SupabaseService } from '../supabase/supabase.service.js';
import { hasRole, ROLES_KEY, type Role } from './roles.js';

export interface AuthUser { id: string; role: Role; country?: string | null; email?: string | null }

/** Garde globale : jeton Supabase obligatoire, sauf routes @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly supabase: SupabaseService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', targets);
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers['authorization'];
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;

    if (token) {
      const { data, error } = await this.supabase.admin.auth.getUser(token);
      if (!error && data.user) {
        const { data: profile } = await this.supabase.admin
          .from('profiles').select('role,country_code').eq('id', data.user.id).single();
        req.user = {
          id: data.user.id,
          role: (profile?.role ?? 'user') as Role,
          country: profile?.country_code ?? null,
          email: data.user.email ?? null,
        } satisfies AuthUser;
      } else if (!isPublic) {
        throw new UnauthorizedException('Jeton invalide');
      }
    } else if (!isPublic) {
      throw new UnauthorizedException('Authentification requise');
    }

    const required = this.reflector.getAllAndOverride<Role | undefined>(ROLES_KEY, targets);
    if (required && !(req.user && hasRole(req.user.role, required))) {
      throw new ForbiddenException('Permissions insuffisantes');
    }
    return true;
  }
}
