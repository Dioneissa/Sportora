import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';

/**
 * Liste blanche : chaînes de sport diffusées gratuitement et légalement par leurs éditeurs
 * (service public, chaînes FAST officielles, fédérations). Identifiants de l'annuaire iptv-org.
 * On ne diffuse JAMAIS une chaîne absente de cette liste, ni de flux nécessitant un referrer/user-agent spécial.
 */
export const OFFICIAL_FREE_CHANNELS = [
  'Teledeporte.es', 'Esport3.es', 'TRTSporYildiz.tr', 'JordanSport.jo', 'TVRSport.ro', 'ACCDigitalNetwork.us',
  'beINSPORTSXTRA.us', 'CricketGold.au', 'EurovisionSport.uk', 'FIFAPlusWomen.uk', 'FloHockey.us', 'FloRacing.us',
  'FUELTV.pt', 'SportsGrid.us', 'Stadium.us', 'talkSPORT.uk', 'WorldofFreesports.de', 'RacerSelect.us',
  'RACERInternational.pl', 'NHRATV.us', 'GloryKickboxing.us', 'Strongman.us', 'TraceSportStars.fr', 'SanMarinoRTVSport.sm',
];

const IPTV = 'https://iptv-org.github.io/api';
const getJson = async (path: string) => {
  const r = await fetch(`${IPTV}/${path}`, { signal: AbortSignal.timeout(90_000) });
  if (!r.ok) throw new Error(`iptv-org ${path} HTTP ${r.status}`);
  return r.json() as Promise<Record<string, any>[]>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** Un flux est « vivant » si la liste de lecture est valide ET si son premier segment vidéo est téléchargeable (pas de 403/blocage). */
export async function isAlive(url: string): Promise<boolean> {
  const get = (u: string, init?: RequestInit) => fetch(u, { ...init, signal: AbortSignal.timeout(10_000) });
  const firstUri = (text: string, base: string) => {
    const l = text.split('\n').map((x) => x.trim()).find((x) => x && !x.startsWith('#'));
    return l ? new URL(l, base).href : null;
  };
  try {
    const r = await get(url);
    if (!r.ok) return false;
    let text = await r.text();
    if (!text.includes('#EXTM3U')) return false;
    let base = url;
    let next = firstUri(text, base);
    if (next && /\.m3u8(\?|$)/.test(next)) { // liste maître -> liste média
      const sub = await get(next);
      if (!sub.ok) return false;
      text = await sub.text(); base = next; next = firstUri(text, base);
    }
    if (!next) return false;
    const seg = await get(next, { headers: { Range: 'bytes=0-2047' } });
    if (!(seg.ok || seg.status === 206)) return false;
    return (await seg.arrayBuffer()).byteLength > 500;
  } catch { return false; }
}

@Injectable()
export class ChannelsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ChannelsService.name);
  private timer?: NodeJS.Timeout;
  private refreshing = false;

  constructor(private readonly db: SupabaseService) {}

  onModuleInit() {
    if ((process.env.AUTO_SYNC ?? 'on').toLowerCase() === 'off') return;
    const first = setTimeout(() => void this.refresh(), 15_000); first.unref();
    this.timer = setInterval(() => void this.refresh(), 3 * 3600_000); this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async refresh(): Promise<{ checked: number; active: number; added: number }> {
    if (this.refreshing) return { checked: 0, active: 0, added: 0 };
    this.refreshing = true;
    try {
      const [channels, streams] = await Promise.all([getJson('channels.json'), getJson('streams.json')]);
      const wanted = new Set(OFFICIAL_FREE_CHANNELS);
      const info = new Map(channels.filter((c) => wanted.has(c.id) && !c.closed).map((c) => [c.id as string, c]));
      const rows: Record<string, unknown>[] = [];
      for (const [id, c] of info) {
        const candidates = streams.filter((s) => s.channel === id && /\.m3u8(\?|$)/.test(s.url) && !s.referrer && !s.user_agent && s.url.startsWith('https://'));
        let url: string | null = null;
        for (const s of candidates.slice(0, 3)) if (await isAlive(s.url)) { url = s.url; break; }
        rows.push({
          external_id: id, name: c.name, country: c.country ?? null, logo_url: c.logo ?? null,
          stream_url: url ?? candidates[0]?.url ?? '', is_active: url !== null, last_checked_at: new Date().toISOString(),
        });
      }
      const valid = rows.filter((r) => r.stream_url);
      const before = await this.db.admin.from('live_channels').select('id', { count: 'exact', head: true });
      if (valid.length) {
        const up = await this.db.admin.from('live_channels').upsert(valid, { onConflict: 'external_id' });
        if (up.error) throw new Error(up.error.message);
      }
      const active = valid.filter((r) => r.is_active).length;
      const added = Math.max(0, valid.length - (before.count ?? 0));
      this.log.log(`chaînes: ${valid.length} contrôlées, ${active} en ligne`);
      return { checked: valid.length, active, added };
    } catch (e) {
      this.log.error(`rafraîchissement des chaînes: ${(e as Error).message}`);
      return { checked: 0, active: 0, added: 0 };
    } finally { this.refreshing = false; }
  }
}
