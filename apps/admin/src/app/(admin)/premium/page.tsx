'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Stats {
  users: number; activeSubscriptions: number; expiredSubscriptions: number; cancellingSubscriptions: number; expiringIn7Days: number;
  payingUsers: number; conversionRate: number | null; revenueCents: Record<string, number>;
  paymentsPaid: number; paymentsPending: number; paymentsFailed: number; note: string;
}
interface Sub {
  id: string; user_id: string; email: string | null; status: string; publicStatus: string; started_at: string; ends_at: string | null;
  cancel_at_period_end: boolean; payment_provider: string | null; plans: { name: string } | null; profiles: { display_name: string | null; country_code: string | null } | null;
}
const STATUS: Record<string, string> = { active: 'Actif', cancelling: 'Annulation en fin de période', expired: 'Expiré', cancelled: 'Annulé', past_due: 'Impayé' };
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('fr-FR') : '—');

export default function Premium() {
  const [s, setS] = useState<Stats | null>(null);
  const [subs, setSubs] = useState<Sub[]>([]);
  const [filter, setFilter] = useState('all');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => {
    api<Stats>('/admin/premium/stats').then(setS).catch((e) => setMsg({ ok: false, text: e.message }));
    api<Sub[]>('/admin/premium/subscribers').then(setSubs).catch((e) => setMsg({ ok: false, text: e.message }));
  }, []);
  useEffect(() => { load(); }, [load]);

  async function cancel(x: Sub) {
    if (!confirm(`Résilier immédiatement l'abonnement de ${x.email ?? x.user_id} ? L'accès Premium est coupé tout de suite.`)) return;
    try { await api(`/admin/premium/subscriptions/${x.id}/cancel`, { method: 'POST' }); setMsg({ ok: true, text: 'Abonnement résilié' }); load(); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  const rows = subs.filter((x) => filter === 'all' || x.publicStatus === filter);
  const card = (num: string | number, label: string) => <div className="card stat" key={label}><div className="num">{num}</div><div className="muted">{label}</div></div>;

  return (
    <>
      <h2>Abonnés Premium</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      {s && (
        <>
          <div className="stats">
            {card(s.activeSubscriptions, 'Abonnements actifs')}
            {card(s.expiringIn7Days, 'Expirent sous 7 jours')}
            {card(s.cancellingSubscriptions, 'Annulés (actifs jusqu\'à la fin)')}
            {card(s.expiredSubscriptions, 'Expirés')}
            {card(s.payingUsers, 'Utilisateurs payants')}
            {card(s.conversionRate === null ? '—' : `${(s.conversionRate * 100).toFixed(1)} %`, 'Conversion gratuit → Premium')}
            {card(Object.entries(s.revenueCents).map(([c, v]) => `${(v / 100).toLocaleString('fr-FR')} ${c.trim()}`).join(' · ') || '0', 'Revenus confirmés')}
            {card(`${s.paymentsPaid} / ${s.paymentsPending} / ${s.paymentsFailed}`, 'Paiements payés / en attente / refusés')}
          </div>
          <p className="muted small">{s.note} Conversion = utilisateurs ayant au moins un paiement confirmé ÷ utilisateurs inscrits ({s.users}).</p>
        </>
      )}
      <p>
        <label>Statut : <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Tous</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
      </p>
      <table>
        <thead><tr><th>E-mail</th><th>Offre</th><th>Statut</th><th>Début</th><th>Fin</th><th>Paiement</th><th /></tr></thead>
        <tbody>{rows.map((x) => (
          <tr key={x.id}>
            <td>{x.email ?? x.user_id}</td><td>{x.plans?.name ?? '—'}</td><td>{STATUS[x.publicStatus] ?? x.publicStatus}</td>
            <td>{fmt(x.started_at)}</td><td>{fmt(x.ends_at)}</td><td>{x.payment_provider === 'simulated' ? 'test' : x.payment_provider ?? '—'}</td>
            <td>{(x.publicStatus === 'active' || x.publicStatus === 'cancelling') && <button onClick={() => cancel(x)}>Résilier</button>}</td>
          </tr>))}</tbody>
      </table>
      {rows.length === 0 && <p className="muted">Aucun abonné pour ce filtre.</p>}
    </>
  );
}
