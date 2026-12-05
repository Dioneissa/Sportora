// Parcours complet : visiteur gratuit → inscription → connexion → paiement SIMULÉ → activation → lecture → annulation → expiration.
// Usage : PUB=sb_publishable_... node --env-file=.env test/e2e-premium.mjs   (API en mode développement : PAYMENTS_MODE simulé)
import { createClient } from '@supabase/supabase-js';
const API = process.env.API ?? 'http://localhost:3000/v1';
const pub = createClient(process.env.SUPABASE_URL, process.env.PUB, { auth: { persistSession: false } });
const admin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${n}${!ok && x ? ' — ' + x : ''}`); if (!ok) failed++; };
const call = async (m, p, b, h = {}) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', ...h }, body: b ? JSON.stringify(b) : undefined }); let j = null; try { j = await r.json(); } catch {} return { s: r.status, j }; };
const tag = Date.now();
const pw = 'E2e-' + Math.random().toString(36).slice(2) + 'Aa1!';
const created = { users: [], sources: [], plan: null, provider: null };
const mkUser = async (name, role) => {
  const { data } = await admin.auth.admin.createUser({ email: `sportora.e2e.${name}.${tag}@example.com`, password: pw, email_confirm: true, user_metadata: { country_code: 'SN' } });
  created.users.push(data.user.id);
  await admin.from('profiles').update({ role, country_code: 'SN' }).eq('id', data.user.id);
  const s = await pub.auth.signInWithPassword({ email: data.user.email, password: pw });
  return { id: data.user.id, h: { Authorization: `Bearer ${s.data.session.access_token}` } };
};

try {
  const adm = await mkUser('admin', 'admin');
  const u = await mkUser('user', 'user');
  const SN = { 'cf-ipcountry': 'SN' };

  // --- Données de test : un match avec un flux gratuit et un flux Premium (licence de test)
  const { data: [match] } = await admin.from('matches').select('id').limit(1);
  let { data: [prov] } = await admin.from('video_providers').select('id').limit(1);
  if (!prov) { prov = (await admin.from('video_providers').insert({ code: `e2e_${tag}`, name: 'E2E' }).select('id').single()).data; created.provider = prov.id; }
  const mkSrc = async (url, plan) => {
    const { data: s } = await admin.from('stream_sources').insert({ match_id: match.id, provider_id: prov.id, protocol: 'hls', url, priority: 5, requires_plan: plan }).select('id').single();
    await admin.from('broadcast_rights').insert({ source_id: s.id, allowed_countries: ['SN'], license_reference: 'E2E-TEST-LICENCE' });
    created.sources.push(s.id); return s.id;
  };
  const freeId = await mkSrc('https://example.com/e2e-free.m3u8', 'free');
  const premId = await mkSrc('https://example.com/e2e-PREMIUM-secret.m3u8', 'monthly');

  // --- Offre créée par l'administration (prix fixé par le propriétaire)
  const planCreate = await call('POST', '/admin/resources/plans', { code: `e2e_${tag}`, name: 'E2E mensuel', interval: 'monthly', price_cents: 2500, currency: 'XOF', duration_days: 30, is_active: true, max_devices: 2, features: ['Tous les matchs'] }, adm.h);
  check('admin crée une offre tarifée', planCreate.s === 201 || planCreate.s === 200, JSON.stringify(planCreate.j));
  created.plan = planCreate.j?.id;
  const planCode = `e2e_${tag}`;
  check('un simple utilisateur ne peut pas créer d\'offre (403)', (await call('POST', '/admin/resources/plans', { code: 'x', name: 'x', interval: 'monthly', price_cents: 1 }, u.h)).s === 403);

  // --- 1. Visiteur sans compte
  const plans = await call('GET', '/plans');
  check('visiteur : offres visibles sans compte', plans.s === 200 && plans.j.plans.some((p) => p.code === planCode && p.price_cents === 2500));
  const v = await call('GET', `/matches/${match.id}/streams`, undefined, SN);
  const vs = JSON.stringify(v.j);
  check('visiteur : flux gratuit lisible sans compte', v.s === 200 && v.j.sources.some((s) => s.id === freeId));
  check('visiteur : flux Premium verrouillé', v.j.locked.some((l) => l.id === premId) && !v.j.sources.some((s) => s.id === premId));
  check('visiteur : l\'URL Premium n\'apparaît nulle part dans la réponse', !vs.includes('PREMIUM-secret'));
  check('visiteur : scores publics accessibles sans jeton', (await call('GET', '/matches?limit=3')).s === 200 && (await call('GET', '/competitions')).s === 200);
  for (const [m, p] of [['GET', '/me/subscription'], ['POST', '/me/checkout'], ['GET', '/me/devices']]) check(`visiteur : ${m} ${p} → 401`, (await call(m, p, m === 'POST' ? {} : undefined)).s === 401);
  check('route admin premium sans jeton → 401', (await call('GET', '/admin/premium/stats')).s === 401);

  // --- 2. Inscrit mais gratuit
  const f = await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, 'x-device-id': 'device-aaaa-0001' });
  check('compte gratuit : toujours verrouillé (pas d\'accès direct à l\'URL Premium)', f.j.locked.length === 1 && !JSON.stringify(f.j).includes('PREMIUM-secret') && f.j.access.premium === false);
  const sub0 = await call('GET', '/me/subscription', undefined, u.h);
  check('statut : aucun abonnement', sub0.j.status === 'none');

  // --- 3. Paiement : jamais de prix venant du client, jamais d'activation sans confirmation backend
  check('offre inconnue → 404', (await call('POST', '/me/checkout', { planCode: 'nope' }, u.h)).s === 404);
  const co = await call('POST', '/me/checkout', { planCode, amountCents: 1, price_cents: 1 }, u.h);
  check('checkout : montant pris en base (2500), pas du client', co.s === 201 || co.s === 200 ? co.j.amountCents === 2500 : false, JSON.stringify(co.j));
  const pend = await call('GET', `/me/payments/${co.j.paymentId}`, undefined, u.h);
  check('paiement en attente : Premium PAS actif', pend.j.status === 'pending' && pend.j.premiumActive === false);
  check('toujours verrouillé tant que non confirmé', (await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, 'x-device-id': 'device-aaaa-0001' })).j.locked.length === 1);
  const other = await mkUser('other', 'user');
  check('le paiement d\'un autre utilisateur est introuvable (404)', (await call('POST', `/me/payments/${co.j.paymentId}/simulate`, { outcome: 'success' }, other.h)).s === 404);
  const fail = await call('POST', `/me/payments/${co.j.paymentId}/simulate`, { outcome: 'failure' }, u.h);
  check('paiement refusé → failed, rien activé', fail.j.status === 'failed' && (await call('GET', '/me/subscription', undefined, u.h)).j.status === 'none');

  const co2 = await call('POST', '/me/checkout', { planCode }, u.h);
  const ok = await call('POST', `/me/payments/${co2.j.paymentId}/simulate`, { outcome: 'success' }, u.h);
  check('paiement confirmé par le backend → Premium actif', ok.j.status === 'paid' && ok.j.premiumActive === true, JSON.stringify(ok.j));
  const sub1 = await call('GET', '/me/subscription', undefined, u.h);
  check('abonnement : statut, dates, historique', sub1.j.status === 'active' && !!sub1.j.subscription.endsAt && sub1.j.payments.length === 2, JSON.stringify(sub1.j.status));
  const end1 = Date.parse(sub1.j.subscription.endsAt);
  check('durée = 30 jours', Math.abs((end1 - Date.now()) / 86400000 - 30) < 0.1);

  // --- 4. Lecture autorisée + appareils
  const dev1 = { ...u.h, 'x-device-id': 'device-aaaa-0001' };
  const play = await call('GET', `/matches/${match.id}/streams`, undefined, { ...dev1, ...SN });
  check('abonné : flux Premium lisible', play.j.sources.some((s) => s.id === premId) && play.j.locked.length === 0 && play.j.access.premium === true);
  check('flux Premium sans identifiant d\'appareil → 400', (await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, ...SN })).s === 400);
  check('2e appareil accepté', (await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, ...SN, 'x-device-id': 'device-bbbb-0002' })).s === 200);
  const d3 = await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, ...SN, 'x-device-id': 'device-cccc-0003' });
  check('3e appareil refusé (limite 2)', d3.s === 403 && d3.j.code === 'device_limit', JSON.stringify(d3.j));
  const devs = await call('GET', '/me/devices', undefined, u.h);
  check('liste des appareils', devs.j.devices.length === 2 && devs.j.max === 2);
  await call('DELETE', `/me/devices/${devs.j.devices[0].id}`, undefined, u.h);
  check('appareil retiré → le 3e passe', (await call('GET', `/matches/${match.id}/streams`, undefined, { ...u.h, ...SN, 'x-device-id': 'device-cccc-0003' })).s === 200);

  // --- 5. Idempotence, renouvellement
  await call('POST', `/me/payments/${co2.j.paymentId}/simulate`, { outcome: 'success' }, u.h);
  const sub2 = await call('GET', '/me/subscription', undefined, u.h);
  check('confirmation rejouée : pas de double prolongation', Date.parse(sub2.j.subscription.endsAt) === end1);
  const co3 = await call('POST', '/me/checkout', { planCode }, u.h);
  await call('POST', `/me/payments/${co3.j.paymentId}/simulate`, { outcome: 'success' }, u.h);
  const sub3 = await call('GET', '/me/subscription', undefined, u.h);
  check('renouvellement : +30 jours depuis la fin actuelle', Math.abs((Date.parse(sub3.j.subscription.endsAt) - end1) / 86400000 - 30) < 0.01);

  // --- 6. Annulation (accès jusqu'à la fin) et reprise
  await call('POST', '/me/subscription/cancel', undefined, u.h);
  const c = await call('GET', '/me/subscription', undefined, u.h);
  check('annulé : statut « cancelling », accès conservé jusqu\'à la fin', c.j.status === 'cancelling' && (await call('GET', `/matches/${match.id}/streams`, undefined, { ...dev1, ...SN })).j.access.premium === true);
  await call('POST', '/me/subscription/resume', undefined, u.h);
  check('reprise de l\'abonnement', (await call('GET', '/me/subscription', undefined, u.h)).j.status === 'active');

  // --- 7. Admin
  const st = await call('GET', '/admin/premium/stats', undefined, adm.h);
  check('admin : statistiques de conversion', st.s === 200 && st.j.activeSubscriptions >= 1 && st.j.payingUsers >= 1 && st.j.conversionRate > 0 && st.j.revenueCents.XOF >= 5000, JSON.stringify(st.j));
  const subs = await call('GET', '/admin/premium/subscribers', undefined, adm.h);
  check('admin : liste des abonnés (e-mail, plan, statut)', subs.j.some((s) => s.user_id === u.id && s.publicStatus === 'active' && s.email));
  check('admin : paiements et appareils consultables', (await call('GET', '/admin/resources/payments', undefined, adm.h)).s === 200 && (await call('GET', '/admin/resources/devices', undefined, adm.h)).s === 200);
  check('utilisateur ordinaire : stats admin refusées (403)', (await call('GET', '/admin/premium/stats', undefined, u.h)).s === 403);

  // --- 8. Expiration
  await admin.from('subscriptions').update({ ends_at: new Date(Date.now() - 60_000).toISOString() }).eq('user_id', u.id);
  const ex = await call('GET', `/matches/${match.id}/streams`, undefined, { ...dev1, ...SN });
  check('abonnement expiré : flux Premium de nouveau verrouillé', ex.j.locked.length === 1 && ex.j.access.premium === false && !JSON.stringify(ex.j).includes('PREMIUM-secret'));
  check('statut « expired »', (await call('GET', '/me/subscription', undefined, u.h)).j.status === 'expired');

  // --- 9. Hors territoire : l'abonnement ne contourne pas les droits
  await call('POST', '/me/checkout', { planCode }, u.h).then((r) => call('POST', `/me/payments/${r.j.paymentId}/simulate`, { outcome: 'success' }, u.h));
  await admin.from('profiles').update({ country_code: 'US' }).eq('id', u.id); // mode dev : pays du profil ; en production, en-tête du proxy
  const us = await call('GET', `/matches/${match.id}/streams`, undefined, { ...dev1, 'cf-ipcountry': 'US' });
  check('abonné hors territoire : pas de flux (restriction territoriale respectée)', us.j.sources.length === 0 || !us.j.sources.some((s) => s.id === premId));
} finally {
  for (const id of created.sources) await admin.from('stream_sources').delete().eq('id', id);
  for (const id of created.users) await admin.auth.admin.deleteUser(id);
  if (created.plan) await admin.from('plans').delete().eq('id', created.plan);
  if (created.provider) await admin.from('video_providers').delete().eq('id', created.provider);
}
console.log(failed ? `\n${failed} ÉCHEC(S)` : '\nTOUT PASSE');
process.exit(failed ? 1 : 0);
