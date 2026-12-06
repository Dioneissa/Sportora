-- IPTV : chaînes du panel, droits PAR CHAÎNE, association match ↔ chaîne.
-- Aucun identifiant de panel ici : ils restent dans les variables d'environnement du serveur.
-- Une chaîne sans ligne dans iptv_channel_rights (ou avec une référence de licence vide) n'est JAMAIS lisible.

create table if not exists iptv_channels (
  id uuid primary key default gen_random_uuid(),
  panel text not null default 'elg26',
  external_id text not null,                 -- identifiant du flux chez le panel
  name text not null,
  category text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (panel, external_id)
);

-- Même forme que broadcast_rights : le moteur de droits (checkAccess) est partagé.
create table if not exists iptv_channel_rights (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references iptv_channels(id) on delete cascade,
  allowed_countries char(2)[] not null default '{}',   -- vide = aucun filtre « autorisés » ; les pays bloqués restent exclus
  blocked_countries char(2)[] not null default '{}',
  valid_from timestamptz,
  valid_until timestamptz,
  license_reference text not null check (btrim(license_reference) <> ''),  -- preuve de droit obligatoire
  created_at timestamptz not null default now()
);
create index if not exists iptv_channel_rights_channel on iptv_channel_rights(channel_id);

-- Association manuelle (choix humain de l'admin) : jamais devinée.
create table if not exists iptv_match_channels (
  match_id uuid not null references matches(id) on delete cascade,
  channel_id uuid not null references iptv_channels(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (match_id, channel_id)
);

alter table iptv_channels enable row level security;
alter table iptv_channel_rights enable row level security;
alter table iptv_match_channels enable row level security;

-- Aucune lecture publique : tout passe par l'API (clé de service). Les admins peuvent gérer depuis l'interface.
create policy "admin iptv_channels" on iptv_channels for all using (is_admin()) with check (is_admin());
create policy "admin iptv_channel_rights" on iptv_channel_rights for all using (is_admin()) with check (is_admin());
create policy "admin iptv_match_channels" on iptv_match_channels for all using (is_admin()) with check (is_admin());
