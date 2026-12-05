import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AutoSyncService } from './auto-sync.service.js';
import { EspnProvider } from './espn.provider.js';
import { SportsDataService } from './sports-data.service.js';
import { TheSportsDbProvider } from './thesportsdb.provider.js';

@Module({
  controllers: [AdminController],
  providers: [SportsDataService, TheSportsDbProvider, EspnProvider, AutoSyncService],
  exports: [SportsDataService],
})
export class SportsDataModule {}
