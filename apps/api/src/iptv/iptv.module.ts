import { Module } from '@nestjs/common';
import { IptvAdminController } from './iptv-admin.controller.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { IptvController } from './iptv.controller.js';

@Module({ controllers: [IptvController, IptvAdminController], providers: [IptvRelayService], exports: [IptvRelayService] })
export class IptvModule {}
