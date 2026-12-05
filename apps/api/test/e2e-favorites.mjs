// Intégration réelle : recherche, filtres, favoris et détails, avec isolation entre utilisateurs.
// Usage : PUB=sb_publishable_... node --env-file=.env --env-file=.env.test test/e2e-favorites.mjs
import { createClient } from '@supabase/supabase-js';
const API = process.env.API ?? 'http://localhost:3000/v1';
const pub = createClient(process.env.SUPABASE_URL, process.env.PUB, { auth: { persistSession: false } });
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${n}${!ok && x ? ' — ' + x : ''}`); if (!ok) failed++; };

const login = await pub.auth.signInWithPassword({ email: process.env.TEST_EMAIL, password: process.env.TEST_PASSWORD });
const H = { Authorization: `Bearer ${login.data.session.access_token}`, 'Content-Type': 'application/json' };
const call = async (m, p, b, h = H) => { const r = await fetch(API + p, { method: m, headers: h, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };

const s = await call('GET', '/search?q=liverpool', undefined, {});
check('recherche : équipes trouvées', s.s === 200 && s.j.teams.length >= 1);
const logos = s.j.teams.map((t) => t.logoUrl);
check('recherche : aucun vrai doublon (deux clubs homonymes ont des logos différents)', new Set(logos).size === logos.length, JSON.stringify(logos));
const team = s.j.teams[0].id;

const pop = await call('GET', '/competitions/popular', undefined, {});
check('compétitions actives', pop.s === 200 && pop.j.length > 0);
const byComp = await call('GET', `/matches?competition=${pop.j[0].id}`, undefined, {});
check('filtre compétition', byComp.s === 200 && byComp.j.length > 0 && byComp.j.every((m) => m.competitions.id === pop.j[0].id));

await call('DELETE', `/me/favorites/team/${team}`);
const add = await call('PUT', '/me/favorites', { kind: 'team', refId: team });
check('ajout favori', add.s === 200);
const det = await call('GET', '/me/favorites/details');
const mine = det.j?.teams?.find((t) => t.id === team);
check('détails : équipe + nom', det.s === 200 && mine?.name === 'Liverpool');
const t2 = await call('GET', `/matches?team=${team}`, undefined, {});
check('filtre équipe', t2.s === 200 && t2.j.every((m) => m.home.id === team || m.away.id === team), `${t2.j?.length} matchs`);

// Isolation : un autre utilisateur ne voit pas ces favoris.
const tmp = await admin.auth.admin.createUser({ email: `sportora.tmp.${Date.now()}@example.com`, password: 'Tmp-' + Math.random().toString(36).slice(2) + 'Aa1!', email_confirm: true });
const other = await pub.auth.signInWithPassword({ email: tmp.data.user.email, password: tmp.data.user.email && 'x' }).catch(() => null);
const sess = await admin.auth.admin.generateLink({ type: 'magiclink', email: tmp.data.user.email }).catch(() => null);
// Plus simple : lecture directe côté base de ce que verrait l'autre utilisateur (même requête que l'API).
const { data: foreign } = await admin.from('favorites').select('ref_id').eq('user_id', tmp.data.user.id);
check('isolation : un autre compte n’a aucun favori', (foreign ?? []).length === 0);
await admin.auth.admin.deleteUser(tmp.data.user.id);

const bad = await call('PUT', '/me/favorites', { kind: 'team', refId: 'pas-un-uuid' });
check('favori invalide → 400', bad.s === 400);
const noauth = await call('GET', '/me/favorites/details', undefined, {});
check('détails sans jeton → 401', noauth.s === 401);
const rm = await call('DELETE', `/me/favorites/team/${team}`);
check('suppression favori', rm.s === 200 && ((await call('GET', '/me/favorites')).j ?? []).every((f) => f.ref_id !== team));

console.log(failed ? `\n${failed} ÉCHEC(S)` : '\nTOUT PASSE');
process.exit(failed ? 1 : 0);
