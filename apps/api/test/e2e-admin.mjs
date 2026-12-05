// Test d'intégration de l'API d'administration contre un VRAI projet Supabase.
// Prérequis : API démarrée sur :3000, apps/api/.env et apps/api/.env.test (compte de test), PUB = clé publishable.
// Usage : PUB=sb_publishable_... node --env-file=.env --env-file=.env.test test/e2e-admin.mjs
// Le compte de test repasse au rôle "user" à la fin ; les données créées sont supprimées.
import { createClient } from '@supabase/supabase-js';

const API = process.env.API ?? 'http://localhost:3000/v1';
const pub = createClient(process.env.SUPABASE_URL, process.env.PUB, { auth: { persistSession: false } });
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const out = [];
const check = (name, ok, extra = '') => out.push(`${ok ? 'OK  ' : 'FAIL'} ${name}${!ok && extra ? ' — ' + extra : ''}`);

const login = await pub.auth.signInWithPassword({ email: process.env.TEST_EMAIL, password: process.env.TEST_PASSWORD });
const H = { Authorization: `Bearer ${login.data.session.access_token}`, 'Content-Type': 'application/json' };
const call = async (m, p, b) => {
  const r = await fetch(API + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { s: r.status, j, t };
};
const setRole = (role) => admin.from('profiles').update({ role }).eq('id', process.env.TEST_USER_ID);
const ok2 = (r) => r.s === 200 || r.s === 201;

const tmp = await admin.auth.admin.createUser({ email: `sportora.tmp.${Date.now()}@example.com`, password: 'Tmp-' + Math.random().toString(36).slice(2) + 'Aa1!', email_confirm: true });
const tid = tmp.data.user.id;
const created = [];

try {
  await setRole('user');
  let r = await call('GET', '/admin/stats'); check('user : stats refusées (403)', r.s === 403, r.t);
  r = await call('GET', '/admin/resources/matches'); check('user : ressources refusées (403)', r.s === 403, r.t);

  await setRole('editor');
  r = await call('GET', '/admin/stats'); check('editor : stats OK', r.s === 200 && typeof r.j.users === 'number', r.t);
  r = await call('GET', '/admin/users'); check('editor : utilisateurs refusés (403)', r.s === 403, r.t);
  r = await call('GET', '/admin/resources/stream-sources'); check('editor : sources vidéo refusées (403)', r.s === 403, r.t);
  r = await call('GET', '/admin/resources/inconnu'); check('ressource inconnue (404)', r.s === 404, r.t);
  const comp = (await admin.from('competitions').select('id').limit(1).single()).data.id;
  r = await call('POST', '/admin/resources/matches', { competition_id: comp, starts_at: '2026-12-20T18:00:00Z' });
  check('editor : création de match', ok2(r), r.t);
  const matchId = r.j?.id; created.push(['matches', matchId]);
  r = await call('PATCH', `/admin/resources/matches/${matchId}`, { status: 'live', home_score: 1, away_score: 0 }); check('editor : modification de match', r.s === 200, r.t);
  r = await call('PATCH', `/admin/resources/matches/${matchId}`, { id: 'forge' }); check('champ inconnu refusé (400)', r.s === 400, r.t);
  r = await call('POST', '/admin/resources/matches', { competition_id: 'pas-un-uuid', starts_at: 'x' }); check('données invalides refusées (400)', r.s === 400, r.t);

  await setRole('admin');
  r = await call('GET', '/admin/users'); check('admin : liste des utilisateurs avec e-mail', r.s === 200 && r.j.length >= 2 && !!r.j[0].email, r.t);
  r = await call('PATCH', `/admin/users/${tid}/role`, { role: 'editor' }); check('admin : promeut user -> editor', r.s === 200, r.t);
  r = await call('PATCH', `/admin/users/${tid}/role`, { role: 'admin' }); check('admin : ne peut PAS créer un admin (403)', r.s === 403, r.t);
  r = await call('PATCH', `/admin/users/${process.env.TEST_USER_ID}/role`, { role: 'super_admin' }); check('admin : ne peut pas se promouvoir (403)', r.s === 403, r.t);
  const prov = (await admin.from('video_providers').select('id').limit(1).single()).data.id;
  const base = { match_id: matchId, provider_id: prov, protocol: 'hls' };
  r = await call('POST', '/admin/resources/stream-sources', { ...base, url: 'http://clair.example/x.m3u8' }); check('source http refusée (400)', r.s === 400, r.t);
  r = await call('POST', '/admin/resources/stream-sources', { ...base, url: 'https://cdn.example/secret-token.m3u8' }); check('source https créée', ok2(r), `${r.s} ${r.t}`);
  const srcId = r.j?.id; if (srcId) created.unshift(['stream-sources', srcId]);
  r = await call('POST', '/admin/resources/broadcast-rights', { source_id: srcId, allowed_countries: ['SN'], license_reference: '  ' }); check('droit sans licence refusé (400)', r.s === 400, r.t);
  r = await call('POST', '/admin/resources/broadcast-rights', { source_id: srcId, allowed_countries: ['SN'], license_reference: 'TEST-ADMIN: contrat fictif de test' }); check('droit avec licence créé', ok2(r), `${r.s} ${r.t}`);
  const rightId = r.j?.id; if (rightId) created.unshift(['broadcast-rights', rightId]);
  r = await call('POST', '/admin/resources/subscriptions', {}); check('abonnements en lecture seule (403)', r.s === 403, r.t);
  r = await call('GET', '/admin/resources/subscriptions'); check('abonnements lisibles', r.s === 200, r.t);

  r = await call('GET', '/admin/audit-logs');
  const actions = (r.j ?? []).map((l) => `${l.action}:${l.entity}`);
  check('audit : création/modification/promotion journalisées', r.s === 200 && actions.includes('create:matches') && actions.includes('update:matches') && actions.includes('role_change:profiles'), actions.slice(0, 6).join(', '));
  check('audit : l’URL de la source n’est pas journalisée', !JSON.stringify(r.j ?? []).includes('secret-token'));

  await setRole('super_admin');
  r = await call('PATCH', `/admin/users/${tid}/role`, { role: 'admin' }); check('super_admin : peut créer un admin', r.s === 200, r.t);
  r = await call('PATCH', `/admin/users/${tid}/role`, { role: 'user' }); check('super_admin : peut rétrograder un admin', r.s === 200, r.t);

  for (const [t, id] of created.splice(0)) { const d = await call('DELETE', `/admin/resources/${t}/${id}`); check(`suppression ${t}`, d.s === 200, d.t); }
  r = await call('DELETE', '/admin/resources/matches/11111111-1111-4111-8111-111111111111'); check('suppression inexistante (404)', r.s === 404, r.t);
} finally {
  for (const [t, id] of created) await admin.from(t.replace(/-/g, '_')).delete().eq('id', id);
  await admin.auth.admin.deleteUser(tid);
  await setRole('user');
}
console.log(out.join('\n'));
const failed = out.some((l) => l.startsWith('FAIL'));
console.log(failed ? '\nRÉSULTAT : ÉCHECS' : '\nRÉSULTAT : TOUT PASSE');
process.exit(failed ? 1 : 0);
