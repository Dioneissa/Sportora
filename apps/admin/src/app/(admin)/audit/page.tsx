'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Log { id: number; actor_id: string | null; action: string; entity: string | null; entity_id: string | null; meta: unknown; created_at: string }

export default function Audit() {
  const [rows, setRows] = useState<Log[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<Log[]>('/admin/audit-logs').then(setRows).catch((e) => setErr(e.message)); }, []);
  return (
    <>
      <h2>Journal d’audit</h2>
      {err && <p className="error">{err}</p>}
      <table>
        <thead><tr><th>Date</th><th>Action</th><th>Entité</th><th>Auteur</th><th>Détails</th></tr></thead>
        <tbody>{rows.map((l) => (
          <tr key={l.id}><td>{new Date(l.created_at).toLocaleString('fr-FR')}</td><td>{l.action}</td>
            <td>{l.entity} <span className="muted small">{l.entity_id?.slice(0, 8)}</span></td>
            <td className="small">{l.actor_id?.slice(0, 8)}</td><td className="small">{JSON.stringify(l.meta)}</td></tr>))}</tbody>
      </table>
      {rows.length === 0 && !err && <p className="muted">Aucune entrée.</p>}
    </>
  );
}
