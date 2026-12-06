'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';

interface Settings { enabled: boolean; days: number; planId: string | null; enabledAt: string | null; ipDailyCap: number }
interface Plan { id: string; code: string; name: string; interval: string; price_cents: number | null; currency: string | null; is_active: boolean; includes_all_channels: boolean }
interface Channel { id: string; name: string; is_active: boolean; licensed: boolean; country_code?: string | null }
interface PlanChannels { includesAll: boolean; channelIds: string[] }
type Msg = { ok: boolean; text: string } | null;

/** Essai gratuit automatique et contenu de chaque offre. Seul le serveur décide de l'accès ; ici on règle ses paramètres. */
export default function Acces() {
  const [s, setS] = useState<Settings | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [msg, setMsg] = useState<Msg>(null);
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => api<{ settings: Settings; plans: Plan[] }>('/admin/access/settings')
    .then((r) => { setS(r.settings); setPlans(r.plans); }).catch((e) => setMsg({ ok: false, text: e.message })), []);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    if (!s) return;
    if (s.enabled && !s.planId) { setMsg({ ok: false, text: "Choisissez l'offre accessible pendant l'essai." }); return; }
    setSaving(true); setMsg(null);
    try {
      await api('/admin/access/settings', { method: 'PUT', body: { enabled: s.enabled, days: s.days, planId: s.planId, ipDailyCap: s.ipDailyCap } });
      setMsg({ ok: true, text: s.enabled ? "Réglages enregistrés. L'essai est ouvert aux comptes créés à partir de maintenant." : 'Réglages enregistrés. Aucun essai ne sera accordé.' });
      await load();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } finally { setSaving(false); }
  }

  return (
    <>
      <h2>Essai gratuit et offres</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      {s && (
        <div className="card">
          <h3>Essai gratuit automatique</h3>
          <p className="muted small">
            Quand il est activé, chaque nouveau compte reçoit l&apos;essai tout seul à sa première connexion, avec début et fin enregistrés. Seuls les comptes créés
            après l&apos;activation y ont droit ; pour un compte plus ancien, utilisez « Essai » dans la page Clients. Un seul essai par appareil et par adresse e-mail.
          </p>
          <p><label><input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Activer l&apos;essai gratuit</label></p>
          <p><label>Durée (jours) : <input type="number" min={1} max={365} value={s.days} style={{ width: 80 }}
            onChange={(e) => setS({ ...s, days: Number(e.target.value) })} /></label></p>
          <p><label>Offre accessible pendant l&apos;essai : <select value={s.planId ?? ''} onChange={(e) => setS({ ...s, planId: e.target.value || null })}>
            <option value="">— choisir —</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.is_active ? '' : ' (inactive)'}</option>)}
          </select></label></p>
          <p><label>Essais maximum par adresse IP et par jour : <input type="number" min={1} max={1000} value={s.ipDailyCap} style={{ width: 80 }}
            onChange={(e) => setS({ ...s, ipDailyCap: Number(e.target.value) })} /></label>
            <span className="muted small"> (plafond souple : un réseau partagé ne doit pas bloquer des clients honnêtes)</span></p>
          <p className="muted small">{s.enabledAt ? `Ouvert depuis le ${new Date(s.enabledAt).toLocaleString('fr-FR')}.` : "L'essai n'a jamais été activé."}</p>
          <button onClick={save} disabled={saving}>Enregistrer</button>
        </div>
      )}
      <h3>Chaînes comprises dans chaque offre</h3>
      <p className="muted small">Par défaut une offre donne accès à toutes les chaînes payantes. Une chaîne sans licence valide, hors pays ou expirée reste fermée, quelle que soit l&apos;offre ou l&apos;essai.</p>
      {plans.map((p) => <PlanChannelsEditor key={p.id} plan={p} onSaved={load} />)}
    </>
  );
}

function PlanChannelsEditor({ plan, onSaved }: { plan: Plan; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [all, setAll] = useState(plan.includes_all_channels);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<Msg>(null);

  async function expand() {
    setOpen(true); setMsg(null);
    try {
      const [pc, ch] = await Promise.all([api<PlanChannels>(`/admin/access/plans/${plan.id}/channels`), api<Channel[]>('/admin/iptv/channels')]);
      setAll(pc.includesAll); setPicked(new Set(pc.channelIds)); setChannels(ch);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  async function save() {
    if (!all && picked.size === 0 && !confirm('Aucune chaîne sélectionnée : cette offre ne donnera accès à aucune chaîne payante. Continuer ?')) return;
    try {
      await api(`/admin/access/plans/${plan.id}/channels`, { method: 'PUT', body: { includesAll: all, channelIds: [...picked] } });
      setMsg({ ok: true, text: 'Enregistré' }); onSaved();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  const shown = useMemo(() => channels.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase())), [channels, q]);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="card">
      <p><strong>{plan.name}</strong> <span className="muted small">
        {plan.price_cents == null ? 'prix non défini' : `${(plan.price_cents / 100).toLocaleString('fr-FR')} ${(plan.currency ?? '').trim()}`} · {plan.includes_all_channels ? 'toutes les chaînes payantes' : 'chaînes sélectionnées'}
      </span> {!open && <button onClick={expand}>Modifier les chaînes</button>}</p>
      {open && (
        <>
          {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
          <p><label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Toutes les chaînes payantes</label></p>
          {!all && (
            <>
              <p><input placeholder="Rechercher une chaîne" value={q} onChange={(e) => setQ(e.target.value)} /> <span className="muted small">{picked.size} sélectionnée(s)</span></p>
              <div style={{ maxHeight: 260, overflow: 'auto' }}>
                {shown.map((c) => (
                  <label key={c.id} style={{ display: 'block' }}>
                    <input type="checkbox" checked={picked.has(c.id)} onChange={() => toggle(c.id)} /> {c.name}
                    {!c.licensed && <span className="muted small"> · sans licence (restera fermée)</span>}
                    {!c.is_active && <span className="muted small"> · désactivée</span>}
                  </label>))}
                {shown.length === 0 && <p className="muted">Aucune chaîne.</p>}
              </div>
            </>
          )}
          <p><button onClick={save}>Enregistrer</button> <button className="danger" onClick={() => setOpen(false)}>Fermer</button></p>
        </>
      )}
    </div>
  );
}
