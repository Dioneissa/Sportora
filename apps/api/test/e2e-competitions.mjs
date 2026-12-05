// Vérifie le module compétitions/match contre une API réelle : node test/e2e-competitions.mjs
const API = process.env.API ?? 'http://localhost:3000';
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${n}${x ? ` — ${x}` : ''}`); if (!ok) failed++; };
const get = async (p) => { const r = await fetch(`${API}/v1${p}`); return [r.status, await r.json().catch(() => null)]; };

const [, comps] = await get('/competitions?sport=football');
const epl = comps.find((c) => c.name === 'English Premier League');
check('liste des compétitions', comps.length > 5 && !!epl, `${comps.length}`);
const [, st] = await get(`/competitions/${epl.id}/standings`);
const rows = st.groups[0]?.rows ?? [];
check('classement réel : 20 équipes, rang 1 = plus de points', rows.length === 20 && rows[0].points >= rows[1].points, `${rows[0]?.teamName} ${rows[0]?.points} pts, source ${st.source}`);
// Un championnat suivi via GOAL fournit domicile/extérieur et buteurs ; un championnat ESPN seul doit dire « non fourni ».
const laliga = comps.find((c) => c.name === 'Spanish LALIGA') ?? epl;
const [, home] = await get(`/competitions/${laliga.id}/standings?scope=home`);
check('domicile : indiqué non fourni si la source ne le fournit pas (jamais calculé à partir de données partielles)', home.source === 'goal' ? home.scopeAvailable === true : home.scopeAvailable === false && home.groups.length === 0, home.source);
const sc = (await get(`/competitions/${laliga.id}/scorers`))[1];
check('buteurs : indisponible explicite, ou fournis par la source officielle', sc.state === 'unavailable' || (sc.state === 'ok' && sc.source === 'goal'), sc.state);
const [, teams] = await get(`/competitions/${epl.id}/teams`);
check('équipes de la compétition', teams.length > 0, `${teams.length}`);

const [s400] = await get('/schedule?date=pas-une-date');
check('date invalide → 400', s400 === 400);
check('uuid invalide → 400', (await get('/matches/xyz/details'))[0] === 400);
check('match inconnu → 404', (await get('/matches/00000000-0000-4000-8000-000000000000/details'))[0] === 404);

const today = new Date().toISOString().slice(0, 10);
const [, day] = await get(`/schedule?date=${today}&tz=0`);
const fin = day.find((m) => m.status === 'finished' && m.competitions.sports.slug === 'football' && ['English Premier League', 'Spanish LALIGA', 'German Bundesliga', 'Italian Serie A', 'French Ligue 1'].includes(m.competitions.name))
  ?? day.find((m) => m.status === 'finished' && m.competitions.sports.slug === 'football');
check('programme du jour', day.length > 0, `${day.length} matchs`);
if (fin) {
  const [, d] = await get(`/matches/${fin.id}/details`);
  check(`détails ${fin.home.name}–${fin.away.name}`, d.state === 'ok' && ['espn', 'goal'].includes(d.source) && !!d.fetchedAt, d.state);
  check('couverture cohérente avec les données', d.data.coverage.stats === (d.data.teamStats.length > 0) && d.data.coverage.lineups === (d.data.lineups.length > 0));
  check('aucune statistique vide inventée', d.data.teamStats.every((r) => r.home !== null || r.away !== null));
  const [, d2] = await get(`/matches/${fin.id}/details`);
  check('2e appel servi par le cache (même horodatage)', Date.parse(d2.fetchedAt) === Date.parse(d.fetchedAt));
}
console.log(failed ? `\n${failed} ÉCHEC(S)` : '\nTOUT PASSE');
process.exit(failed ? 1 : 0);
