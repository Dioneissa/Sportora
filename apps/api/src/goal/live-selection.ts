/** Sélection des matchs suivis en direct sur l'unique connexion WebSocket (plan gratuit : 25 abonnements). */
export const MAX_LIVE = 25;

export interface LiveCandidate {
  matchId: string; apiId: string; live: boolean; startsAt: number;
  compPriority: number; boost: number; followers: number;
}

/**
 * Ordre : (1) matchs déjà en cours avant ceux qui vont commencer, (2) priorité admin de la compétition,
 * (3) boost admin du match, (4) nombre de favoris (équipes + compétition), (5) heure de début.
 * Aucune sélection ne dépasse jamais MAX_LIVE.
 */
export function pickLive(c: LiveCandidate[], max = MAX_LIVE): LiveCandidate[] {
  return [...c].sort((a, b) =>
    Number(b.live) - Number(a.live) || b.compPriority - a.compPriority || b.boost - a.boost || b.followers - a.followers || a.startsAt - b.startsAt,
  ).slice(0, Math.min(max, MAX_LIVE));
}

/** Message WebSocket `match_update` → champs à écrire. Tolérant : tout champ absent/illisible est ignoré (rien d'inventé). */
export function parseMatchUpdate(msg: Record<string, any>): null | { apiId: string; status?: string; minute?: string; period?: string; home?: number; away?: number } { // eslint-disable-line @typescript-eslint/no-explicit-any
  const d = (msg?.data ?? msg) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const apiId = d?.match_id ?? d?.matchId; if (apiId === undefined || apiId === null || apiId === '') return null;
  const int = (v: unknown) => { if (v === null || v === undefined || v === '') return undefined; const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : undefined; };
  const out: { apiId: string; status?: string; minute?: string; period?: string; home?: number; away?: number } = { apiId: String(apiId) };
  if (typeof d.match_status === 'string') out.status = d.match_status;
  const m = d.clock?.minute ?? d.clock?.elapsed; if (m !== undefined && m !== null && String(m) !== '') out.minute = String(m);
  if (typeof d.clock?.period === 'string') out.period = d.clock.period;
  out.home = int(d.match_hometeam_score); out.away = int(d.match_awayteam_score);
  return out;
}

/**
 * Statut Sportora déduit d'un `match_status` WebSocket. Les valeurs du flux temps réel sont de type « 37 », « Half Time »,
 * « Finished » : on ne déduit un statut que si on le reconnaît (jamais un retour à « à venir » par défaut).
 */
export function wsStatus(s: string): 'live' | 'finished' | 'postponed' | 'cancelled' | null {
  const v = s.trim();
  if (!v) return null;
  if (/^\d+(\+\d+)?$/.test(v) || /half|break|extra|pen|live|in.?play/i.test(v) && !/finish/i.test(v)) return 'live';
  if (/^(finished|ft|aet|after pen|full.?time)/i.test(v)) return 'finished';
  if (/postpone|suspend|delay/i.test(v)) return 'postponed';
  if (/cancel|abandon/i.test(v)) return 'cancelled';
  return null;
}
