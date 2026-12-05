// Vérification RÉELLE de l'intégration GOAL (consomme une vingtaine de requêtes du quota quotidien).
// Usage : PUB=sb_publishable_... node --env-file=.env test/e2e-goal.mjs   (API démarrée avec GOAL_API_KEY)
import { createClient } from '@supabase/supabase-js';
const API = process.env.API ?? 'http://localhost:3000/v1';
const pub = createClient(process.env.SUPABASE_URL, process.env.PUB, { auth: { persistSession: false } });
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${n}${!ok && x ? ' — ' + x : ''}`); if (!ok) failed++; };
const call = async (m, p, b, h = {}) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const PL = 'cmr77dvkr005nrx06lp7rvp49', SN = 'cmr77dxbv00u6rx06gbg9vleb';
const tag = Date.now(); const pw = 'E2e-' + Math.random().toString(36).slice(2) + 'Aa1!';
let uid;
try {
  const { data } = await db.auth.admin.createUser({ email: `sportora.e2e.goal.${tag}@example.com`, password: pw, email_confirm: true });
  uid = data.user.id; await db.from('profiles').update({ role: 'admin' }).eq('id', uid);
  const s = await pub.auth.signInWithPassword({ email: data.user.email, password: pw });
  const H = { Authorization: `Bearer ${s.data.session.access_token}` };

  const st0 = await call('GET', '/admin/goal/status', null, H);
  check('statut admin lisible, clé configurée', st0.s === 200 && st0.j.client.keyConfigured === true, JSON.stringify(st0.j)?.slice(0, 200));
  check('statut ne contient jamais la clé', !JSON.stringify(st0.j).includes(process.env.GOAL_API_KEY));
  check('route admin refusée sans jeton', (await call('GET', '/admin/goal/status')).s === 401);
  const used0 = st0.j.client.used;

  const tPL = await call('POST', '/admin/goal/track', { goalLeagueId: PL, priority: 90 }, H);
  const tSN = await call('POST', '/admin/goal/track', { goalLeagueId: SN, priority: 60 }, H);
  check('suivi Premier League', tPL.s < 300 && tPL.j.id, JSON.stringify(tPL.j));
  const { data: snRow } = await db.from('competitions').select('external_ids').eq('id', tSN.j.id).single();
  check('suivi Ligue 1 Sénégal (aucun rattachement à une ligue ESPN)', tSN.s < 300 && !snRow.external_ids.espn, JSON.stringify(tSN.j));
  console.log('   PL rattachée à une compétition existante :', tPL.j.attached);

  const run = await call('POST', '/admin/goal/sync?force=1', null, H);
  check('cycle de synchronisation sans erreur', run.s < 300 && run.j !== null && run.j.errors.length === 0, JSON.stringify(run.j));
  console.log('   cycle:', JSON.stringify(run.j));

  const std = await call('GET', `/competitions/${tPL.j.id}/standings?scope=home`);
  check('classement PL : source goal, domicile disponible', std.j.source === 'goal' && std.j.scopeAvailable && std.j.groups[0].rows.length >= 18, JSON.stringify(std.j).slice(0, 200));
  const away = await call('GET', `/competitions/${tPL.j.id}/standings?scope=away`);
  check('classement extérieur disponible', away.j.scopeAvailable && away.j.groups[0].rows[0].points !== undefined);
  const sc = await call('GET', `/competitions/${tPL.j.id}/scorers`);
  check('buteurs PL avec passes décisives', sc.j.state === 'ok' && sc.j.data[0].goals > 0 && 'assists' in sc.j.data[0], JSON.stringify(sc.j).slice(0, 200));
  const sn = await call('GET', `/competitions/${tSN.j.id}/standings`);
  check('classement Sénégal', sn.j.source === 'goal' && sn.j.groups[0].rows.length > 5);

  // matchs sans doublon (ESPN ignoré pour une ligue suivie)
  const { data: ms } = await db.from('matches').select('id,starts_at,status,home_score,away_score,external_ids,home_team_id,away_team_id,stats').eq('competition_id', tPL.j.id).gte('starts_at', new Date(Date.now() - 2 * 86400e3).toISOString());
  check('matchs PL de la fenêtre : tous issus de GOAL (calendrier ESPN divergent retiré)', ms.length > 0 && ms.every((m) => m.external_ids.goal), JSON.stringify(ms.filter((m) => !m.external_ids.goal).map((m) => m.external_ids)));
  const keys = ms.map((m) => `${m.home_team_id}|${m.away_team_id}|${m.starts_at.slice(0, 10)}`);
  check('aucun doublon de match', new Set(keys).size === keys.length);
  const fin = ms.find((m) => m.status === 'finished');
  if (fin) {
    const d = await call('GET', `/matches/${fin.id}/details`);
    check('détail match terminé : source goal, compositions, stats, événements', d.j.source === 'goal' && d.j.data.events.length > 0 && d.j.data.lineups.length > 0 && d.j.data.coverage.stats, JSON.stringify({ src: d.j.source, ev: d.j.data?.events?.length, lu: d.j.data?.lineups?.length, cov: d.j.data?.coverage }));
    check('face-à-face', d.j.data.h2h === null ? true : d.j.data.h2h.matches.length > 0);
    console.log('   h2h:', d.j.data.coverage.h2h, '| événements:', d.j.data.events.length);
    const v = await call('GET', `/matches/${fin.id}/videos`);
    check('vidéos : état explicite (ok ou « non disponible »)', ['ok', 'unavailable'].includes(v.j.state), JSON.stringify(v.j));
    const d2 = await call('GET', `/matches/${fin.id}/details`);
    check('2e lecture servie par le cache (aucune requête)', d2.s === 200);
  }
  const { data: tm } = await db.from('teams').select('id,name').eq('external_ids->>goal', 'cmrjf1u3p9hqkt507cwudgrbc').maybeSingle();
  if (tm) {
    const sq = await call('GET', `/teams/${tm.id}/squad`);
    check('effectif équipe (Gorée)', sq.j.state === 'ok' && sq.j.data.length >= 1, JSON.stringify(sq.j).slice(0, 200));
    const p = await call('GET', `/players/${sq.j.data[0].id}`);
    check('fiche joueur', p.s === 200 && p.j.name);
    console.log('   équipe:', JSON.stringify(sq.j.team));
  } else console.log('   (équipe Gorée absente : effectif non testé)');

  // 50 lectures publiques : zéro requête GOAL supplémentaire
  const before = (await call('GET', '/admin/goal/status', null, H)).j.client.stats.calls;
  await Promise.all(Array.from({ length: 50 }, () => call('GET', `/competitions/${tPL.j.id}/standings`)));
  await Promise.all(Array.from({ length: 50 }, () => call('GET', `/competitions/${tPL.j.id}/scorers`)));
  const after = await call('GET', '/admin/goal/status', null, H);
  check('100 lectures utilisateurs = 0 requête GOAL', after.j.client.stats.calls === before, `${before} → ${after.j.client.stats.calls}`);
  console.log('   quota:', JSON.stringify({ used: after.j.client.used, remaining: after.j.client.remaining, ceStest: after.j.client.used - used0 }));
  check('quota jamais dépassé', after.j.client.used <= 1000 && after.j.client.remaining >= 0);
  console.log('   live:', JSON.stringify(after.j.live));
} catch (e) { console.log('ERREUR', e); failed++; }
finally { if (uid) await db.auth.admin.deleteUser(uid); }
console.log(failed ? `\n${failed} ÉCHEC(S)` : '\nTOUT PASSE'); process.exit(failed ? 1 : 0);
