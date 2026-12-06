'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Info { code: string; codeExpiresAt: string | null; deviceUuid: string; deviceId: string; mac: string | null; platform: string | null; name: string | null; firstSeenAt: string; lastSeenAt: string; blocked: boolean; status: string; alreadyActive: boolean }
type Msg = { ok: boolean; text: string } | null;
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleString('fr-FR') : 'Non disponible');
const STATUS: Record<string, string> = { new: 'Appareil non activé', scheduled: 'Programmé', trial_active: 'Test en cours', trial_expired: 'Test expiré', subscription_active: 'Abonnement actif', subscription_expired: 'Abonnement expiré', suspended: 'Suspendu', revoked: 'Révoqué', blocked: 'Appareil bloqué' };
const PLANS = [['trial', 'Test gratuit'], ['monthly', 'Abonnement mensuel (30 j)'], ['quarterly', 'Abonnement trimestriel (90 j)'], ['yearly', 'Abonnement annuel (365 j)'], ['custom', 'Durée personnalisée']] as const;

/** ACTIVER UN APPAREIL PAR CODE : le code court affiché sur l'appareil est retrouvé, la playlist externe est collée, puis le code est consommé définitivement. */
export default function CodePage() {
  const [code, setCode] = useState('');
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [kind, setKind] = useState<'xtream' | 'm3u'>('xtream');
  const [x, setX] = useState({ server: '', username: '', password: '' });
  const [m, setM] = useState({ url: '', content: '', fileName: '' });
  const [auth, setAuth] = useState(false);
  const [plan, setPlan] = useState<string>('monthly');
  const [days, setDays] = useState(30);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [mac, setMac] = useState('');
  const [check, setCheck] = useState<string | null>(null);
  const [ttl, setTtl] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => { api<{ ttlHours: number }>('/admin/external/code-settings').then((r) => setTtl(r.ttlHours)).catch(() => undefined); }, []);

  const src = () => ({ kind, confirmSourceAuthorized: auth, ...(kind === 'xtream' ? x : m.content ? { content: m.content } : { url: m.url }) });
  const complete = kind === 'xtream' ? !!(x.server && x.username && x.password) : !!(m.url || m.content);

  async function find() {
    setMsg(null); setInfo(null); setDone(null); setCheck(null);
    try { setInfo(await api<Info>(`/admin/external/code/${encodeURIComponent(code.trim())}`)); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  async function validate() {
    try {
      const r = await api<{ ok: boolean; message: string }>('/admin/external/validate', { method: 'POST', body: src() });
      setCheck(`${r.ok ? '✔' : '✘'} ${r.message}`);
    } catch (e) { setCheck(`✘ ${(e as Error).message}`); }
  }
  async function activate() {
    if (!info) return;
    try {
      if (mac.trim()) await api(`/admin/devices/${info.deviceUuid}/mac`, { method: 'POST', body: { mac: mac.trim() } });
      await api('/admin/external/activations', { method: 'POST', body: {
        ...src(), device: { activationCode: info.code }, plan,
        ...(plan === 'custom' || plan === 'trial' ? { days } : {}), ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}), ...(endsAt ? { endsAt: new Date(endsAt).toISOString() } : {}),
      } });
      setDone(`Activation réussie : le code ${info.code} est maintenant « Utilisé » et ne pourra plus servir. L'appareil se synchronise et charge ses chaînes.`);
      setInfo(null); setCode(''); setX({ server: '', username: '', password: '' }); setM({ url: '', content: '', fileName: '' }); setCheck(null); setAuth(false); setMsg(null); setMac('');
    } catch (e) { setMsg({ ok: false, text: `${(e as Error).message} — le code n'a pas été consommé.` }); }
  }

  return (
    <>
      <h2>Activer un appareil par code</h2>
      <p className="muted small">Saisissez le code affiché dans l&apos;onglet IPTV de l&apos;appareil. Le code est à usage unique : dès que l&apos;activation est validée il passe à « Utilisé » et ne peut plus jamais servir.
        Ce parcours est manuel (revendeur), avec une playlist externe ; il est distinct de l&apos;essai automatique, des abonnements payés et des connexions enregistrées.</p>
      {done && <p className="ok">{done}</p>}
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}

      <div className="card">
        <h3>1. Code de l&apos;appareil</h3>
        <form onSubmit={(e) => { e.preventDefault(); void find(); }}>
          <input placeholder="XXXX-XXXX" value={code} onChange={(e) => setCode(e.target.value)} style={{ textTransform: 'uppercase' }} /> <button disabled={!code.trim()}>Rechercher</button>
        </form>
        {info && (
          <table style={{ marginTop: 12 }}><tbody>
            <tr><th>Code d&apos;activation</th><td><code>{info.code}</code> <span className="muted small">(valable jusqu&apos;au {fmt(info.codeExpiresAt)})</span></td></tr>
            <tr><th>Device ID</th><td>{info.deviceId}</td></tr>
            <tr><th>Adresse MAC</th><td>{info.mac ?? 'Non disponible'}</td></tr>
            <tr><th>Type d&apos;appareil</th><td>{info.platform ?? 'Non disponible'}{info.name ? ` · ${info.name}` : ''}</td></tr>
            <tr><th>Première connexion</th><td>{fmt(info.firstSeenAt)}</td></tr>
            <tr><th>Statut actuel</th><td>{info.blocked ? 'Appareil bloqué' : (STATUS[info.status] ?? info.status)}</td></tr>
          </tbody></table>
        )}
        {info?.alreadyActive && <p className="error">Cet appareil est déjà activé : prolongez ou révoquez son activation depuis « Activation directe ».</p>}
        {ttl !== null && (
          <p className="muted small">Validité d&apos;un code : <input type="number" min={1} max={8760} style={{ width: 80 }} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} /> heures{' '}
            <button type="button" onClick={async () => { try { await api('/admin/external/code-settings', { method: 'PUT', body: { ttlHours: ttl } }); setMsg({ ok: true, text: 'Validité enregistrée (codes émis à partir de maintenant).' }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } }}>Enregistrer</button></p>
        )}
      </div>

      {info && !info.alreadyActive && !info.blocked && (
        <>
          <div className="card">
            <h3>2. Playlist externe</h3>
            <p><label><input type="radio" checked={kind === 'xtream'} onChange={() => setKind('xtream')} /> Xtream Codes</label>{' '}
              <label><input type="radio" checked={kind === 'm3u'} onChange={() => setKind('m3u')} /> M3U</label></p>
            {kind === 'xtream' ? (
              <p><input placeholder="URL du serveur" style={{ width: 280 }} value={x.server} onChange={(e) => setX({ ...x, server: e.target.value })} />{' '}
                <input placeholder="Username" autoComplete="off" value={x.username} onChange={(e) => setX({ ...x, username: e.target.value })} />{' '}
                <input placeholder="Password" type="password" autoComplete="new-password" value={x.password} onChange={(e) => setX({ ...x, password: e.target.value })} /></p>
            ) : (
              <>
                <p><input placeholder="URL complète de la playlist" type="password" autoComplete="off" style={{ width: 420 }} value={m.url} onChange={(e) => setM({ url: e.target.value, content: '', fileName: '' })} /></p>
                <p>ou fichier M3U : <input type="file" accept=".m3u,.m3u8,text/plain" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setM({ url: '', content: await f.text(), fileName: f.name }); }} />{m.fileName && <span className="muted small"> {m.fileName} chargé</span>}</p>
              </>
            )}
            <p><button disabled={!complete} onClick={validate}>Vérifier la playlist</button> {check && <span className={check.startsWith('✔') ? 'ok' : 'error'}>{check}</span>}</p>
            <p><label><input type="checkbox" checked={auth} onChange={(e) => setAuth(e.target.checked)} /> Je confirme que cette playlist est une source que nous sommes autorisés à utiliser.</label></p>
          </div>

          <div className="card">
            <h3>3. Test ou abonnement</h3>
            <p><select value={plan} onChange={(e) => setPlan(e.target.value)}>{PLANS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{' '}
              {(plan === 'custom' || plan === 'trial') && <>Jours : <input type="number" min={1} max={3650} style={{ width: 80 }} value={days} onChange={(e) => setDays(Number(e.target.value))} /></>}</p>
            <p className="muted small">Dates facultatives : <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} /> → <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></p>
            {!info.mac && <p className="muted small">Adresse MAC (facultative, seulement si réellement connue) : <input value={mac} onChange={(e) => setMac(e.target.value)} placeholder="AA:BB:CC:DD:EE:FF" /></p>}
            <button disabled={!complete || !auth} onClick={activate}>Vérifier, activer et consommer le code</button>
          </div>
        </>
      )}
    </>
  );
}
