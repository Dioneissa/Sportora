import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';

@Controller('health')
export class HealthController {
  constructor(private readonly db: SupabaseService) {}

  /** Sonde de vivacité : le processus répond. */
  @Public() @SkipThrottle() @Get()
  live() { return { status: 'ok' }; }

  /** Sonde de disponibilité : la base répond (utilisée par l'orchestrateur avant d'envoyer du trafic). */
  @Public() @SkipThrottle() @Get('ready')
  async ready() {
    const { error } = await this.db.admin.from('sports').select('id').limit(1);
    if (error) throw new ServiceUnavailableException({ status: 'down', db: false });
    return { status: 'ok', db: true };
  }
}
