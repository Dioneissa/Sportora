'use client';
import { useCallback, useEffect, useState } from 'react';
import { useMe } from '@/components/AuthGate';
import { api } from '@/lib/api';
import { RANK } from '@/lib/resources';

interface Client {
  id: string; email: string | null; displayName: string | null; createdAt: string; status: string; source: string | null;
  planName: string | null; startedAt: string | null; endsAt: string | null; suspendedReason: string | null;
}
interface Plan { id: string; name: string; is_active: boolean }

const STATUS: Record<string, string> = {
  new: 'Nouveau', trial_active: 'Essai actif', trial_expired: 'Essai expiré', payment_pending: 'Paiement en attente',
  subscription_active: 'Abonnement actif', subscription_expired: 'Abonnement expiré', suspended: 'Suspendu',
};
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

/** Statut de chaque client avec dates exactes, et actions exceptionnelles (toutes journalisées côté serveur). */
export default function Clients() {
  const me = useMe();
  const canAct = RANK[me.role] >= RANK.admin;
  const [rows, setRows] = useState<Client[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    setLoading(true);
    const qs = new URLSearchParams(); if (status) qs.set('status', status); if (q.trim()) qs.set('q', q.trim());
    return api<Client[]>(`/admin/access/users?${qs}`).then(setRows).catch((e) => setMsg({ ok: false, text: e.message })).finally(() => setLoading(false));
  }, [status, q]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (canAct) api<{ plans: Plan[] }>('/admin/access/settings').then((r) => setPlans(r.plans)).catch(() => undefined);
  }, [canAct]);

  async function run(label: string, path: string, body?: unknown) {
    setMsg(null);
    try { await api(path, { method: 'POST', body }); setMsg({ ok: true, text: label }); await load(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  const planChoice = (): string | null => {
    const list = plans.filter((p) => p.is_active);
    if (list.length === 0) { setMsg({ ok: false, text: 'Aucune offre active.' }); return null; }
    const a = prompt(`Offre (numéro) :\n${list.map((p, i) => `${i + 1}. ${p.name}`).join('\n')}`, '1');
    const p = a ? list[Number(a) - 1] : undefined;
    return p?.id ?? null;
  };
  function grant(c: Client) {
    const planId = planChoice(); if (!planId) return;
    const days = Number(prompt('Durée en jours :', '30')); if (!Number.isInteger(days) || days < 1) return;
    const reason = prompt("Motif de l'activation manuelle (obligatoire, conservé dans le journal) :"); if (!reason || reason.trim().length < 3) return;
    void run(`Abonnement activé pour ${c.email ?? c.id}`, `/admin/access/users/${c.id}/grant`, { planId, days, reason: reason.trim() });
  }
  function trial(c: Client) {
    const days = Number(prompt("Durée de l'essai en jours :", '7')); if (!Number.isInteger(days) || days < 1) return;
    void run(`Essai accordé à ${c.email ?? c.id}`, `/admin/access/users/${c.id}/trial`, { days });
  }
  function suspend(c: Client) {
    if (!confirm(`Suspendre ${c.email ?? c.id} ? Tout accès aux contenus est bloqué ; le compte et ses données sont conservés.`)) return;
    const reason = prompt('Motif (facultatif) :') ?? '';
    void run('Compte suspendu', `/admin/access/users/${c.id}/suspend`, { reason: reason.trim() || undefined });
  }

  return (
    <>
      <h2>Clients : statut et dates</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <p>
        <label>Statut : <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Tous</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>{' '}
        <input placeholder="Rechercher (e-mail, nom)" value={q} onChange={(e) => setQ(e.target.value)} />
      </p>
      <p className="muted small">Le statut est calculé à l&apos;instant avec l&apos;horloge du serveur ; il n&apos;est jamais stocké. Les heures sont affichées dans votre fuseau.</p>
      <table>
        <thead><tr><th>E-mail</th><th>Statut</th><th>Offre</th><th>Début</th><th>Fin</th><th>Inscrit le</th>{canAct && <th>Actions</th>}</tr></thead>
        <tbody>{rows.map((c) => (
          <tr key={c.id}>
            <td>{c.email ?? c.displayName ?? c.id}</td>
            <td>{STATUS[c.status] ?? c.status}{c.status === 'suspended' && c.suspendedReason ? <div className="muted small">{c.suspendedReason}</div> : null}</td>
            <td>{c.planName ?? '—'}</td><td>{fmt(c.startedAt)}</td><td>{fmt(c.endsAt)}</td>
            <td>{new Date(c.createdAt).toLocaleDateString('fr-FR')}</td>
            {canAct && <td>
              {c.status === 'suspended'
                ? <button onClick={() => run('Compte réactivé', `/admin/access/users/${c.id}/unsuspend`)}>Lever la suspension</button>
                : <>
                    <button onClick={() => grant(c)}>Activer un abonnement</button>{' '}
                    <button onClick={() => trial(c)}>Essai</button>{' '}
                    <button className="danger" onClick={() => suspend(c)}>Suspendre</button>
                  </>}
            </td>}
          </tr>))}</tbody>
      </table>
      {loading && <p className="muted">Chargement…</p>}
      {!loading && rows.length === 0 && <p className="muted">Aucun client pour ce filtre.</p>}
    </>
  );
}
