// Vérifications de production contre une API en cours d'exécution.
// Usage : API=http://localhost:3000 node test/prod-check.mjs   (⚠ déclenche volontairement la limite de débit)
const API = process.env.API ?? 'http://localhost:3000';
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${extra ? ` — ${extra}` : ''}`); if (!ok) failed++; };

const h = await fetch(`${API}/health`);
check('/health répond 200', h.status === 200 && (await h.json()).status === 'ok');
const r = await fetch(`${API}/health/ready`);
const rb = await r.json();
check('/health/ready : base joignable', r.status === 200 && rb.db === true, JSON.stringify(rb));

const s = await fetch(`${API}/v1/sports`);
const hd = s.headers;
check('X-Content-Type-Options: nosniff', hd.get('x-content-type-options') === 'nosniff');
check('X-Frame-Options: DENY', hd.get('x-frame-options') === 'DENY');
check('CSP stricte', (hd.get('content-security-policy') ?? '').includes("default-src 'none'"));
check('Referrer-Policy: no-referrer', hd.get('referrer-policy') === 'no-referrer');
check('pas de X-Powered-By', hd.get('x-powered-by') === null);

for (const [path, method] of [['/v1/me/profile', 'GET'], ['/v1/me/favorites', 'GET'], ['/v1/admin/stats', 'GET'], ['/v1/admin/users', 'GET'], ['/v1/admin/sync', 'POST'], ['/v1/channels/refresh', 'POST']]) {
  const x = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
  check(`${method} ${path} sans jeton → 401`, x.status === 401, `reçu ${x.status}`);
}
const bad = await fetch(`${API}/v1/me/profile`, { headers: { authorization: 'Bearer pas-un-vrai-jeton' } });
check('jeton invalide → 401', bad.status === 401, `reçu ${bad.status}`);

const inj = await fetch(`${API}/v1/matches?sport=${encodeURIComponent("football' or '1'='1")}`);
check('paramètre malveillant rejeté (400)', inj.status === 400, `reçu ${inj.status}`);

const big = await fetch(`${API}/v1/admin/sync`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'a'.repeat(2_000_000) }) });
check('corps de 2 Mo refusé (401/413, jamais 5xx)', big.status < 500, `reçu ${big.status}`);

// Charge modeste + limitation de débit : 200 requêtes, concurrence 20.
const t0 = Date.now();
const codes = {};
const lat = [];
let i = 0;
await Promise.all(Array.from({ length: 20 }, async () => {
  while (i++ < 200) {
    const t = performance.now();
    const x = await fetch(`${API}/v1/matches?status=live&limit=20`);
    lat.push(performance.now() - t);
    codes[x.status] = (codes[x.status] ?? 0) + 1;
  }
}));
lat.sort((a, b) => a - b);
const p = (q) => lat[Math.min(lat.length - 1, Math.floor(lat.length * q))].toFixed(0);
console.log(`charge : 200 requêtes en ${Date.now() - t0} ms, codes ${JSON.stringify(codes)}, latence p50=${p(0.5)} ms p95=${p(0.95)} ms`);
check('aucune erreur 5xx sous charge', !Object.keys(codes).some((c) => c.startsWith('5')));
check('limite de débit atteinte (429) après 120 req/min', (codes[429] ?? 0) > 0, `${codes[429] ?? 0} réponses 429`);

console.log(failed ? `\n${failed} ÉCHEC(S)` : '\nTOUT PASSE');
process.exit(failed ? 1 : 0);
