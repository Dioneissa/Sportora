import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { z } from 'zod';
import { MinRole } from '../auth/roles.js';
import { SportsDataService } from './sports-data.service.js';

const body = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sports: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1).max(20),
});

@Controller('admin')
export class AdminController {
  constructor(private readonly data: SportsDataService) {}

  @MinRole('admin')
  @Post('sync')
  sync(@Body() raw: unknown) {
    const parsed = body.safeParse(raw);
    if (!parsed.success) throw new BadRequestException('Paramètres invalides');
    return this.data.sync(parsed.data.date, parsed.data.sports);
  }
}
