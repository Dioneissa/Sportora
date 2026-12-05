'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface Stats { users: number; matches: number; liveMatches: number; activeSources: number; activeSubscriptions: number; favorites: number }
const LABELS: Record<keyof Stats, string> = {
  users: 'Utilisateurs', matches: 'Matchs', liveMatches: 'Matchs en direct',
  activeSources: 'Sources vidéo actives', activeSubscriptions: 'Abonnements actifs', favorites: 'Favoris',
};

export default function Dashboard() {
  const [s, setS] = useState<Stats | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<Stats>('/admin/stats').then(setS).catch((e) => setErr(e.message)); }, []);
  return (
    <>
      <h2>Tableau de bord</h2>
      {err && <p className="error">{err}</p>}
      {!s && !err && <p className="muted">Chargement…</p>}
      {s && <div className="stats">{(Object.keys(LABELS) as (keyof Stats)[]).map((k) => (
        <div className="card stat" key={k}><div className="num">{s[k]}</div><div className="muted">{LABELS[k]}</div></div>
      ))}</div>}
    </>
  );
}
