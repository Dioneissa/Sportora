'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Conn { id: string; name: string; kind: 'xtream' | 'm3u'; is_active: boolean; host_hint?: string | null; delivery: string; last_checked_at?: string | null; last_status?: string | null }
interface Cat { id: string; name: string }
interface Bouquet { id: string; code: string; name: string; description: string | null; is_active: boolean; category_filter: { live?: string[]; movie?: string[]; series?: string[] } | null }
interface Trial { enabled: boolean; days: number; connectionId: string | null; bouquetId: string | null; ipDailyCap: number }
type Msg = { ok: boolean; text: string } | null;
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleString('fr-FR') : 'Non disponible');

/** Connexions Xtream / M3U (identifiants chiffrés côté serveur, jamais relus), bouquets et test automatique des appareils. */
export default function Connexions() {
  const [conns, setConns] = useState<Conn[]>([]);
  const [bouquets, setBouquets] = useState<Bouquet[]>([]);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const load = useCallback(async () => {
    try {
      const [c, b, t] = await Promise.all([api<Conn[]>('/admin/iptv-connections'), api<Bouquet[]>('/admin/bouquets'), api<Trial>('/admin/device-trial')]);
      setConns(c); setBouquets(b); setTrial(t);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const act = async (label: string, fn: () => Promise<unknown>) => { try { await fn(); setMsg({ ok: true, text: `${label} : effectué.` }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };

  return (
    <>
      <h2>Connexions IPTV et bouquets</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <h3>Connexions</h3>
      <table><thead><tr><th>Nom</th><th>Type</th><th>Serveur</th><th>Dernier test</th><th /></tr></thead><tbody>
        {conns.map((c) => (
          <tr key={c.id}>
            <td>{c.name}{!c.is_active && <span className="muted small"> (désactivée)</span>}</td>
            <td>{c.kind === 'xtream' ? 'Xtream Codes' : 'M3U'}</td><td>{c.host_hint ?? '—'}</td>
            <td>{c.last_checked_at ? `${c.last_status ?? 'Non disponible'} · ${fmt(c.last_checked_at)}` : 'Jamais testée'}</td>
            <td>
              <button onClick={() => act('Test', () => api(`/admin/iptv-connections/${c.id}/test`, { method: 'POST' }))}>Tester</button>{' '}
              <button onClick={() => act(c.is_active ? 'Désactivation' : 'Activation', () => api(`/admin/iptv-connections/${c.id}`, { method: 'PATCH', body: { isActive: !c.is_active } }))}>{c.is_active ? 'Désactiver' : 'Activer'}</button>{' '}
              <button className="danger" onClick={() => confirm('Supprimer cette connexion ?') && act('Suppression', () => api(`/admin/iptv-connections/${c.id}`, { method: 'DELETE' }))}>Supprimer</button>
            </td>
          </tr>))}
        {conns.length === 0 && <tr><td colSpan={5} className="muted">Aucune connexion.</td></tr>}
      </tbody></table>
      <NewConnection onDone={(t) => { setMsg({ ok: true, text: t }); void load(); }} onError={(t) => setMsg({ ok: false, text: t })} />

      <h3>Test automatique des appareils (« Obtenir mon test »)</h3>
      {trial && (
        <div className="card">
          <p><label><input type="checkbox" checked={trial.enabled} onChange={(e) => setTrial({ ...trial, enabled: e.target.checked })} /> Proposer le test automatique</label></p>
          <p>Durée (jours) : <input type="number" min={1} max={90} value={trial.days} style={{ width: 70 }} onChange={(e) => setTrial({ ...trial, days: Number(e.target.value) })} />{' '}
            Connexion : <select value={trial.connectionId ?? ''} onChange={(e) => setTrial({ ...trial, connectionId: e.target.value || null })}><option value="">— choisir —</option>{conns.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>{' '}
            Bouquet : <select value={trial.bouquetId ?? ''} onChange={(e) => setTrial({ ...trial, bouquetId: e.target.value || null })}><option value="">Tout le catalogue</option>{bouquets.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>{' '}
            Max par IP et par jour : <input type="number" min={1} max={1000} value={trial.ipDailyCap} style={{ width: 70 }} onChange={(e) => setTrial({ ...trial, ipDailyCap: Number(e.target.value) })} /></p>
          <p className="muted small">Un seul test par appareil. Désactivé par défaut. Sans connexion choisie, aucun test n&apos;est proposé.</p>
          <button onClick={() => act('Réglages', () => api('/admin/device-trial', { method: 'PUT', body: trial }))}>Enregistrer</button>
        </div>
      )}

      <h3>Bouquets</h3>
      <p className="muted small">Un bouquet filtre les catégories visibles par un appareil (STANDARD, EAGLE_LITE, EAGLE_ARABIC, EAGLE_FRENCH…). Vide = tout le catalogue. Ajout possible sans toucher au code.</p>
      {bouquets.map((b) => <BouquetEditor key={b.id} b={b} conns={conns} onSaved={load} onMsg={setMsg} />)}
      <NewBouquet onDone={() => { setMsg({ ok: true, text: 'Bouquet créé.' }); void load(); }} onError={(t) => setMsg({ ok: false, text: t })} />
    </>
  );
}

function NewConnection({ onDone, onError }: { onDone: (t: string) => void; onError: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', kind: 'xtream' as 'xtream' | 'm3u', server: '', username: '', password: '', url: '', content: '', delivery: 'auto', countries: '', ok: false });
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  async function submit() {
    const blocked = f.countries.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    try {
      await api('/admin/iptv-connections', { method: 'POST', body: {
        name: f.name, kind: f.kind, delivery: f.delivery, confirmSourceAuthorized: f.ok, ...(blocked.length ? { blockedCountries: blocked } : {}),
        ...(f.kind === 'xtream' ? { server: f.server, username: f.username, password: f.password } : f.content ? { content: f.content } : { url: f.url }),
      } });
      setF({ ...f, password: '', url: '', content: '', ok: false }); setOpen(false); onDone('Connexion enregistrée (identifiants chiffrés).');
    } catch (e) { onError((e as Error).message); }
  }
  if (!open) return <p><button onClick={() => setOpen(true)}>Nouvelle connexion</button></p>;
  return (
    <div className="card">
      <h4>Nouvelle connexion</h4>
      <p><input placeholder="Nom" value={f.name} onChange={(e) => set({ name: e.target.value })} />{' '}
        <select value={f.kind} onChange={(e) => set({ kind: e.target.value as 'xtream' | 'm3u' })}><option value="xtream">Xtream Codes</option><option value="m3u">M3U</option></select>{' '}
        <select value={f.delivery} onChange={(e) => set({ delivery: e.target.value })}><option value="auto">Segments directs si possible</option><option value="relay">Tout par le serveur</option></select></p>
      {f.kind === 'xtream' ? (
        <p><input placeholder="Serveur (http://hote:port)" value={f.server} onChange={(e) => set({ server: e.target.value })} style={{ width: 280 }} />{' '}
          <input placeholder="Identifiant" autoComplete="off" value={f.username} onChange={(e) => set({ username: e.target.value })} />{' '}
          <input placeholder="Mot de passe" type="password" autoComplete="new-password" value={f.password} onChange={(e) => set({ password: e.target.value })} /></p>
      ) : (
        <>
          <p><input placeholder="URL de la liste M3U" type="password" autoComplete="off" value={f.url} onChange={(e) => set({ url: e.target.value })} style={{ width: 380 }} /></p>
          <p>ou fichier M3U : <input type="file" accept=".m3u,.m3u8,text/plain" onChange={async (e) => { const file = e.target.files?.[0]; if (file) set({ content: await file.text(), url: '' }); }} />
            {f.content && <span className="muted small"> fichier chargé ({Math.round(f.content.length / 1024)} Ko)</span>}</p>
        </>
      )}
      <p><input placeholder="Pays interdits (facultatif, ex. FR,US)" value={f.countries} onChange={(e) => set({ countries: e.target.value })} style={{ width: 280 }} /></p>
      <p><label><input type="checkbox" checked={f.ok} onChange={(e) => set({ ok: e.target.checked })} /> Je confirme que cette source est autorisée (confirmation enregistrée avec mon nom et l&apos;heure).</label></p>
      <p className="muted small">Identifiants et URL sont chiffrés par le serveur et ne seront plus jamais affichés.</p>
      <button disabled={!f.ok || !f.name} onClick={submit}>Enregistrer</button> <button className="danger" onClick={() => setOpen(false)}>Annuler</button>
    </div>
  );
}

function BouquetEditor({ b, conns, onSaved, onMsg }: { b: Bouquet; conns: Conn[]; onSaved: () => void; onMsg: (m: Msg) => void }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState({ live: b.category_filter?.live ?? [], movie: b.category_filter?.movie ?? [], series: b.category_filter?.series ?? [] });
  const [connId, setConnId] = useState('');
  const [type, setType] = useState<'live' | 'movie' | 'series'>('live');
  const [cats, setCats] = useState<Cat[]>([]);
  const [active, setActive] = useState(b.is_active);
  async function loadCats(id: string, t: string) {
    setCats([]); if (!id) return;
    try { setCats(await api<Cat[]>(`/admin/iptv-connections/${id}/categories?type=${t}`)); } catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  }
  const picked = new Set(filter[type]);
  const toggle = (id: string) => { const s = new Set(filter[type]); if (s.has(id)) s.delete(id); else s.add(id); setFilter({ ...filter, [type]: [...s] }); };
  async function save() {
    try { await api(`/admin/bouquets/${b.id}`, { method: 'PUT', body: { name: b.name, description: b.description, ...filter, isActive: active } }); onMsg({ ok: true, text: 'Bouquet enregistré.' }); onSaved(); }
    catch (e) { onMsg({ ok: false, text: (e as Error).message }); }
  }
  const n = (filter.live.length + filter.movie.length + filter.series.length);
  return (
    <div className="card">
      <p><strong>{b.name}</strong> <code>{b.code}</code> <span className="muted small">{n === 0 ? 'tout le catalogue' : `${n} catégorie(s) retenue(s)`}{b.is_active ? '' : ' · inactif'}</span> <button onClick={() => setOpen(!open)}>{open ? 'Fermer' : 'Modifier'}</button></p>
      {open && (
        <>
          <p><label><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Actif</label></p>
          <p>Parcourir les catégories de : <select value={connId} onChange={(e) => { setConnId(e.target.value); void loadCats(e.target.value, type); }}><option value="">— connexion —</option>{conns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>{' '}
            <select value={type} onChange={(e) => { const t = e.target.value as typeof type; setType(t); void loadCats(connId, t); }}><option value="live">Direct</option><option value="movie">Films</option><option value="series">Séries</option></select>
            <span className="muted small"> {filter[type].length} retenue(s) dans cette rubrique ; aucune = toute la rubrique</span></p>
          <div style={{ maxHeight: 240, overflow: 'auto' }}>{cats.map((c) => <label key={c.id} style={{ display: 'block' }}><input type="checkbox" checked={picked.has(c.id) || picked.has(c.name)} onChange={() => toggle(c.id)} /> {c.name}</label>)}</div>
          <p><button onClick={save}>Enregistrer</button></p>
        </>
      )}
    </div>
  );
}

function NewBouquet({ onDone, onError }: { onDone: () => void; onError: (t: string) => void }) {
  const [code, setCode] = useState(''); const [name, setName] = useState('');
  return (
    <p><input placeholder="CODE (ex. EAGLE_SPORT)" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /> <input placeholder="Nom" value={name} onChange={(e) => setName(e.target.value)} />{' '}
      <button disabled={!code || !name} onClick={async () => { try { await api('/admin/bouquets', { method: 'POST', body: { code, name } }); setCode(''); setName(''); onDone(); } catch (e) { onError((e as Error).message); } }}>Ajouter un bouquet</button></p>
  );
}
