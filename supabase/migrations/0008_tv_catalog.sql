-- Module « Chaînes TV » : catalogue enrichi, sources multiples par chaîne, programmation, favoris, historique, erreurs.
-- S'appuie sur 0007 (iptv_channels, iptv_channel_rights, iptv_match_channels) et sur video_providers (0001) : aucune table en double.
-- Ré-exécutable sans danger.

-- ───── Catalogue : champs ajoutés à iptv_channels
alter table iptv_channels add column if not exists logo_url text;
alter table iptv_channels add column if not exists country char(2);
alter table iptv_channels add column if not exists languages text[] not null default '{}';
alter table iptv_channels add column if not exists description text;
alter table iptv_channels add column if not exists requires_plan plan_interval not null default 'monthly';
alter table iptv_channels add column if not exists is_demo boolean not null default false;   -- donnée de démonstration : jamais une autorisation réelle
alter table iptv_channels add column if not exists updated_at timestamptz not null default now();
do $$ begin
  alter table iptv_channels add constraint iptv_channels_category_chk
    check (category is null or category in ('sport','football','basketball','tennis','motorsport','sports-news','general'));
exception when duplicate_object then null; end $$;
create index if not exists iptv_channels_country_idx on iptv_channels (country);

-- ───── Sources vidéo d'une chaîne (plusieurs, par priorité)
create table if not exists channel_sources (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references iptv_channels(id) on delete cascade,
  provider_id uuid references video_providers(id),
  kind text not null default 'url' check (kind in ('panel','url')),   -- panel : flux du panel IPTV (identifiant sur la chaîne) ; url : adresse HTTPS d'un fournisseur
  protocol stream_protocol not null default 'hls',
  url text,                                                            -- JAMAIS renvoyée au client ; HTTPS obligatoire pour kind='url'
  drm_scheme text,                                                     -- DRM officiel uniquement
  priority int not null default 100,
  requires_plan plan_interval,                                         -- null = hérite de la chaîne
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (kind <> 'url' or (url is not null and url like 'https://%')),
  check (protocol <> 'external_link' or kind = 'url')
);
create index if not exists channel_sources_channel_idx on channel_sources (channel_id, priority);

-- Un droit peut viser une source précise (source_id) ou toute la chaîne (null).
alter table iptv_channel_rights add column if not exists source_id uuid references channel_sources(id) on delete cascade;

-- ───── Programmation chaîne ↔ match (plusieurs-à-plusieurs)
alter table iptv_match_channels add column if not exists starts_at timestamptz;      -- null = heure du match
alter table iptv_match_channels add column if not exists ends_at timestamptz;
alter table iptv_match_channels add column if not exists countries char(2)[] not null default '{}';  -- vide = pays de la licence
alter table iptv_match_channels add column if not exists status text not null default 'scheduled';
do $$ begin
  alter table iptv_match_channels add constraint iptv_match_channels_status_chk check (status in ('scheduled','live','ended','cancelled'));
exception when duplicate_object then null; end $$;
create index if not exists iptv_match_channels_channel_idx on iptv_match_channels (channel_id);

-- ───── Favoris, historique, erreurs
create table if not exists channel_favorites (
  user_id uuid not null references profiles(id) on delete cascade,
  channel_id uuid not null,                       -- iptv_channels.id ou live_channels.id
  created_at timestamptz not null default now(),
  primary key (user_id, channel_id)
);

create table if not exists channel_history (
  user_id uuid not null references profiles(id) on delete cascade,
  channel_id uuid not null,
  match_id uuid references matches(id) on delete set null,
  plays int not null default 1,
  last_played_at timestamptz not null default now(),
  primary key (user_id, channel_id)
);

create table if not exists playback_errors (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references profiles(id) on delete set null,
  channel_id uuid,
  source_id uuid,
  match_id uuid,
  code text not null,                             -- ex. denied:no_license, client:network, client:decode
  message text,                                   -- déjà expurgé de toute URL secrète
  platform text,
  country char(2),
  created_at timestamptz not null default now()
);
create index if not exists playback_errors_recent_idx on playback_errors (created_at desc);
create index if not exists playback_errors_channel_idx on playback_errors (channel_id, created_at desc);

-- ───── Sécurité : aucune lecture publique directe, tout passe par l'API (clé de service)
alter table channel_sources enable row level security;
alter table channel_favorites enable row level security;
alter table channel_history enable row level security;
alter table playback_errors enable row level security;

drop policy if exists "admin channel_sources" on channel_sources;
create policy "admin channel_sources" on channel_sources for all using (is_admin()) with check (is_admin());
drop policy if exists "own channel_favorites" on channel_favorites;
create policy "own channel_favorites" on channel_favorites for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "own channel_history" on channel_history;
create policy "own channel_history" on channel_history for all using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "admin playback_errors" on playback_errors;
create policy "admin playback_errors" on playback_errors for select using (is_admin());
