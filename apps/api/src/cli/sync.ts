// Usage : node --env-file=.env dist/cli/sync.js 2026-12-05 football,basketball
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module.js';
import { SportsDataService } from '../sports-data/sports-data.service.js';

const [date = new Date().toISOString().slice(0, 10), sports = 'football'] = process.argv.slice(2);
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['warn', 'error'] });
const report = await app.get(SportsDataService).sync(date, sports.split(','));
console.log(JSON.stringify(report, null, 2));
await app.close();
