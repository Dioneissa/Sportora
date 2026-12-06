import { Global, Module } from '@nestjs/common';
import { AccessAdminController } from './access-admin.controller.js';
import { AccessController, TrialOfferController } from './access.controller.js';
import { AccessService } from './access.service.js';

/** Global : le lecteur, le catalogue TV et le relais s'appuient tous sur le même calcul d'accès. */
@Global()
@Module({ controllers: [AccessController, TrialOfferController, AccessAdminController], providers: [AccessService], exports: [AccessService] })
export class AccessModule {}
