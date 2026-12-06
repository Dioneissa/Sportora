'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Row {
  activationId: string; plan: string; status: string; entitled: boolean; startsAt: string; endsAt: string; maxDevices: number; note: string | null;
  device: { id: string; deviceId: string; activationCode: string; mac: string | null; name: string | null } | null; playlist: { kind: string; host: string | null; erased: boolean } | null;
}
interface Event { id: string; action: string; actor: string | null; created_at: string }
type Msg = { ok: boolean; text: string } | null;
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleString('fr-FR') : 'Non disponible');
const STATUS: Record<string, string> = { new: 'Nouveau', scheduled: 'Programmé', trial_active: 'Test en cours', trial_expired: 'Test expiré', subscription_active: 'Abonnement actif', subscription_expired: 'Abonnement expiré', suspended: 'Suspendu', revoked: 'Révoqué', blocked: 'Appareil bloqué' };
const PLANS = [['trial', 'Test gratuit'], ['monthly', 'Mensuel (30 j)'], ['quarterly', 'Trimestriel (90 j)'], ['yearly', 'Annuel (365 j)'], ['custom', 'Durée personnalisée']] as const;
const blankSrc = { kind: 'xtream' as 'xtream' | 'm3u', server: '', username: '', password: '', url: '', content: '', fileName: '', label: '', ok: false };

/** ACTIVATION DIRECTE — PLAYLIST EXTERNE : on colle une ligne du panel, elle est vérifiée puis attribuée à un appareil, sans passer par le catalogue des connexions. */
export default function Externe() {
  const [src, setSrc] = useState(blankSrc);
  const [dev, setDev] = useState({ mac: '', deviceId: '', code: '' });
  const [plan, setPlan] = useState<string>('monthly');
  const [days, setDays] = useState(30);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [check, setCheck] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);

  const load = useCallback(async (term: string) => {
    try { setRows(await api<Row[]>(`/admin/external/activations?q=${encodeURIComponent(term)}`)); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }, []);
  useEffect(() => { void load(''); }, [load]);

  const source = () => ({ kind: src.kind, label: src.label || null, confirmSourceAuthorized: src.ok, ...(src.kind === 'xtream' ? { server: src.server, username: src.username, password: src.password } : src.content ? { content: src.content } : { url: src.url }) });
  const complete = src.kind === 'xtream' ? !!(src.server && src.username && src.password) : !!(src.url || src.content);

  async function validate() {
    setCheck(null);
    try {
      const r = await api<{ ok: boolean; message: string; details?: Record<string, unknown> }>('/admin/external/validate', { method: 'POST', body: source() });
      const d = r.details ? Object.entries(r.details).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}: ${String(v)}`).join(' · ') : '';
      setCheck(`${r.ok ? '✔' : '✘'} ${r.message}${d ? ` — ${d}` : ''}`);
    } catch (e) { setCheck(`✘ ${(e as Error).message}`); }
  }
  async function activate() {
    try {
      await api('/admin/external/activations', { method: 'POST', body: {
        ...source(), device: { deviceId: dev.deviceId || null, activationCode: dev.code || null, mac: dev.mac || null }, plan,
        ...(plan === 'custom' ? { days } : {}), ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}), ...(endsAt ? { endsAt: new Date(endsAt).toISOString() } : {}),
      } });
      setSrc({ ...blankSrc, kind: src.kind }); setCheck(null); setMsg({ ok: true, text: 'Playlist vérifiée, chiffrée et attribuée : l’appareil est activé et se synchronise.' }); await load(q);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }

  return (
    <>
      <h2>Activation directe — playlist externe</h2>
      <p className="muted small">Collez ici une ligne créée sur votre panel IPTV externe. Elle est vérifiée chez le fournisseur, chiffrée dans un espace dédié (jamais dans « Connexions et bouquets »), puis attribuée à un appareil.
        Cette rubrique est indépendante de l&apos;essai/abonnement automatique et de l&apos;activation des connexions enregistrées.</p>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}

      <div className="card">
        <h3>1. Playlist externe</h3>
        <p><label><input type="radio" checked={src.kind === 'xtream'} onChange={() => setSrc({ ...src, kind: 'xtream' })} /> Xtream Codes</label>{' '}
          <label><input type="radio" checked={src.kind === 'm3u'} onChange={() => setSrc({ ...src, kind: 'm3u' })} /> M3U</label></p>
        {src.kind === 'xtream' ? (
          <p><input placeholder="URL du serveur (http://hote:port)" style={{ width: 280 }} value={src.server} onChange={(e) => setSrc({ ...src, server: e.target.value })} />{' '}
            <input placeholder="Username" autoComplete="off" value={src.username} onChange={(e) => setSrc({ ...src, username: e.target.value })} />{' '}
            <input placeholder="Password" type="password" autoComplete="new-password" value={src.password} onChange={(e) => setSrc({ ...src, password: e.target.value })} /></p>
        ) : (
          <>
            <p><input placeholder="URL M3U complète" type="password" autoComplete="off" style={{ width: 420 }} value={src.url} onChange={(e) => setSrc({ ...src, url: e.target.value, content: '', fileName: '' })} /></p>
            <p>ou fichier M3U : <input type="file" accept=".m3u,.m3u8,text/plain" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setSrc({ ...src, content: await f.text(), fileName: f.name, url: '' }); }} />
              {src.fileName && <span className="muted small"> {src.fileName} chargé</span>}</p>
          </>
        )}
        <p><input placeholder="Libellé interne (facultatif, sans identifiant)" style={{ width: 320 }} value={src.label} onChange={(e) => setSrc({ ...src, label: e.target.value })} /></p>
        <p><button disabled={!complete} onClick={validate}>Vérifier la playlist</button> {check && <span className={check.startsWith('✔') ? 'ok' : 'error'}>{check}</span>}</p>
        <p><label><input type="checkbox" checked={src.ok} onChange={(e) => setSrc({ ...src, ok: e.target.checked })} /> Je confirme que cette playlist est une source que nous sommes autorisés à utiliser.</label></p>
      </div>

      <div className="card">
        <h3>2. Appareil</h3>
        <p><input placeholder="Adresse MAC (facultative)" value={dev.mac} onChange={(e) => setDev({ ...dev, mac: e.target.value })} />{' '}
          <input placeholder="Device ID" value={dev.deviceId} onChange={(e) => setDev({ ...dev, deviceId: e.target.value })} />{' '}
          <input placeholder="Code d'activation (XXXX-XXXX)" value={dev.code} onChange={(e) => setDev({ ...dev, code: e.target.value })} /></p>
        <p className="muted small">Un seul identifiant suffit (la MAC n&apos;est pas obligatoire). L&apos;appareil doit avoir ouvert l&apos;application au moins une fois : son code s&apos;affiche dans l&apos;onglet IPTV.</p>
      </div>

      <div className="card">
        <h3>3. Test ou abonnement</h3>
        <p><select value={plan} onChange={(e) => setPlan(e.target.value)}>{PLANS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{' '}
          {(plan === 'custom' || plan === 'trial') && <>Jours : <input type="number" min={1} max={3650} style={{ width: 80 }} value={days} onChange={(e) => setDays(Number(e.target.value))} /></>}</p>
        <p className="muted small">Dates facultatives (sinon : début maintenant, fin selon la durée) :{' '}
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} /> → <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></p>
        <button disabled={!complete || !src.ok || (!dev.mac && !dev.deviceId && !dev.code)} onClick={activate}>Vérifier, chiffrer et activer</button>
      </div>

      <h3>Activations directes</h3>
      <form onSubmit={(e) => { e.preventDefault(); void load(q); }}><input placeholder="Rechercher : MAC, Device ID, code, nom" style={{ width: 340 }} value={q} onChange={(e) => setQ(e.target.value)} /> <button>Rechercher</button></form>
      <table><thead><tr><th>Appareil</th><th>MAC</th><th>Playlist</th><th>Statut</th><th>Début</th><th>Fin</th><th /></tr></thead><tbody>
        {rows.map((r) => (
          <tr key={r.activationId}>
            <td>{r.device ? <><code>{r.device.activationCode}</code><br /><span className="muted small">{r.device.deviceId}</span></> : '—'}</td>
            <td>{r.device?.mac ?? 'Non disponible'}</td>
            <td>{r.playlist ? `${r.playlist.kind === 'xtream' ? 'Xtream' : 'M3U'}${r.playlist.host ? ` · ${r.playlist.host}` : ''}${r.playlist.erased ? ' (identifiants effacés)' : ''}` : '—'}</td>
            <td>{STATUS[r.status] ?? r.status}</td><td>{fmt(r.startsAt)}</td><td>{fmt(r.endsAt)}</td>
            <td><button onClick={() => setSel(sel === r.activationId ? null : r.activationId)}>{sel === r.activationId ? 'Fermer' : 'Gérer'}</button></td>
          </tr>))}
        {rows.length === 0 && <tr><td colSpan={7} className="muted">Aucune activation directe.</td></tr>}
      </tbody></table>
      {sel && rows.find((r) => r.activationId === sel) && <Manage row={rows.find((r) => r.activationId === sel)!} onDone={(t, ok) => { setMsg({ ok, text: t }); void load(q); }} />}
    </>
  );
}

function Manage({ row, onDone }: { row: Row; onDone: (t: string, ok: boolean) => void }) {
  const [days, setDays] = useState(30);
  const [renew, setRenew] = useState('monthly');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [hist, setHist] = useState<Event[]>([]);
  const [rep, setRep] = useState({ on: false, kind: 'xtream' as 'xtream' | 'm3u', server: '', username: '', password: '', url: '', ok: false });
  const base = `/admin/external/activations/${row.activationId}`;
  const run = async (label: string, path: string, body: unknown = {}) => {
    try { await api(`${base}/${path}`, { method: 'POST', body }); onDone(`${label} : effectué.`, true); await loadHist(); } catch (e) { onDone((e as Error).message, false); }
  };
  const loadHist = useCallback(async () => { try { setHist(await api<Event[]>(`${base}/history`)); } catch { setHist([]); } }, [base]);
  useEffect(() => { void loadHist(); }, [loadHist]);
  return (
    <div className="card">
      <h4>{row.device?.name ?? 'Appareil'} · {row.device?.activationCode} — {STATUS[row.status] ?? row.status}</h4>
      <p>Prolonger de <input type="number" min={1} max={3650} style={{ width: 70 }} value={days} onChange={(e) => setDays(Number(e.target.value))} /> jours <button onClick={() => run('Prolongation', 'extend', { days })}>Prolonger</button>{' '}
        <select value={renew} onChange={(e) => setRenew(e.target.value)}><option value="monthly">Mensuel</option><option value="quarterly">Trimestriel</option><option value="yearly">Annuel</option><option value="custom">Personnalisé ({days} j)</option></select>{' '}
        <button onClick={() => run('Renouvellement', 'renew', { kind: renew, ...(renew === 'custom' ? { days } : {}) })}>Renouveler</button></p>
      <p><input placeholder="Motif (facultatif)" value={reason} onChange={(e) => setReason(e.target.value)} />{' '}
        <button onClick={() => run('Suspension', 'suspend', { reason })}>Suspendre</button> <button onClick={() => run('Réactivation', 'reactivate')}>Réactiver</button>{' '}
        <button className="danger" onClick={() => confirm('Révoquer ? L’accès est coupé et les identifiants de la playlist sont effacés définitivement.') && run('Révocation', 'revoke', { reason })}>Révoquer</button></p>
      <p>Transférer vers un autre appareil (ID interne) : <input style={{ width: 300 }} value={to} onChange={(e) => setTo(e.target.value)} />{' '}
        <button disabled={!row.device} onClick={() => run('Transfert', 'transfer', { fromDeviceUuid: row.device?.id, toDeviceUuid: to.trim() })}>Transférer</button></p>
      <p><label><input type="checkbox" checked={rep.on} onChange={(e) => setRep({ ...rep, on: e.target.checked })} /> Remplacer la playlist (nouvelle ligne du panel)</label></p>
      {rep.on && (
        <p><select value={rep.kind} onChange={(e) => setRep({ ...rep, kind: e.target.value as 'xtream' | 'm3u' })}><option value="xtream">Xtream</option><option value="m3u">M3U</option></select>{' '}
          {rep.kind === 'xtream' ? <>
            <input placeholder="Serveur" value={rep.server} onChange={(e) => setRep({ ...rep, server: e.target.value })} /> <input placeholder="Username" autoComplete="off" value={rep.username} onChange={(e) => setRep({ ...rep, username: e.target.value })} />{' '}
            <input placeholder="Password" type="password" autoComplete="new-password" value={rep.password} onChange={(e) => setRep({ ...rep, password: e.target.value })} /></>
            : <input placeholder="URL M3U" type="password" style={{ width: 340 }} value={rep.url} onChange={(e) => setRep({ ...rep, url: e.target.value })} />}{' '}
          <label><input type="checkbox" checked={rep.ok} onChange={(e) => setRep({ ...rep, ok: e.target.checked })} /> source autorisée</label>{' '}
          <button disabled={!rep.ok} onClick={() => run('Remplacement', 'replace', { kind: rep.kind, confirmSourceAuthorized: true, ...(rep.kind === 'xtream' ? { server: rep.server, username: rep.username, password: rep.password } : { url: rep.url }) })}>Remplacer</button></p>
      )}
      <h4>Historique</h4>
      <table><thead><tr><th>Date</th><th>Action</th><th>Auteur</th></tr></thead><tbody>
        {hist.map((h) => <tr key={h.id}><td>{fmt(h.created_at)}</td><td>{h.action}</td><td>{h.actor ? h.actor.slice(0, 8) : 'système'}</td></tr>)}
        {hist.length === 0 && <tr><td colSpan={3} className="muted">Aucun événement.</td></tr>}
      </tbody></table>
    </div>
  );
}
