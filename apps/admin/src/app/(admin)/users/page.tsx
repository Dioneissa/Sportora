'use client';
import { useCallback, useEffect, useState } from 'react';
import { useMe } from '@/components/AuthGate';
import { api } from '@/lib/api';
import { RANK, type Role } from '@/lib/resources';

interface U { id: string; email: string | null; display_name: string | null; country_code: string | null; role: Role; created_at: string }
const ROLES: Role[] = ['user', 'support', 'editor', 'admin', 'super_admin'];

export default function Users() {
  const me = useMe();
  const [rows, setRows] = useState<U[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => api<U[]>('/admin/users').then(setRows).catch((e) => setMsg({ ok: false, text: e.message })), []);
  useEffect(() => { void load(); }, [load]);

  async function change(u: U, role: Role) {
    setMsg(null);
    try { await api(`/admin/users/${u.id}/role`, { method: 'PATCH', body: { role } }); setMsg({ ok: true, text: 'Rôle modifié' }); await load(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  // L'API refuse de toute façon : on masque seulement ce que ce rôle ne peut pas accorder.
  const grantable = (r: Role) => me.role === 'super_admin' || RANK[r] < RANK.admin;

  return (
    <>
      <h2>Utilisateurs</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <table>
        <thead><tr><th>E-mail</th><th>Nom</th><th>Pays</th><th>Rôle</th><th>Inscrit le</th></tr></thead>
        <tbody>{rows.map((u) => (
          <tr key={u.id}>
            <td>{u.email}</td><td>{u.display_name ?? '—'}</td><td>{u.country_code ?? '—'}</td>
            <td><select value={u.role} onChange={(e) => change(u, e.target.value as Role)}
              disabled={!grantable(u.role)}>
              {ROLES.filter((r) => grantable(r) || r === u.role).map((r) => <option key={r}>{r}</option>)}
            </select></td>
            <td>{new Date(u.created_at).toLocaleDateString('fr-FR')}</td>
          </tr>))}</tbody>
      </table>
    </>
  );
}
