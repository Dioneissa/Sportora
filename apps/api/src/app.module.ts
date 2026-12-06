import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AdminApiController } from "./admin/admin-api.controller.js";
import { AuthGuard } from './auth/auth.guard.js';
import { validateEnv } from './config/env.js';
import { CompetitionsController } from './competition-data/competitions.controller.js';
import { AdminPremiumController } from './premium/admin-premium.controller.js';
import { PremiumController } from './premium/premium.controller.js';
import { PremiumService } from './premium/premium.service.js';
import { ExploreController } from './explore/explore.controller.js';
import { HealthController } from './health/health.controller.js';
import { MatchesController } from './matches/matches.controller.js';
import { MeController } from "./me/me.controller.js";
import { ChannelsController } from './channels/channels.controller.js';
import { ChannelsService } from './channels/channels.service.js';
import { AccessModule } from './access/access.module.js';
import { GoalModule } from './goal/goal.module.js';
import { IptvModule } from './iptv/iptv.module.js';
import { PlayerModule } from './player/player.module.js';
import { TvController } from './tv/tv.controller.js';
import { TvService } from './tv/tv.service.js';
import { SportsDataModule } from "./sports-data/sports-data.module.js";
import { SportsController } from './sports/sports.controller.js';
import { StreamingController } from './streaming/streaming.controller.js';
import { SupabaseModule } from './supabase/supabase.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    SupabaseModule,
    SportsDataModule,
    GoalModule,
    AccessModule,
    IptvModule,
    PlayerModule,
  ],
  controllers: [SportsController, MatchesController, StreamingController, MeController, AdminApiController, ChannelsController, HealthController, ExploreController, CompetitionsController, PremiumController, AdminPremiumController, TvController],
  providers: [
    ChannelsService, PremiumService, TvService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
