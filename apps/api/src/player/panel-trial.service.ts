import { Injectable, Logger } from '@nestjs/common';
import { ActivationService, type DeviceEntitlement, type TrialDenialReason } from './activation.service.js';
import { type DeviceRow, DeviceService } from './device.service.js';
import { ExternalService } from './external.service.js';
import { PanelService } from './panel.service.js';

const TEXT: Record<'panel_error' | 'busy', string> = {
  panel_error: "Le test n'a pas pu être créé pour le moment. Réessayez dans quelques minutes.",
  busy: 'Votre test est en cours de création. Patientez quelques secondes puis actualisez.',
};

/**
 * « Obtenir mon test gratuit » quand le test vient du panel : éligibilité décidée par le serveur, puis création d'UNE ligne de test chez le panel,
 * chiffrement dans l'espace des playlists externes, activation immédiate. Aucun code revendeur n'est touché ; aucun test n'est consommé si le panel échoue.
 */
@Injectable()
export class PanelTrialService {
  private readonly log = new Logger('PanelTrial');
  private readonly inflight = new Set<string>();   // un seul appel au panel à la fois par appareil : un double clic ne crée pas deux lignes
  constructor(private readonly activations: ActivationService, private readonly external: ExternalService, private readonly panel: PanelService, private readonly devices: DeviceService) {}

  async start(device: DeviceRow, ip: string | null, now = new Date()): Promise<{ started: boolean; denied?: { reason: TrialDenialReason; message: string }; entitlement: DeviceEntitlement }> {
    const t = await this.activations.trialStatus(device, ip, now);
    const deny = async (reason: TrialDenialReason, message: string) => ({ started: false, denied: { reason, message }, entitlement: await this.activations.entitlementFor(device, now) });
    if (t.state === 'active') return { started: false, entitlement: await this.activations.entitlementFor(device, now) };
    if (!t.panel || t.state !== 'available') return deny(t.reason ?? 'disabled', t.message ?? 'Test indisponible');
    if (this.inflight.has(device.id)) return deny('busy', TEXT.busy);
    this.inflight.add(device.id);
    try {
      let line;
      try { line = await this.panel.createLine({ packageId: t.panel.packageId, templateId: t.panel.templateId, country: t.panel.country, note: `SPORTORA test ${device.device_id.slice(0, 12)}` }); }
      catch (e) { this.log.warn(`création de la ligne de test refusée : ${(e as Error).message}`); return deny('panel_error', TEXT.panel_error); }
      try { await this.external.provisionTrial(device.id, line, { days: t.days, ipHash: this.devices.hashIp(ip) }, now); }
      catch (e) {
        // Ligne créée chez le panel mais inutilisable : on le trace (sans identifiant) pour que le revendeur puisse la supprimer.
        this.log.error(`ligne de test créée mais non activée (appareil ${device.device_id.slice(0, 8)}) : ${(e as Error).message}`);
        await this.devices.event(null, device.id, 'trial_failed', null, { why: 'ligne panel inutilisable' });
        return deny('panel_error', TEXT.panel_error);
      }
      return { started: true, entitlement: await this.activations.entitlementFor(device, now) };
    } finally { this.inflight.delete(device.id); }
  }
}
