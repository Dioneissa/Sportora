import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { EspnProvider } from './espn.provider.js';
import { TheSportsDbProvider } from './thesportsdb.provider.js';
import type { NormalizedMatch, SportsDataProvider } from './types.js';

export interface SyncReport { fetched: number; created: number; updated: number; provider: string | null; errors: string[] }

@Injectable()
export class SportsDataService {
  private readonly log = new Logger(SportsDataService.name);
  private readonly providers: SportsDataProvider[];
  private readonly cache = new Map<string, { at: number; data: NormalizedMatch[]; provider: string }>();
  private static readonly TTL_MS = 60_000;

  constructor(private readonly db: SupabaseService, thesportsdb: TheSportsDbProvider, espn: EspnProvider) {
    // Ajouter ici d'autres fournisseurs : le premier qui répond est utilisé, les autres servent de repli.
    this.providers = [espn, thesportsdb].sort((a, b) => a.priority - b.priority);
  }

  /** Interroge les fournisseurs dans l'ordre de priorité ; bascule sur le suivant en cas d'échec. */
  async fetchWithFallback(date: string, sportSlug: string, errors: string[] = []) {
    const key = `${date}|${sportSlug}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < SportsDataService.TTL_MS) return { data: hit.data, provider: hit.provider };
    for (const p of this.providers) {
      try {
        const data = await p.fetchDay(date, sportSlug);
        if (data.length === 0 && p !== this.providers[this.providers.length - 1]) continue; // rien chez ce fournisseur : on tente le suivant
        this.cache.set(key, { at: Date.now(), data, provider: p.code });
        return { data, provider: p.code };
      } catch (e) {
        const msg = `${p.code}: ${(e as Error).message}`;
        this.log.warn(msg);
        errors.push(msg);
      }
    }
    return { data: [] as NormalizedMatch[], provider: null };
  }

  async sync(date: string, sportSlugs: string[]): Promise<SyncReport> {
    const report: SyncReport = { fetched: 0, created: 0, updated: 0, provider: null, errors: [] };
    const { data: sports } = await this.db.admin.from('sports').select('id,slug').in('slug', sportSlugs);
    const sportId = new Map((sports ?? []).map((s) => [s.slug as string, s.id as string]));

    for (const slug of sportSlugs) {
      const sid = sportId.get(slug);
      if (!sid) { report.errors.push(`sport inconnu: ${slug}`); continue; }
      const { data, provider } = await this.fetchWithFallback(date, slug, report.errors);
      report.provider = provider ?? report.provider;
      report.fetched += data.length;
      try {
        const r = await this.upsertBatch(data, sid);
        report.created += r.created; report.updated += r.updated;
      } catch (e) { report.errors.push(`${slug}: ${(e as Error).message}`); }
    }
    return report;
  }

  private static chunk<T>(a: T[], n = 150): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
    return out;
  }

  /** Retourne externalId -> id pour les lignes déjà connues, en requêtes groupées. */
  private async existingIds(table: 'competitions' | 'teams' | 'matches', provider: string, ids: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const part of SportsDataService.chunk(ids)) {
      const { data, error } = await this.db.admin.from(table).select(`id, ext:external_ids->>${provider}`).in(`external_ids->>${provider}`, part);
      if (error) throw new Error(error.message);
      for (const r of (data ?? []) as unknown as { id: string; ext: string }[]) map.set(r.ext, r.id);
    }
    return map;
  }

  /** Crée en une fois les compétitions/équipes manquantes ; retourne externalId -> id. */
  private async ensureRefs(table: 'competitions' | 'teams', provider: string, sportId: string,
    items: Map<string, { name: string; logoUrl?: string | null }>): Promise<Map<string, string>> {
    const map = await this.existingIds(table, provider, [...items.keys()]);
    const missing = [...items].filter(([k]) => !map.has(k));
    for (const part of SportsDataService.chunk(missing)) {
      const rows = part.map(([k, v]) => ({
        sport_id: sportId, name: v.name, external_ids: { [provider]: k },
        ...(table === 'teams' ? { logo_url: v.logoUrl ?? null } : {}),
      }));
      const ins = await this.db.admin.from(table).insert(rows).select(`id, ext:external_ids->>${provider}`);
      if (ins.error) throw new Error(ins.error.message);
      for (const r of (ins.data ?? []) as unknown as { id: string; ext: string }[]) map.set(r.ext, r.id);
    }
    return map;
  }

  private async upsertBatch(input: NormalizedMatch[], sportId: string): Promise<{ created: number; updated: number }> {
    const list = [...new Map(input.map((m) => [m.externalId, m])).values()]; // doublons éventuels entre ligues
    if (list.length === 0) return { created: 0, updated: 0 };
    const provider = list[0].provider;
    const comps = new Map<string, { name: string }>();
    const teams = new Map<string, { name: string; logoUrl?: string | null }>();
    for (const m of list) {
      comps.set(m.competition.externalId, { name: m.competition.name });
      teams.set(m.home.externalId, { name: m.home.name, logoUrl: m.home.logoUrl });
      teams.set(m.away.externalId, { name: m.away.name, logoUrl: m.away.logoUrl });
    }
    const [compIds, teamIds] = await Promise.all([
      this.ensureRefs('competitions', provider, sportId, comps),
      this.ensureRefs('teams', provider, sportId, teams),
    ]);
    const matchIds = await this.existingIds('matches', provider, list.map((m) => m.externalId));
    const now = new Date().toISOString();
    const toRow = (m: NormalizedMatch) => ({
      competition_id: compIds.get(m.competition.externalId), home_team_id: teamIds.get(m.home.externalId),
      away_team_id: teamIds.get(m.away.externalId), starts_at: m.startsAt, status: m.status,
      home_score: m.homeScore, away_score: m.awayScore, updated_at: now,
      ...(m.stats ? { stats: m.stats } : {}),
    });
    const toInsert = list.filter((m) => !matchIds.has(m.externalId)).map((m) => ({ ...toRow(m), external_ids: { [provider]: m.externalId } }));
    const toUpdate = list.filter((m) => matchIds.has(m.externalId)).map((m) => ({ id: matchIds.get(m.externalId), external_ids: { [provider]: m.externalId }, ...toRow(m) }));
    for (const part of SportsDataService.chunk(toInsert)) {
      const r = await this.db.admin.from('matches').insert(part);
      if (r.error) throw new Error(r.error.message);
    }
    for (const part of SportsDataService.chunk(toUpdate)) {
      const r = await this.db.admin.from('matches').upsert(part, { onConflict: 'id' });
      if (r.error) throw new Error(r.error.message);
    }
    return { created: toInsert.length, updated: toUpdate.length };
  }
}
