import { checkAccess, type PlanTier, type StreamSource } from '../streaming/rights.js';

/**
 * Association match ↔ chaîne. RÈGLE : aucune correspondance n'est devinée.
 * Une chaîne n'est proposée que si (1) l'admin l'a liée à ce match (manuel) ou (2) une RÈGLE EXPLICITE de l'admin s'applique
 * (compétition, équipe ou diffuseur → chaîne) ; puis seulement si elle est dans les bouquets de l'utilisateur et autorisée
 * dans son pays (droits par chaîne, même moteur `checkAccess` que les autres flux).
 */
export interface MatchLite { id: string; competitionId: string | null; homeTeamId: string | null; awayTeamId: string | null; startsAt: string; broadcasters: string[] }

export interface ManualLink { matchId: string; channelId: string; validFrom?: string | null; validUntil?: string | null }
export type ChannelRule =
  | { id: string; kind: 'competition'; competitionId: string; channelId: string }
  | { id: string; kind: 'team'; teamId: string; channelId: string }
  | { id: string; kind: 'broadcaster'; name: string; channelId: string };

export interface ChannelInfo {
  id: string; name: string; bouquetIds: string[]; isActive: boolean;
  rights: StreamSource['rights'];
}

export interface Suggestion { channelId: string; channelName: string; origin: 'manual' | 'rule'; ruleId?: string }
export interface Excluded { channelId: string; reason: 'not_in_bouquet' | 'inactive' | 'no_license' | 'territory' | 'expired' | 'plan' | 'unknown_channel' }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function candidatesFor(
  match: MatchLite, links: ManualLink[], rules: ChannelRule[],
): { channelId: string; origin: 'manual' | 'rule'; ruleId?: string }[] {
  const now = Date.parse(match.startsAt);
  const out = new Map<string, { channelId: string; origin: 'manual' | 'rule'; ruleId?: string }>();
  for (const l of links) {
    if (l.matchId !== match.id) continue;
    if (l.validFrom && now < Date.parse(l.validFrom)) continue;
    if (l.validUntil && now > Date.parse(l.validUntil)) continue;
    out.set(l.channelId, { channelId: l.channelId, origin: 'manual' });
  }
  const bc = new Set(match.broadcasters.map(norm));
  for (const r of rules) {
    const hit = r.kind === 'competition' ? r.competitionId === match.competitionId
      : r.kind === 'team' ? r.teamId === match.homeTeamId || r.teamId === match.awayTeamId
      : bc.has(norm(r.name)); // égalité EXACTE du nom normalisé, jamais « contient »
    if (hit && !out.has(r.channelId)) out.set(r.channelId, { channelId: r.channelId, origin: 'rule', ruleId: r.id });
  }
  return [...out.values()];
}

export function suggestChannels(
  match: MatchLite, links: ManualLink[], rules: ChannelRule[], channels: Map<string, ChannelInfo>,
  user: { bouquets: Set<string>; country: string | null; tier: PlanTier }, now = new Date(),
): { suggestions: Suggestion[]; excluded: Excluded[] } {
  const suggestions: Suggestion[] = [], excluded: Excluded[] = [];
  for (const c of candidatesFor(match, links, rules)) {
    const ch = channels.get(c.channelId);
    if (!ch) { excluded.push({ channelId: c.channelId, reason: 'unknown_channel' }); continue; }
    if (!ch.bouquetIds.some((b) => user.bouquets.has(b))) { excluded.push({ channelId: ch.id, reason: 'not_in_bouquet' }); continue; }
    const verdict = checkAccess({ id: ch.id, protocol: 'hls', url: '', priority: 0, is_active: ch.isActive, requires_plan: 'free', rights: ch.rights }, user.country, user.tier, now);
    if (!verdict.ok) { excluded.push({ channelId: ch.id, reason: verdict.reason }); continue; }
    suggestions.push({ channelId: ch.id, channelName: ch.name, origin: c.origin, ruleId: c.ruleId });
  }
  // Manuel avant règle : le choix humain prime.
  suggestions.sort((a, b) => Number(b.origin === 'manual') - Number(a.origin === 'manual'));
  return { suggestions, excluded };
}
