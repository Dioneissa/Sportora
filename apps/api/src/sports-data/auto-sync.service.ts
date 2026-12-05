import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { LEAGUES } from './espn.provider.js';
import { SportsDataService } from './sports-data.service.js';

/** Sports synchronisés automatiquement (tous ceux couverts par au moins un fournisseur). */
export const AUTO_SPORTS = ['football', 'basketball', 'tennis', 'mma', 'baseball', 'american-football', 'ice-hockey',
  'volleyball', 'rugby', 'cricket', 'boxing', 'handball'];

const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Met à jour les scores sans intervention : toutes les 60 s pour aujourd'hui (scores live),
 * et toutes les 15 min pour hier/demain (résultats tardifs, programme à venir).
 * Désactivable avec AUTO_SYNC=off. Un seul cycle à la fois (pas de chevauchement).
 */
@Injectable()
export class AutoSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(AutoSyncService.name);
  private timers: NodeJS.Timeout[] = [];
  private running = new Set<string>();

  constructor(private readonly data: SportsDataService) {}

  onModuleInit() {
    if ((process.env.AUTO_SYNC ?? 'on').toLowerCase() === 'off') { this.log.log('AUTO_SYNC=off : synchronisation automatique désactivée'); return; }
    const today = () => [iso(new Date())];
    const around = () => { const d = Date.now(); return [iso(new Date(d - 864e5)), iso(new Date(d + 864e5)), iso(new Date(d + 2 * 864e5))]; };
    // Cycle live : uniquement les sports couverts par ESPN (pas de limite stricte) ; TheSportsDB (clé démo limitée) seulement en cycle lent.
    const liveSports = AUTO_SPORTS.filter((s) => s in LEAGUES);
    this.every('today', 60_000, today, 3_000, liveSports);
    this.every('around', 15 * 60_000, () => [...today(), ...around()], 30_000, AUTO_SPORTS);
  }

  onModuleDestroy() { this.timers.forEach(clearInterval); }

  private every(name: string, ms: number, dates: () => string[], firstDelay: number, sports: string[]) {
    const tick = async () => {
      if (this.running.has(name)) return; // le cycle précédent n'est pas fini
      this.running.add(name);
      const t0 = Date.now();
      try {
        let fetched = 0, errors = 0;
        for (const d of dates()) { const r = await this.data.sync(d, sports); fetched += r.fetched; errors += r.errors.length; }
        this.log.log(`${name}: ${fetched} matchs, ${errors} erreurs, ${Date.now() - t0} ms`);
      } catch (e) { this.log.error(`${name}: ${(e as Error).message}`); }
      finally { this.running.delete(name); }
    };
    const first = setTimeout(tick, firstDelay); first.unref();
    const t = setInterval(tick, ms); t.unref();
    this.timers.push(t, first);
  }
}
