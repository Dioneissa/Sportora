-- Activation directe de playlists externes : identifiants stockés (chiffrés) séparément du catalogue des connexions.
-- Ré-exécutable sans danger. Aucune table ni donnée existante n'est supprimée.

create table if not exists external_playlists (
  id uuid primary key default gen_random_uuid(),
  label text,                                    -- libellé libre facultatif (jamais d'identifiant)
  kind text not null check (kind in ('xtream', 'm3u')),
  secret_enc text not null default '',           -- JSON chiffré AES-256-GCM ; vidé (wiped_at) à la révocation ou au remplacement
  host_hint text,                                -- nom d'hôte seul, pour l'affichage admin
  delivery text not null default 'auto' check (delivery in ('auto', 'relay')),
  source_confirmed_by uuid references profiles(id) on delete set null,
  source_confirmed_at timestamptz not null,
  last_checked_at timestamptz,
  last_status text,
  wiped_at timestamptz,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table device_activations alter column connection_id drop not null;
alter table device_activations add column if not exists external_playlist_id uuid references external_playlists(id);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'device_activations_one_source_chk') then
    alter table device_activations add constraint device_activations_one_source_chk
      check ((connection_id is not null) <> (external_playlist_id is not null));
  end if;
end $$;
alter table device_activations drop constraint if exists device_activations_source_check;
alter table device_activations add constraint device_activations_source_check check (source in ('admin', 'trial_auto', 'payment', 'external'));
create index if not exists device_activations_external_idx on device_activations (external_playlist_id) where external_playlist_id is not null;

alter table external_playlists enable row level security;
drop policy if exists "admin external_playlists" on external_playlists;
create policy "admin external_playlists" on external_playlists for all using (is_admin()) with check (is_admin());
notify pgrst, 'reload schema';
