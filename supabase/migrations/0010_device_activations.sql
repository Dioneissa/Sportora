-- Lecteur IPTV par appareil : registre d'appareils, connexions Xtream/M3U chiffrées, bouquets, activations, historique.
-- Ré-exécutable sans danger. Aucune table existante n'est modifiée ni supprimée.

-- ───── Appareils (indépendants des comptes clients)
create table if not exists device_registry (
  id uuid primary key default gen_random_uuid(),
  device_id text not null unique check (device_id ~ '^[A-Za-z0-9_-]{8,64}$'),   -- identifiant persistant généré par l'installation
  secret_hash text not null,                                                      -- clé d'appareil : seul son empreinte est conservée
  activation_code text not null unique,                                           -- code court à donner au revendeur (ex. K7M2-9QXP)
  mac_address text,                                                               -- facultative : saisie par l'administrateur ou remontée si la plateforme l'autorise ; jamais inventée
  name text,
  platform text,                                                                  -- android | android_tv | ios | web | windows ...
  status text not null default 'active' check (status in ('active', 'blocked')),
  last_ip_hash text,                                                              -- empreinte salée, jamais l'adresse en clair
  user_id uuid references profiles(id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index if not exists device_registry_mac_uidx on device_registry (mac_address) where mac_address is not null;
create index if not exists device_registry_seen_idx on device_registry (last_seen_at desc);

-- ───── Connexions IPTV (Xtream Codes ou M3U). Les identifiants/URL sont chiffrés (AES-256-GCM) : jamais en clair en base.
create table if not exists iptv_connections (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null check (kind in ('xtream', 'm3u')),
  secret_enc text not null,                      -- JSON chiffré : {server,username,password} | {url} | {content}
  host_hint text,                                -- nom d'hôte seul, pour l'affichage admin (sans identifiants)
  delivery text not null default 'auto' check (delivery in ('auto', 'relay')),   -- auto : segments directs quand c'est sûr ; relay : tout via le serveur
  allowed_countries char(2)[] not null default '{}',   -- restrictions FACULTATIVES du fournisseur (vide = aucune)
  blocked_countries char(2)[] not null default '{}',
  is_active boolean not null default true,
  source_confirmed_by uuid references profiles(id) on delete set null,   -- l'admin a confirmé que la source est autorisée
  source_confirmed_at timestamptz not null,
  last_checked_at timestamptz,
  last_status text,
  created_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ───── Bouquets : sélection de catégories (Xtream) ou de groupes (M3U) ; ajoutables sans toucher au code
create table if not exists bouquets (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9_]{2,40}$'),
  name text not null,
  description text,
  category_filter jsonb not null default '{"live": [], "movie": [], "series": []}',   -- listes vides = tout ce que la connexion fournit
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
insert into bouquets (code, name, description) values
  ('STANDARD', 'Bouquet standard', 'Tout ce que la connexion fournit'),
  ('EAGLE_LITE', 'EAGLE_LITE', 'À configurer : catégories de ce bouquet'),
  ('EAGLE_ARABIC', 'EAGLE_ARABIC', 'À configurer : catégories de ce bouquet'),
  ('EAGLE_FRENCH', 'EAGLE_FRENCH', 'À configurer : catégories de ce bouquet')
on conflict (code) do nothing;

-- ───── Activations (test ou abonnement) et appareils rattachés
create table if not exists device_activations (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references iptv_connections(id),
  bouquet_id uuid references bouquets(id),
  kind text not null check (kind in ('trial', 'monthly', 'quarterly', 'yearly', 'custom')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'suspended', 'revoked')),
  max_devices int not null default 1 check (max_devices between 1 and 20),
  note text,
  ip_hash text,                                  -- essais automatiques : plafond souple par réseau
  created_by uuid references profiles(id) on delete set null,   -- null = essai automatique
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists device_activations_ip_idx on device_activations (ip_hash, created_at) where ip_hash is not null;

create table if not exists activation_devices (
  activation_id uuid not null references device_activations(id) on delete cascade,
  device_uuid uuid not null references device_registry(id) on delete restrict,
  linked_at timestamptz not null default now(),
  unlinked_at timestamptz,
  primary key (activation_id, device_uuid, linked_at)
);
-- Un appareil ne peut pas être sur deux activations en même temps.
create unique index if not exists activation_devices_one_live_uidx on activation_devices (device_uuid) where unlinked_at is null;

-- ───── Historique : toutes les opérations
create table if not exists activation_events (
  id uuid primary key default gen_random_uuid(),
  activation_id uuid references device_activations(id) on delete set null,
  device_uuid uuid references device_registry(id) on delete set null,
  action text not null,        -- register | activate | trial | extend | renew | suspend | reactivate | revoke | transfer | link | unlink | expire_seen | edit
  actor uuid references profiles(id) on delete set null,
  detail jsonb not null default '{}',   -- jamais d'identifiant ni d'URL de connexion
  created_at timestamptz not null default now()
);
create index if not exists activation_events_device_idx on activation_events (device_uuid, created_at desc);
create index if not exists activation_events_activation_idx on activation_events (activation_id, created_at desc);

-- Réglage de l'essai par appareil (désactivé par défaut) : connexion et bouquet offerts pendant l'essai.
insert into app_settings (key, value)
values ('device_trial', '{"enabled": false, "days": 1, "connection_id": null, "bouquet_id": null, "ip_daily_cap": 5}')
on conflict (key) do nothing;

-- RLS : accès réservé au serveur (clé de service) et aux administrateurs ; aucun accès public.
alter table device_registry enable row level security;
alter table iptv_connections enable row level security;
alter table bouquets enable row level security;
alter table device_activations enable row level security;
alter table activation_devices enable row level security;
alter table activation_events enable row level security;
do $$ declare t text; begin
  foreach t in array array['device_registry','iptv_connections','bouquets','device_activations','activation_devices','activation_events'] loop
    execute format('drop policy if exists "admin %1$s" on %1$s', t);
    execute format('create policy "admin %1$s" on %1$s for all using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;
notify pgrst, 'reload schema';
