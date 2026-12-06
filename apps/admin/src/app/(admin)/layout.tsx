'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { AuthGate, useMe } from '@/components/AuthGate';
import { RANK, RESOURCE_VIEWS, type Role } from '@/lib/resources';
import { supabase } from '@/lib/supabase';

function Shell({ children }: { children: ReactNode }) {
  const me = useMe();
  const path = usePathname();
  const router = useRouter();
  type Link_ = { href: string; label: string; min: Role };
  const all: Link_[] = [
    { href: '/', label: 'Tableau de bord', min: 'editor' },
    { href: '/users', label: 'Utilisateurs', min: 'admin' },
    { href: '/clients', label: 'Clients et statuts', min: 'support' },
    { href: '/acces', label: 'Essai et offres', min: 'admin' },
    { href: '/appareils', label: 'Activations IPTV', min: 'support' },
    { href: '/code', label: 'Activer par code', min: 'support' },
    { href: '/externe', label: 'Activation directe', min: 'support' },
    { href: '/offres', label: 'Offres IPTV', min: 'admin' },
    { href: '/connexions', label: 'Connexions et bouquets', min: 'admin' },
    { href: '/premium', label: 'Abonnés Premium', min: 'admin' },
    ...RESOURCE_VIEWS.map((r): Link_ => ({ href: `/r/${r.name}`, label: r.title, min: r.min })),
    { href: '/sync', label: 'Synchronisation', min: 'admin' },
    { href: '/audit', label: 'Journal d’audit', min: 'admin' },
  ];
  const links = all.filter((l) => RANK[me.role] >= RANK[l.min]);

  return (
    <div className="layout">
      <aside>
        <h1>SPORTORA</h1>
        <nav>{links.map((l) => <Link key={l.href} href={l.href} className={path === l.href ? 'active' : ''}>{l.label}</Link>)}</nav>
        <div className="spacer" />
        <p className="muted small">{me.display_name ?? 'Compte'} · {me.role}</p>
        <button onClick={async () => { await supabase.auth.signOut(); router.replace('/login'); }}>Déconnexion</button>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <AuthGate><Shell>{children}</Shell></AuthGate>;
}
