// Réenregistre les réponses RÉELLES de GOAL API utilisées par les tests unitaires (src/goal/goal.spec.ts).
// Usage : node --env-file=.env test/goal-record-fixtures.mjs     (≈ 17 requêtes du quota quotidien ; les tableaux sont tronqués)
import { get } from './goal-discover.mjs';
const PL = 'cmr77dvkr005nrx06lp7rvp49', SN = 'cmr77dxbv00u6rx06gbg9vleb', GOREE = 'cmrjf1u3p9hqkt507cwudgrbc';
const today = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10), from = new Date(Date.now() - 4 * 864e5).toISOString().slice(0, 10);
await get(`/standings/${SN}`, 'sn-standings', 3);
await get(`/leagues/${PL}/top-scorers?limit=3`, 'pl-topscorers', 3);
const fx = await get(`/leagues/${PL}/fixtures?from=${from}&to=${to}&limit=50`, 'pl-fixtures-range', 6);
await get('/fixtures/live', 'fixtures-live', 5);
await get(`/leagues/${SN}/teams?limit=3`, 'sn-teams', 3);
await get(`/teams/${GOREE}/players?limit=3`, 'sn-team-players', 3);
await get('/videos/recent?limit=3', 'videos-all', 3);
const done = fx.j.data.find((m) => m.matchStatus === 'FINISHED');
if (done) {
  await get(`/fixtures/${done.id}`, 'pl-fixture', 3);
  await get(`/h2h/${done.homeTeamId}/${done.awayTeamId}`, 'pl-h2h', 3);
}
console.log('Fixtures réenregistrées. Relire le contenu avant de les commiter (données de tiers, aucune clé).');
