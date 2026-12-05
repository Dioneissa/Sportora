import { Module } from '@nestjs/common';
import { CompetitionDataService } from '../competition-data/competition-data.service.js';
import { EspnDetailProvider } from '../competition-data/espn-detail.provider.js';
import { GoalClient } from './goal.client.js';
import { GoalContentService } from './goal-content.service.js';
import { GoalDetailProvider } from './goal-detail.provider.js';
import { GoalLiveService } from './goal-live.service.js';
import { GoalSyncService } from './goal-sync.service.js';
import { GoalAdminController, GoalPublicController } from './goal.controller.js';

@Module({
  controllers: [GoalPublicController, GoalAdminController],
  providers: [GoalClient, GoalDetailProvider, GoalSyncService, GoalLiveService, GoalContentService, EspnDetailProvider, CompetitionDataService],
  exports: [GoalClient, GoalDetailProvider, GoalSyncService, CompetitionDataService, EspnDetailProvider],
})
export class GoalModule {}
