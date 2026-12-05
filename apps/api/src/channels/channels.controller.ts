import { Controller, Get, InternalServerErrorException, Post, Query } from '@nestjs/common';
import { MinRole, Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ChannelsService } from './channels.service.js';

@Controller('channels')
export class ChannelsController {
  constructor(private readonly db: SupabaseService, private readonly channels: ChannelsService) {}

  /** Chaînes de sport gratuites en ligne (dernier contrôle réussi). Option : ?country=FR */
  @Public()
  @Get()
  async list(@Query('country') country?: string) {
    let q = this.db.admin.from('live_channels').select('id,external_id,name,country,logo_url,stream_url,protocol')
      .eq('is_active', true).order('name');
    if (country && /^[A-Za-z]{2}$/.test(country)) q = q.eq('country', country.toUpperCase());
    const { data, error } = await q;
    if (error) throw new InternalServerErrorException('Lecture des chaînes impossible');
    return (data ?? []).map((c) => ({ id: c.id, name: c.name, country: c.country, logoUrl: c.logo_url, url: c.stream_url, protocol: c.protocol }));
  }

  @MinRole('admin')
  @Post('refresh')
  refresh() { return this.channels.refresh(); }
}
