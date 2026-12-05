// Découverte GOAL API : enregistre des réponses RÉELLES (tronquées) dans test/fixtures/goal/ et compte les requêtes.
// Usage : node --env-file=.env test/goal-discover.mjs <étape>   (chaque appel consomme du quota : plafond 45 requêtes par exécution)
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
const KEY = process.env.GOAL_API_KEY; if (!KEY) throw new Error('GOAL_API_KEY absente');
const BASE = 'https://api.goal-api.com/v1', DIR = new URL('./fixtures/goal/', import.meta.url);
mkdirSync(DIR, { recursive: true });
let used = 0, remaining = null;
export async function get(path, name, keep = 4) {
  if (used >= 45) throw new Error('plafond de requêtes de ce script atteint');
  used++;
  const r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(20000) });
  remaining = r.headers.get('x-ratelimit-remaining');
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  const slim = JSON.parse(JSON.stringify(j, (k, v) => (Array.isArray(v) && v.length > keep ? [...v.slice(0, keep), `__tronqué_${v.length}__`] : v)));
  writeFileSync(new URL(`${name}.json`, DIR), JSON.stringify({ path, status: r.status, data: slim }, null, 1));
  console.log(`${r.status} ${path} -> ${name}.json (reste ${remaining}) ${Array.isArray(j.data) ? `[${j.data.length}] total=${j.pagination?.total}` : ''}`);
  return { status: r.status, j };
}
export const load = (n) => JSON.parse(readFileSync(new URL(`${n}.json`, DIR), 'utf8')).data;
export const usedCount = () => used;
