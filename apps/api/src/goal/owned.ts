/**
 * Compétitions « possédées » par GOAL : clés ESPN (ex. `soccer-eng.1`) que le fournisseur ESPN ne doit plus
 * alimenter, pour éviter les doublons de matchs. Rempli par GoalSyncService à partir de la base.
 */
export const goalOwnedEspnKeys = new Set<string>();

/** Nom normalisé pour rapprocher une équipe/compétition entre fournisseurs (accents, ponctuation, FC/AFC…). */
export function normName(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/).filter((t) => t && !['fc', 'afc', 'cf', 'sc', 'ac', 'as', 'the', 'club', 'de', 'cd', 'ud', 'sk', 'fk', 'ssc', 'us', 'rc'].includes(t)).join(' ');
}
