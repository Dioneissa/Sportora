'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Conn { id: string; name: string; kind: 'xtream' | 'm3u'; is_active: boolean; host_hint?: string | null }
interface Bouquet { id: string; code: string; name: string; is_active: boolean }
interface View {
  device: { id: string; deviceId: string; activationCode: string; mac: string | null; name: string | null; platform: string | null; status: string; firstSeenAt: string | null; lastSeenAt: string | null };
  access: { status: string; entitled: boolean; message: string };
  activation: null | { id: string; kind: string; status: string; startsAt: string; endsAt: string; maxDevices: number; deviceCount: number; bouquetId: string | null; note: string | null; connection: { id: string; name: string; kind: string; host: string | null } | null };
}
interface Event { id: string; action: string; actor: string | null; detail: Record<string, unknown> | null; created_at: string }
type Msg = { ok: boolean; text: string } | null;
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleString('fr-FR') : 'Non disponible');
const STATUS: Record<string, string> = {
  new: 'Nouveau', scheduled: 'Programmé', trial_active: 'Test en cours', trial_expired: 'Test expiré', subscription_active: 'Abonnement actif',
  subscription_expired: 'Abonnement expiré', suspended: 'Suspendu', revoked: 'Révoqué', blocked: 'Appareil bloqué',
};
const KINDS = [['trial', 'Test'], ['monthly', 'Mensuel (30 j)'], ['quarterly', 'Trimestriel (90 j)'], ['yearly', 'Annuel (365 j)'], ['custom', 'Durée personnalisée']] as const;

/** Gestion des activations IPTV : un appareil (code, Device ID, adresse MAC si réellement connue) reçoit une connexion Xtream/M3U et une durée. */
export default function Appareils() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<View[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [conns, setConns] = useState<Conn[]>([]);
  const [bouquets, setBouquets] = useState<Bouquet[]>([]);

  const search = useCallback(async (term: string) => {
    try { setRows(await api<View[]>(`/admin/devices?q=${encodeURIComponent(term)}`)); setMsg(null); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }, []);
  useEffect(() => { void search(''); void api<Conn[]>('/admin/iptv-connections').then(setConns).catch(() => {}); void api<Bouquet[]>('/admin/bouquets').then(setBouquets).catch(() => {}); }, [search]);

  return (
    <>
      <h2>Gestion des activations IPTV</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <div className="card">
        <form onSubmit={(e) => { e.preventDefault(); void search(q); }}>
          <input placeholder="Code d'activation, Device ID, adresse MAC ou nom" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 380 }} /> <button>Rechercher</button>
        </form>
        <p className="muted small">L&apos;adresse MAC n&apos;est affichée que si elle a été renseignée : les systèmes d&apos;exploitation récents la masquent, elle n&apos;est jamais inventée. L&apos;activation ne dépend d&apos;aucun compte client.</p>
      </div>
      <table>
        <thead><tr><th>Code</th><th>Appareil</th><th>MAC</th><th>Statut</th><th>Connexion</th><th>Fin</th><th /></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.device.id}>
              <td><code>{r.device.activationCode}</code></td>
              <td>{r.device.name ?? r.device.platform ?? '—'}<br /><span className="muted small">{r.device.deviceId}</span></td>
              <td>{r.device.mac ?? 'Non disponible'}</td>
              <td>{STATUS[r.access.status] ?? r.access.status}</td>
              <td>{r.activation?.connection ? `${r.activation.connection.name} (${r.activation.connection.kind === 'xtream' ? 'Xtream' : 'M3U'})` : '—'}</td>
              <td>{r.activation ? fmt(r.activation.endsAt) : '—'}</td>
              <td><button onClick={() => setSel(sel === r.device.id ? null : r.device.id)}>{sel === r.device.id ? 'Fermer' : 'Fiche'}</button></td>
            </tr>))}
          {rows.length === 0 && <tr><td colSpan={7} className="muted">Aucun appareil.</td></tr>}
        </tbody>
      </table>
      {sel && <Sheet id={sel} conns={conns} bouquets={bouquets} onChanged={() => search(q)} />}
    </>
  );
}

function Sheet({ id, conns, bouquets, onChanged }: { id: string; conns: Conn[]; bouquets: Bouquet[]; onChanged: () => void }) {
  const [v, setV] = useState<(View & { history: Event[] }) | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [mac, setMac] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<string>('trial');
  const [days, setDays] = useState(30);
  const [connId, setConnId] = useState('');
  const [bouqId, setBouqId] = useState('');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [line, setLine] = useState({ on: false, kind: 'xtream' as 'xtream' | 'm3u', server: '', username: '', password: '', url: '', ok: false, delivery: 'auto', userAgent: '', referer: '', maxConcurrent: '' });

  const load = useCallback(() => api<View & { history: Event[] }>(`/admin/devices/${id}`).then((d) => { setV(d); setMac(d.device.mac ?? ''); setName(d.device.name ?? ''); }).catch((e) => setMsg({ ok: false, text: e.message })), [id]);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, path: string, body?: unknown, method = 'POST') {
    try { await api(path, { method, body: body ?? {} }); setMsg({ ok: true, text: `${label} : effectué.` }); await load(); onChanged(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  /** Ligne déjà créée sur le panel : on la saisit ici, SPORTORA la chiffre, la teste, puis active l'appareil (une seule étape). */
  async function activateWithLine() {
    let createdId: string | null = null;
    try {
      const created = await api<{ id: string }>('/admin/iptv-connections', { method: 'POST', body: {
        name: `Ligne ${v?.device.activationCode ?? 'appareil'} · ${new Date().toLocaleDateString('fr-FR')}`, kind: line.kind, delivery: line.delivery, confirmSourceAuthorized: line.ok,
        ...(line.userAgent.trim() || line.referer.trim() || line.maxConcurrent.trim() ? { profile: { ...(line.userAgent.trim() ? { userAgent: line.userAgent.trim() } : {}), ...(line.referer.trim() ? { referer: line.referer.trim() } : {}), ...(line.maxConcurrent.trim() ? { maxConcurrent: Number(line.maxConcurrent) } : {}) } } : {}),
        ...(line.kind === 'xtream' ? { server: line.server, username: line.username, password: line.password } : { url: line.url }),
      } });
      createdId = created.id;
      const t = await api<{ ok: boolean; message: string }>(`/admin/iptv-connections/${createdId}/test`, { method: 'POST', body: {} });
      if (!t.ok) throw new Error(`La ligne ne répond pas : ${t.message}`);
      await api('/admin/activations', { method: 'POST', body: { deviceUuid: id, connectionId: createdId, bouquetId: bouqId || null, ...body } });
      setLine({ ...line, password: '', url: '', ok: false });
      setMsg({ ok: true, text: 'Ligne vérifiée et appareil activé.' }); createdId = null; await load(); onChanged();
    } catch (e) {
      if (createdId) await api(`/admin/iptv-connections/${createdId}`, { method: 'DELETE' }).catch(() => {}); // rien ne reste si la ligne est invalide ou l'activation refusée
      setMsg({ ok: false, text: (e as Error).message });
    }
  }
  if (!v) return <div className="card">{msg ? <p className="error">{msg.text}</p> : 'Chargement…'}</div>;
  const a = v.activation;
  const needsDays = kind === 'custom';
  const body = { kind, ...(needsDays ? { days } : {}) };

  return (
    <div className="card">
      <h3>{v.device.name ?? 'Appareil'} · <code>{v.device.activationCode}</code></h3>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <p>Statut : <strong>{STATUS[v.access.status] ?? v.access.status}</strong> <span className="muted small">— {v.access.message}</span></p>
      <p className="muted small">Device ID : {v.device.deviceId} · Plateforme : {v.device.platform ?? 'Non disponible'} · Première connexion : {fmt(v.device.firstSeenAt)} · Dernière : {fmt(v.device.lastSeenAt)}</p>
      <p>
        <input placeholder="Nom de l'appareil" value={name} onChange={(e) => setName(e.target.value)} /> <button onClick={() => run('Nom', `/admin/devices/${id}/rename`, { name })}>Renommer</button>{' '}
        <input placeholder="Adresse MAC (si connue)" value={mac} onChange={(e) => setMac(e.target.value)} /> <button onClick={() => run('MAC', `/admin/devices/${id}/mac`, { mac: mac.trim() || null })}>Enregistrer la MAC</button>{' '}
        <button className="danger" onClick={() => run(v.device.status === 'blocked' ? 'Déblocage' : 'Blocage', `/admin/devices/${id}/block`, { blocked: v.device.status !== 'blocked' })}>{v.device.status === 'blocked' ? 'Débloquer' : 'Bloquer'} l&apos;appareil</button>
      </p>

      <h4>Activation actuelle</h4>
      {a ? (
        <>
          <p>{KINDS.find((k) => k[0] === a.kind)?.[1] ?? a.kind} · {a.connection ? `${a.connection.name} (${a.connection.kind === 'xtream' ? 'Xtream' : 'M3U'}${a.connection.host ? ` · ${a.connection.host}` : ''})` : 'connexion supprimée'}
            · bouquet : {bouquets.find((b) => b.id === a.bouquetId)?.name ?? 'tout le catalogue'}<br />
            Du {fmt(a.startsAt)} au {fmt(a.endsAt)} · appareils : {a.deviceCount}/{a.maxDevices}{a.note ? ` · ${a.note}` : ''}</p>
          <p>
            <select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.filter((k) => k[0] !== 'trial').map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{' '}
            {needsDays && <input type="number" min={1} max={3650} value={days} style={{ width: 80 }} onChange={(e) => setDays(Number(e.target.value))} />}{' '}
            <button onClick={() => run('Renouvellement', `/admin/activations/${a.id}/renew`, { kind: kind === 'trial' ? 'monthly' : kind, ...(needsDays ? { days } : {}) })}>Renouveler</button>{' '}
            <input type="number" min={1} max={3650} value={days} style={{ width: 80 }} onChange={(e) => setDays(Number(e.target.value))} /> jours <button onClick={() => run('Prolongation', `/admin/activations/${a.id}/extend`, { days })}>Prolonger</button>
          </p>
          <p>
            <input placeholder="Motif (facultatif)" value={reason} onChange={(e) => setReason(e.target.value)} />{' '}
            <button onClick={() => run('Suspension', `/admin/activations/${a.id}/suspend`, { reason })}>Suspendre</button>{' '}
            <button onClick={() => run('Réactivation', `/admin/activations/${a.id}/reactivate`)}>Réactiver</button>{' '}
            <button className="danger" onClick={() => confirm('Révoquer cette activation ? L’accès est coupé immédiatement.') && run('Révocation', `/admin/activations/${a.id}/revoke`, { reason })}>Révoquer</button>
          </p>
          <p>Transférer vers un autre appareil (son ID interne, visible dans sa fiche) :{' '}
            <input placeholder="ID interne du nouvel appareil" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 300 }} />{' '}
            <button onClick={() => run('Transfert', `/admin/activations/${a.id}/transfer`, { fromDeviceUuid: id, toDeviceUuid: to.trim() })}>Transférer</button></p>
        </>
      ) : <p className="muted">Aucune activation.</p>}

      <h4>Nouvelle activation</h4>
      <p><label><input type="radio" checked={!line.on} onChange={() => setLine({ ...line, on: false })} /> Connexion déjà enregistrée</label>{' '}
        <label><input type="radio" checked={line.on} onChange={() => setLine({ ...line, on: true })} /> Ligne existante du panel (identifiant, mot de passe, serveur ou URL M3U)</label></p>
      {line.on ? (
        <>
          <p><select value={line.kind} onChange={(e) => setLine({ ...line, kind: e.target.value as 'xtream' | 'm3u' })}><option value="xtream">Xtream Codes</option><option value="m3u">M3U</option></select>{' '}
            {line.kind === 'xtream' ? (
              <>
                <input placeholder="Serveur (http://hote:port)" style={{ width: 260 }} value={line.server} onChange={(e) => setLine({ ...line, server: e.target.value })} />{' '}
                <input placeholder="Identifiant" autoComplete="off" value={line.username} onChange={(e) => setLine({ ...line, username: e.target.value })} />{' '}
                <input placeholder="Mot de passe" type="password" autoComplete="new-password" value={line.password} onChange={(e) => setLine({ ...line, password: e.target.value })} />
              </>
            ) : <input placeholder="URL de la liste M3U" type="password" autoComplete="off" style={{ width: 380 }} value={line.url} onChange={(e) => setLine({ ...line, url: e.target.value })} />}</p>
          <p><select value={line.delivery} title="Mode de livraison" onChange={(e) => setLine({ ...line, delivery: e.target.value })}><option value="auto">Segments directs si possible</option><option value="relay">Tout par le serveur</option><option value="direct">Direct chez le fournisseur (l&apos;app reçoit l&apos;URL de la ligne)</option></select></p>
          <p className="muted small">Facultatif — seulement si le fournisseur l&apos;exige (documentation du panel). Chiffré avec les identifiants, jamais réaffiché.<br />
            <input placeholder="User-Agent exigé" style={{ width: 240 }} value={line.userAgent} onChange={(e) => setLine({ ...line, userAgent: e.target.value })} />{' '}
            <input placeholder="Referer exigé (https://…)" style={{ width: 240 }} value={line.referer} onChange={(e) => setLine({ ...line, referer: e.target.value })} />{' '}
            <input placeholder="Requêtes simultanées max (1–20)" type="number" min={1} max={20} style={{ width: 200 }} value={line.maxConcurrent} onChange={(e) => setLine({ ...line, maxConcurrent: e.target.value })} /></p>
          <p><label><input type="checkbox" checked={line.ok} onChange={(e) => setLine({ ...line, ok: e.target.checked })} /> Je confirme que cette ligne est autorisée</label></p>
          <p>
            <select value={bouqId} onChange={(e) => setBouqId(e.target.value)}><option value="">Tout le catalogue</option>
              {bouquets.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{' '}
            {needsDays && <input type="number" min={1} max={3650} value={days} style={{ width: 80 }} onChange={(e) => setDays(Number(e.target.value))} />}{' '}
            <button disabled={!line.ok || (line.kind === 'xtream' ? !line.server || !line.username || !line.password : !line.url)} onClick={activateWithLine}>Vérifier la ligne et activer</button></p>
          <p className="muted small">La ligne est testée avant l&apos;activation, puis chiffrée : identifiant et mot de passe ne seront plus jamais réaffichés. Si le test échoue, rien n&apos;est enregistré.</p>
        </>
      ) : (
        <p>
          <select value={connId} onChange={(e) => setConnId(e.target.value)}><option value="">— connexion IPTV —</option>
            {conns.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.kind === 'xtream' ? 'Xtream' : 'M3U'})</option>)}</select>{' '}
          <select value={bouqId} onChange={(e) => setBouqId(e.target.value)}><option value="">Tout le catalogue</option>
            {bouquets.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>{' '}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>{' '}
          {needsDays && <input type="number" min={1} max={3650} value={days} style={{ width: 80 }} onChange={(e) => setDays(Number(e.target.value))} />}{' '}
          <button disabled={!connId} onClick={() => run('Activation', '/admin/activations', { deviceUuid: id, connectionId: connId, bouquetId: bouqId || null, ...body })}>Activer</button>
        </p>
      )}
      <p className="muted small">Un appareil n&apos;a qu&apos;une activation à la fois. Début et fin sont fixés par le serveur ; l&apos;expiration est appliquée à la seconde, sans tâche planifiée.</p>

      <h4>Historique</h4>
      <table><thead><tr><th>Date</th><th>Action</th><th>Auteur</th><th>Détail</th></tr></thead><tbody>
        {v.history.map((h) => <tr key={h.id}><td>{fmt(h.created_at)}</td><td>{h.action}</td><td>{h.actor ? h.actor.slice(0, 8) : 'système'}</td><td className="small">{h.detail ? JSON.stringify(h.detail) : ''}</td></tr>)}
        {v.history.length === 0 && <tr><td colSpan={4} className="muted">Aucun événement.</td></tr>}
      </tbody></table>
    </div>
  );
}
