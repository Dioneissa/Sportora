import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import { GoalClient, GoalUnavailable } from './goal.client.js';
import { normalizeGoalPlayers, normalizeGoalVideos } from './goal.normalize.js';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const H = 3600_000;

export interface Env<T> { state: 'ok' | 'unavailable' | 'error'; source: string | null; fetchedAt: string | null; data: T | null; reason?: string }

/** Effectifs, joueurs et résumés vidéo : lus en base ; GOAL n'est interrogé qu'au rafraîchissement (cache 24 h / 1 h). */
@Injectable()
export class GoalContentService {
  private readonly videoChecked = new Map<string, number>();
  constructor(private readonly db: SupabaseService, private readonly goal: GoalClient) {}

  async squad(teamId: string): Promise<(Env<Obj[]> & { team: Obj }) | null> {
    const { data: team } = await this.db.admin.from('teams').select('id,name,logo_url,venue,founded,roster_fetched_at,external_ids').eq('id', teamId).maybeSingle();
    if (!team) return null;
    const goalId = (team.external_ids as Obj)?.goal as string | undefined;
    let error = false;
    const fresh = team.roster_fetched_at && Date.now() - Date.parse(team.roster_fetched_at as string) < 24 * H;
    if (goalId && !fresh && this.goal.enabled()) {
      try {
        const r = await this.goal.get<{ data?: Obj[] }>(`/teams/${goalId}/players?limit=100`, { priority: 'normal', ttlMs: 6 * H });
        if (r.status === 200) {
          const list = normalizeGoalPlayers(r.body?.data ?? []);
          const now = new Date().toISOString();
          for (const p of list) {
            const row = { team_id: teamId, name: p.name, position: p.position, photo_url: p.photoUrl, nationality: p.nationality, shirt_number: p.number,
              birth_date: p.birthDate && /^\d{4}-\d{2}-\d{2}$/.test(p.birthDate) ? p.birthDate : null, stats: p.stats, fetched_at: now };
            const { data: ex } = await this.db.admin.from('players').select('id').eq('external_ids->>goal', p.externalId).maybeSingle();
            if (ex) await this.db.admin.from('players').update(row).eq('id', ex.id);
            else await this.db.admin.from('players').insert({ ...row, external_ids: { goal: p.externalId } });
          }
          await this.db.admin.from('teams').update({ roster_fetched_at: now }).eq('id', teamId);
        }
      } catch (e) { error = !(e instanceof GoalUnavailable && e.reason === 'quota'); }
    }
    const { data: players } = await this.db.admin.from('players').select('id,name,position,photo_url,nationality,shirt_number,birth_date,stats,fetched_at').eq('team_id', teamId).order('name');
    const list = players ?? [];
    return {
      state: list.length ? 'ok' : error ? 'error' : 'unavailable', source: list.length ? 'goal' : null,
      fetchedAt: list.length ? (list[0].fetched_at as string | null) : null,
      data: list.length ? list : null,
      reason: list.length ? undefined : "Effectif non disponible pour cette équipe.",
      team: { id: team.id, name: team.name, logo_url: team.logo_url, venue: team.venue ?? null, founded: team.founded ?? null },
    };
  }

  async player(id: string): Promise<Obj | null> {
    const { data } = await this.db.admin.from('players').select('id,name,position,photo_url,nationality,shirt_number,birth_date,stats,fetched_at,teams(id,name,logo_url)').eq('id', id).maybeSingle();
    return data ?? null;
  }

  /** Résumés vidéo (« highlights ») : liens externes, JAMAIS un direct. Rafraîchis au plus 1 fois/heure, seulement pour un match récent. */
  async videos(matchId: string): Promise<Env<Obj[]> | null> {
    const { data: m } = await this.db.admin.from('matches').select('id,status,starts_at,external_ids').eq('id', matchId).maybeSingle();
    if (!m) return null;
    const goalId = (m.external_ids as Obj)?.goal as string | undefined;
    const recent = m.status === 'finished' && Date.now() - Date.parse(m.starts_at as string) < 3 * 86400_000;
    if (goalId && recent && this.goal.enabled() && Date.now() - (this.videoChecked.get(matchId) ?? 0) > H) {
      this.videoChecked.set(matchId, Date.now());
      try {
        const r = await this.goal.get<{ data?: Obj[] }>(`/videos/match/${goalId}`, { priority: 'low', ttlMs: H });
        if (r.status === 200) {
          const vids = normalizeGoalVideos(r.body?.data ?? []);
          if (vids.length) await this.db.admin.from('videos').upsert(vids.map((v) => ({ match_id: matchId, provider: 'goal', external_id: v.externalId, title: v.title, url: v.url, host: v.host, kind: 'highlight', published_at: v.publishedAt })), { onConflict: 'provider,external_id' });
        }
      } catch { /* quota/réseau : on sert ce qui est en base */ }
    }
    const { data } = await this.db.admin.from('videos').select('id,title,url,host,kind,published_at').eq('match_id', matchId).order('published_at', { ascending: false });
    const list = data ?? [];
    return { state: list.length ? 'ok' : 'unavailable', source: list.length ? 'goal' : null, fetchedAt: null, data: list.length ? list : null,
      reason: list.length ? undefined : 'Aucun résumé vidéo disponible pour ce match.' };
  }
}
