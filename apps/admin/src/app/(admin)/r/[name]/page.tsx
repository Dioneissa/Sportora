'use client';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useMe } from '@/components/AuthGate';
import { api } from '@/lib/api';
import { RANK, RESOURCE_VIEWS, type Field } from '@/lib/resources';

type Row = Record<string, unknown> & { id: string };

function convert(f: Field, raw: string | boolean): unknown {
  if (f.type === 'bool') return raw === true ? true : undefined;
  const s = String(raw).trim();
  if (s === '') return undefined;
  if (f.type === 'number') return Number(s);
  if (f.type === 'datetime') return new Date(s).toISOString();
  if (f.type === 'list') return s.split(/[ ,;]+/).map((x) => x.toUpperCase()).filter(Boolean);
  if (f.type === 'textlist') return s.split(';').map((x) => x.trim()).filter(Boolean);
  return s;
}
const show = (v: unknown) => (v === null || v === undefined ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'oui' : 'non') : String(v));

export default function Resource() {
  const { name } = useParams<{ name: string }>();
  const view = RESOURCE_VIEWS.find((r) => r.name === name);
  const me = useMe();
  const [rows, setRows] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<Record<string, string | boolean>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const canWrite = !!view?.write && RANK[me.role] >= RANK[view.write];

  const load = useCallback(async () => {
    if (!view) return;
    try { const r = await api<{ items: Row[]; total: number }>(`/admin/resources/${view.name}?limit=100`); setRows(r.items); setTotal(r.total); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
    setLoaded(true);
  }, [view]);
  useEffect(() => { setRows([]); setForm({}); setMsg(null); setLoaded(false); void load(); }, [load]);

  if (!view) return <p className="error">Ressource inconnue</p>;

  async function create(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    const body: Record<string, unknown> = {};
    for (const f of view!.fields) { const v = convert(f, form[f.name] ?? (f.type === 'bool' ? false : '')); if (v !== undefined) body[f.name] = v; }
    try { await api(`/admin/resources/${view!.name}`, { method: 'POST', body }); setForm({}); setMsg({ ok: true, text: 'Créé' }); await load(); }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
  }
  async function remove(id: string) {
    if (!confirm('Supprimer définitivement cet élément ?')) return;
    try { await api(`/admin/resources/${view!.name}/${id}`, { method: 'DELETE' }); setMsg({ ok: true, text: 'Supprimé' }); await load(); }
    catch (err) { setMsg({ ok: false, text: (err as Error).message }); }
  }

  return (
    <>
      <h2>{view.title} {loaded && <span className="muted small">({total})</span>}</h2>
      {view.note && <p className="note">{view.note}</p>}
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      {canWrite && (
        <form className="card form grid" onSubmit={create}>
          {view.fields.map((f) => (
            <label key={f.name} className={f.type === 'bool' ? 'check' : ''}>
              {f.type === 'bool' ? null : f.label}
              {f.type === 'select' ? (
                <select value={String(form[f.name] ?? '')} onChange={(e) => setForm({ ...form, [f.name]: e.target.value })} required={f.required}>
                  <option value="">—</option>{f.options!.map((o) => <option key={o}>{o}</option>)}</select>
              ) : f.type === 'bool' ? (
                <><input type="checkbox" checked={form[f.name] === true} onChange={(e) => setForm({ ...form, [f.name]: e.target.checked })} />{f.label}</>
              ) : (
                <input type={f.type === 'datetime' ? 'datetime-local' : f.type === 'number' ? 'number' : 'text'}
                  value={String(form[f.name] ?? '')} onChange={(e) => setForm({ ...form, [f.name]: e.target.value })} required={f.required} />
              )}
            </label>))}
          <button>Ajouter</button>
        </form>)}
      <table>
        <thead><tr>{view.columns.map((c) => <th key={c}>{c}</th>)}{canWrite && <th />}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>{view.columns.map((c) => <td key={c}>{show(r[c])}</td>)}
            {canWrite && <td><button className="danger" onClick={() => remove(r.id)}>Supprimer</button></td>}</tr>))}</tbody>
      </table>
      {!loaded && <p className="muted">Chargement…</p>}
      {loaded && rows.length === 0 && <p className="muted">Aucun élément.</p>}
    </>
  );
}
