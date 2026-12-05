'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { RANK, type Role } from '@/lib/resources';
import { supabase } from '@/lib/supabase';

interface Me { role: Role; display_name: string | null }
const Ctx = createContext<Me | null>(null);
export const useMe = () => useContext(Ctx)!;

/** Exige une session ET un rôle d'équipe (editor ou plus). Le contrôle réel reste côté API. */
export function AuthGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'denied' | 'ok'>('loading');

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) { router.replace('/login'); return; }
      try {
        const p = await api<Me>('/me/profile');
        if (RANK[p.role] < RANK.editor) { setState('denied'); return; }
        setMe(p); setState('ok');
      } catch { setState('denied'); }
    })();
  }, [router]);

  if (state === 'loading') return <p className="muted pad">Chargement…</p>;
  if (state === 'denied') {
    return (
      <div className="pad">
        <h2>Accès refusé</h2>
        <p className="muted">Ce compte n’a pas de rôle d’administration.</p>
        <button onClick={async () => { await supabase.auth.signOut(); router.replace('/login'); }}>Se déconnecter</button>
      </div>
    );
  }
  return <Ctx.Provider value={me!}>{children}</Ctx.Provider>;
}
