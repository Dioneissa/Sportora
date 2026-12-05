import { Controller, Get, InternalServerErrorException } from '@nestjs/common';
import { Public } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';

@Controller('sports')
export class SportsController {
  constructor(private readonly db: SupabaseService) {}

  @Public()
  @Get()
  async list() {
    const { data, error } = await this.db.admin
      .from('sports').select('id,slug,name,icon').eq('is_active', true).order('name');
    if (error) throw new InternalServerErrorException('Lecture des sports impossible');
    return data;
  }
}
