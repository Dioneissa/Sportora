import { Global, Module } from '@nestjs/common';
import { IptvModule } from '../iptv/iptv.module.js';
import { ActivationAdminController } from './activation-admin.controller.js';
import { ActivationService } from './activation.service.js';
import { CatalogService } from './catalog.service.js';
import { ConnectionsService } from './connections.service.js';
import { ExternalAdminController } from './external-admin.controller.js';
import { ExternalService } from './external.service.js';
import { PanelService } from './panel.service.js';
import { PanelTrialService } from './panel-trial.service.js';
import { DeviceController } from './device.controller.js';
import { DeviceService } from './device.service.js';
import { OffersService } from './offers.service.js';
import { PlayerController } from './player.controller.js';
import { PlayerService } from './player.service.js';
import { PurchaseService } from './purchase.service.js';

/** Lecteur IPTV par appareil : appareils, connexions Xtream/M3U, bouquets, activations, catalogue et lecture. */
@Global()
@Module({
  imports: [IptvModule],
  controllers: [DeviceController, PlayerController, ActivationAdminController, ExternalAdminController],
  providers: [DeviceService, ConnectionsService, OffersService, ActivationService, PurchaseService, ExternalService, PanelService, PanelTrialService, CatalogService, PlayerService],
  exports: [DeviceService, ActivationService, OffersService],
})
export class PlayerModule {}
