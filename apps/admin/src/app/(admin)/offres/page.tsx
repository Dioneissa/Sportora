'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Conn { id: string; name: string; kind: 'xtream' | 'm3u'; is_active: boolean }
interface Bouquet { id: string; code: string; name: string; is_active: boolean }
interface Offer {
  id: string; code: string; name: string; description: string | null; kind: 'trial' | 'paid'; connection_id: string | null; inherits_from: string | null; bouquet_id: string | null;
  duration_days: number; price_cents: number; currency: string; max_devices: number; features: string[]; is_active: boolean; sort_order: number;
}
interface Trial { enabled: boolean; days: number; connectionId: string | null; bouquetId: string | null; ipDailyCap: number; offerId: string | null; source?: 'connection' | 'panel'; panelPackageId?: string | null; panelTemplateId?: string | null; panelCountry?: string | null }
interface PanelPkg { id: string; name: string; credits: number; duration: string }
interface PanelTpl { id: string; title: string }
type Msg = { ok: boolean; text: string } | null;
const blank = { code: '', name: '', description: '', kind: 'paid' as 'trial' | 'paid', connectionId: '', inheritsFrom: '', bouquetId: '', durationDays: 30, priceCents: 0, currency: 'XOF', maxDevices: 1, features: '', isActive: false, sortOrder: 0 };

/** Offres IPTV : connexion + bouquet + durée + prix. Le test gratuit, l'abonnement payé et l'activation manuelle partagent le même moteur d'activations. */
export default function Offres() {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [conns, setConns] = useState<Conn[]>([]);
  const [bouquets, setBouquets] = useState<Bouquet[]>([]);
  const [trial, setTrial] = useState<Trial | null>(null);
  const [pkgs, setPkgs] = useState<PanelPkg[]>([]);
  const [tpls, setTpls] = useState<PanelTpl[]>([]);
  const [panelOk, setPanelOk] = useState<boolean | null>(null);
  const [panelErr, setPanelErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [f, setF] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [o, c, b, t] = await Promise.all([api<Offer[]>('/admin/iptv-offers'), api<Conn[]>('/admin/iptv-connections'), api<Bouquet[]>('/admin/bouquets'), api<Trial>('/admin/device-trial')]);
      setOffers(o); setConns(c); setBouquets(b); setTrial(t);
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const paid = offers.filter((o) => o.kind === 'paid');
  const trials = offers.filter((o) => o.kind === 'trial');
  const body = () => ({
    code: f.code, name: f.name, description: f.description || null, kind: f.kind, connectionId: f.connectionId || null, inheritsFrom: f.kind === 'trial' ? f.inheritsFrom || null : null,
    bouquetId: f.bouquetId || null, durationDays: f.durationDays, priceCents: f.kind === 'trial' ? 0 : Math.round(f.priceCents), currency: f.currency, maxDevices: f.maxDevices,
    features: f.features.split('\n').map((x) => x.trim()).filter(Boolean), isActive: f.isActive, sortOrder: f.sortOrder,
  });
  async function save() {
    try {
      if (editing) { const { code: _c, ...rest } = body(); void _c; await api(`/admin/iptv-offers/${editing}`, { method: 'PUT', body: rest }); }
      else await api('/admin/iptv-offers', { method: 'POST', body: body() });
      setMsg({ ok: true, text: 'Offre enregistrée.' }); setF(blank); setEditing(null); await load();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  function edit(o: Offer) {
    setEditing(o.id);
    setF({ code: o.code, name: o.name, description: o.description ?? '', kind: o.kind, connectionId: o.connection_id ?? '', inheritsFrom: o.inherits_from ?? '', bouquetId: o.bouquet_id ?? '', durationDays: o.duration_days,
      priceCents: o.price_cents, currency: (o.currency ?? 'XOF').trim(), maxDevices: o.max_devices, features: (o.features ?? []).join('\n'), isActive: o.is_active, sortOrder: o.sort_order });
  }
  async function loadPanel() {
    setPanelErr(null);
    try {
      const st = await api<{ configured: boolean }>('/admin/panel/status'); setPanelOk(st.configured);
      if (!st.configured) { setPanelErr("La clé API du panel n'est pas définie sur le serveur (variable ELG_API_KEY)."); return; }
      const [p, t] = await Promise.all([api<PanelPkg[]>('/admin/panel/packages'), api<PanelTpl[]>('/admin/panel/templates')]); setPkgs(p); setTpls(t);
    } catch (e) { setPanelErr((e as Error).message); }
  }
  useEffect(() => { if (trial?.source === 'panel') void loadPanel(); }, [trial?.source]);
  async function saveTrial() {
    if (!trial) return;
    try {
      await api('/admin/device-trial', { method: 'PUT', body: { enabled: trial.enabled, days: trial.days, connectionId: trial.offerId ? null : trial.connectionId, bouquetId: trial.offerId ? null : trial.bouquetId, ipDailyCap: trial.ipDailyCap, offerId: trial.source === 'panel' ? null : trial.offerId, source: trial.source ?? 'connection', panelPackageId: trial.panelPackageId ?? null, panelTemplateId: trial.panelTemplateId ?? null, panelCountry: trial.panelCountry ?? null } });
      setMsg({ ok: true, text: 'Réglage du test gratuit enregistré.' }); await load();
    } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  }
  const price = (o: Offer) => (o.kind === 'trial' ? 'gratuit' : `${(o.price_cents / 100).toLocaleString('fr-FR')} ${(o.currency ?? '').trim()}`);
  const cname = (o: Offer) => {
    const parent = o.inherits_from ? offers.find((x) => x.id === o.inherits_from) : null;
    const c = conns.find((x) => x.id === (o.connection_id ?? parent?.connection_id));
    return c ? `${c.name}${o.connection_id ? '' : ' (hérité)'}` : '—';
  };

  return (
    <>
      <h2>Offres IPTV</h2>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      <p className="muted small">Une offre = une connexion IPTV + un bouquet + une durée + un prix. Les clients la choisissent dans l&apos;application ; après paiement confirmé, l&apos;accès est ouvert automatiquement.
        L&apos;activation manuelle d&apos;un appareil (page « Activations IPTV ») reste indépendante.</p>

      <h3>Test gratuit automatique</h3>
      {trial && (
        <div className="card">
          <p><label><input type="checkbox" checked={trial.enabled} onChange={(e) => setTrial({ ...trial, enabled: e.target.checked })} /> Proposer « Obtenir mon test gratuit »</label></p>
          <p>Source du test : <label><input type="radio" checked={trial.source !== 'panel'} onChange={() => setTrial({ ...trial, source: 'connection' })} /> Offre d&apos;essai / connexion enregistrée</label>{' '}
            <label><input type="radio" checked={trial.source === 'panel'} onChange={() => setTrial({ ...trial, source: 'panel', offerId: null })} /> Panel (une ligne de test neuve est créée à chaque demande)</label></p>
          {trial.source === 'panel' ? (
            <>
              {panelErr && <p className="error">{panelErr}</p>}
              {panelOk && (
                <p>Package de test : <select value={trial.panelPackageId ?? ''} onChange={(e) => setTrial({ ...trial, panelPackageId: e.target.value || null })}>
                  <option value="">— choisir —</option>{pkgs.map((k) => <option key={k.id} value={k.id}>{k.name} · {k.duration} · {k.credits} crédit(s)</option>)}</select>{' '}
                  Modèle (bouquet) : <select value={trial.panelTemplateId ?? ''} onChange={(e) => setTrial({ ...trial, panelTemplateId: e.target.value || null })}>
                    <option value="">— par défaut —</option>{tpls.map((k) => <option key={k.id} value={k.id}>{k.title}</option>)}</select></p>
              )}
              <p>Durée du test chez SPORTORA (jours) : <input type="number" min={1} max={90} style={{ width: 70 }} value={trial.days} onChange={(e) => setTrial({ ...trial, days: Number(e.target.value) })} />{' '}
                Plafond par adresse IP et par jour : <input type="number" min={1} max={1000} style={{ width: 70 }} value={trial.ipDailyCap} onChange={(e) => setTrial({ ...trial, ipDailyCap: Number(e.target.value) })} /></p>
              <p className="muted small">Choisissez un package gratuit (0 crédit) dont la durée correspond (ex. 24 heures = 1 jour). La clé API reste sur le serveur ; chaque ligne créée est chiffrée et rattachée à l&apos;appareil. Un seul test par appareil.</p>
            </>
          ) : (
            <>
              <p>Offre d&apos;essai : <select value={trial.offerId ?? ''} onChange={(e) => setTrial({ ...trial, offerId: e.target.value || null })}>
                <option value="">— choisir —</option>{trials.map((o) => <option key={o.id} value={o.id}>{o.name}{o.is_active ? '' : ' (inactive)'}</option>)}</select>
                {' '}Plafond par adresse IP et par jour : <input type="number" min={1} max={1000} style={{ width: 70 }} value={trial.ipDailyCap} onChange={(e) => setTrial({ ...trial, ipDailyCap: Number(e.target.value) })} /></p>
              <p className="muted small">Un seul test par appareil. L&apos;appareil reçoit la connexion et le bouquet de l&apos;offre d&apos;essai, sans intervention de votre part.</p>
            </>
          )}
          <button onClick={saveTrial}>Enregistrer</button>
        </div>
      )}

      <h3>Offres</h3>
      <table><thead><tr><th>Offre</th><th>Type</th><th>Connexion</th><th>Bouquet</th><th>Durée</th><th>Prix</th><th>Appareils</th><th>État</th><th /></tr></thead><tbody>
        {offers.map((o) => (
          <tr key={o.id}><td>{o.name}<br /><code className="small">{o.code}</code></td><td>{o.kind === 'trial' ? 'Essai' : 'Abonnement'}</td><td>{cname(o)}</td>
            <td>{bouquets.find((b) => b.id === o.bouquet_id)?.name ?? (o.inherits_from ? 'hérité' : 'tout le catalogue')}</td><td>{o.duration_days} j</td><td>{price(o)}</td><td>{o.max_devices}</td>
            <td>{o.is_active ? 'Proposée' : 'Masquée'}</td><td><button onClick={() => edit(o)}>Modifier</button></td></tr>))}
        {offers.length === 0 && <tr><td colSpan={9} className="muted">Aucune offre.</td></tr>}
      </tbody></table>

      <div className="card">
        <h4>{editing ? 'Modifier l’offre' : 'Nouvelle offre'}</h4>
        <p><select value={f.kind} disabled={!!editing} onChange={(e) => setF({ ...f, kind: e.target.value as 'trial' | 'paid' })}><option value="paid">Abonnement payant</option><option value="trial">Essai gratuit</option></select>{' '}
          <input placeholder="code (ex. mensuel)" disabled={!!editing} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toLowerCase() })} />{' '}
          <input placeholder="Nom affiché" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></p>
        <p><input placeholder="Description" style={{ width: 420 }} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></p>
        <p>Connexion : <select value={f.connectionId} onChange={(e) => setF({ ...f, connectionId: e.target.value })}><option value="">{f.kind === 'trial' ? '— hériter d’une offre payante —' : '— choisir —'}</option>
          {conns.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.kind === 'xtream' ? 'Xtream' : 'M3U'})</option>)}</select>
          {f.kind === 'trial' && <> {' '}Même contenu que : <select value={f.inheritsFrom} onChange={(e) => setF({ ...f, inheritsFrom: e.target.value })}><option value="">—</option>{paid.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></>}
          {' '}Bouquet : <select value={f.bouquetId} onChange={(e) => setF({ ...f, bouquetId: e.target.value })}><option value="">{f.kind === 'trial' && f.inheritsFrom ? 'Celui de l’offre choisie' : 'Tout le catalogue'}</option>
            {bouquets.filter((b) => b.is_active).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></p>
        <p>Durée (jours) : <input type="number" min={1} max={3650} style={{ width: 80 }} value={f.durationDays} onChange={(e) => setF({ ...f, durationDays: Number(e.target.value) })} />
          {f.kind === 'paid' && <> {' '}Prix (en centimes) : <input type="number" min={0} style={{ width: 110 }} value={f.priceCents} onChange={(e) => setF({ ...f, priceCents: Number(e.target.value) })} />
            {' '}<input style={{ width: 50 }} maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></>}
          {' '}Appareils : <input type="number" min={1} max={20} style={{ width: 60 }} value={f.maxDevices} onChange={(e) => setF({ ...f, maxDevices: Number(e.target.value) })} /></p>
        <p>Fonctionnalités incluses (une par ligne) :<br /><textarea rows={3} style={{ width: 320 }} value={f.features} onChange={(e) => setF({ ...f, features: e.target.value })} /></p>
        <p><label><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Proposée aux clients</label></p>
        <button disabled={!f.name || (!editing && !f.code)} onClick={save}>Enregistrer</button> {editing && <button className="danger" onClick={() => { setEditing(null); setF(blank); }}>Annuler</button>}
      </div>
    </>
  );
}
