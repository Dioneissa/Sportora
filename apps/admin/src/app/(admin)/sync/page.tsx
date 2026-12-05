'use client';
import { useState } from 'react';
import { api } from '@/lib/api';

const SPORTS = ['football', 'basketball', 'tennis', 'volleyball', 'rugby', 'cricket', 'baseball', 'boxing', 'mma', 'handball'];

export default function Sync() {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [sel, setSel] = useState<string[]>(['football']);
  const [res, setRes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true); setRes(null);
    try { setRes(JSON.stringify(await api('/admin/sync', { method: 'POST', body: { date, sports: sel } }), null, 2)); }
    catch (e) { setRes('Erreur : ' + (e as Error).message); }
    setBusy(false);
  }
  return (
    <>
      <h2>Synchronisation des données sportives</h2>
      <p className="muted">Importe calendriers, scores et statuts depuis le fournisseur de données (avec repli automatique).</p>
      <div className="card form">
        <label>Date<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <div className="chips">{SPORTS.map((s) => (
          <label key={s} className="check"><input type="checkbox" checked={sel.includes(s)}
            onChange={(e) => setSel(e.target.checked ? [...sel, s] : sel.filter((x) => x !== s))} />{s}</label>))}</div>
        <button onClick={run} disabled={busy || sel.length === 0}>{busy ? 'Synchronisation…' : 'Lancer'}</button>
      </div>
      {res && <pre className="card">{res}</pre>}
    </>
  );
}
