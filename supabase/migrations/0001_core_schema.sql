-- Sportora : schéma principal. Données sportives séparées des droits vidéo.
create extension if not exists "pgcrypto";

create type app_role as enum ('user', 'support', 'editor', 'admin', 'super_admin');
create type match_status as enum ('scheduled', 'live', 'finished', 'postponed', 'cancelled');
create type stream_protocol as enum ('hls', 'dash', 'external_link');
create type plan_interval as enum ('free', 'monthly', 'quarterly', 'yearly');
create type subscription_status as enum ('active', 'past_due', 'cancelled', 'expired');

-- ===== Utilisateurs =====
create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_url text,
  country_code char(2),
  role app_role not null default 'user',
  preferred_quality text default 'auto',
  created_at timestamptz not null default now()
);

-- ===== Données sportives =====
create table sports (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  icon text,
  is_active boolean not null default true
);

create table competitions (
  id uuid primary key default gen_random_uuid(),
  sport_id uuid not null references sports(id),
  name text not null,
  country_code char(2),
  tier int not null default 1,           -- 1 = élite, 2+ = divisions inférieures
  is_amateur boolean not null default false,
  external_ids jsonb not null default '{}'
);

create table teams (
  id uuid primary key default gen_random_uuid(),
  sport_id uuid not null references sports(id),
  name text not null,
  short_name text,
  country_code char(2),
  logo_url text,
  external_ids jsonb not null default '{}'
);

create table players (
  id uuid primary key default gen_random_uuid(),
  team_id uuid references teams(id),
  name text not null,
  position text,
  external_ids jsonb not null default '{}'
);

create table matches (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions(id),
  home_team_id uuid references teams(id),
  away_team_id uuid references teams(id),
  starts_at timestamptz not null,
  status match_status not null default 'scheduled',
  home_score int,
  away_score int,
  stats jsonb not null default '{}',
  external_ids jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
create index matches_starts_idx on matches (starts_at);
create index matches_status_idx on matches (status);

create table standings (
  competition_id uuid references competitions(id) on delete cascade,
  team_id uuid references teams(id) on delete cascade,
  rank int not null,
  played int not null default 0,
  points int not null default 0,
  details jsonb not null default '{}',
  primary key (competition_id, team_id)
);

-- ===== Fournisseurs de données =====
create table data_providers (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  is_active boolean not null default true,
  priority int not null default 100
);

-- ===== Vidéo et droits (séparés des données sportives) =====
create table video_providers (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  is_active boolean not null default true
);

create table stream_sources (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches(id) on delete cascade,
  provider_id uuid not null references video_providers(id),
  protocol stream_protocol not null,
  url text not null,                     -- jamais exposé sans contrôle de droits (API)
  drm_scheme text,                       -- ex. widevine, fairplay (DRM officiels uniquement)
  priority int not null default 100,
  is_active boolean not null default true,
  requires_plan plan_interval not null default 'free'
);

create table broadcast_rights (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references stream_sources(id) on delete cascade,
  allowed_countries char(2)[] not null default '{}',
  blocked_countries char(2)[] not null default '{}',
  valid_from timestamptz,
  valid_until timestamptz,
  license_reference text not null        -- preuve de droit obligatoire
);

-- ===== Monétisation =====
create table plans (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  interval plan_interval not null,
  price_cents int not null default 0,
  currency char(3) not null default 'XOF',
  is_premium boolean not null default false
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  plan_id uuid not null references plans(id),
  status subscription_status not null default 'active',
  payment_provider text,                 -- stripe | wave | orange_money (simulé tant que non validé)
  started_at timestamptz not null default now(),
  ends_at timestamptz
);

-- ===== Espace utilisateur =====
create table favorites (
  user_id uuid references profiles(id) on delete cascade,
  kind text not null check (kind in ('sport','team','competition')),
  ref_id uuid not null,
  primary key (user_id, kind, ref_id)
);

create table watch_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  match_id uuid not null references matches(id) on delete cascade,
  position_seconds int not null default 0,
  updated_at timestamptz not null default now(),
  unique (user_id, match_id)
);

create table devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  label text,
  platform text,
  push_token text,
  last_seen_at timestamptz not null default now()
);

-- ===== Journal d'audit =====
create table audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  action text not null,
  entity text,
  entity_id text,
  meta jsonb not null default '{}',
  created_at timestamptz not null default now()
);

-- ===== Création automatique du profil =====
create function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, display_name) values (new.id, new.raw_user_meta_data->>'display_name');
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- ===== Fonction utilitaire de rôle =====
create function is_staff() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('editor','admin','super_admin'))
$$;
create function is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('admin','super_admin'))
$$;

-- ===== RLS : tout est fermé par défaut =====
alter table profiles enable row level security;
alter table sports enable row level security;
alter table competitions enable row level security;
alter table teams enable row level security;
alter table players enable row level security;
alter table matches enable row level security;
alter table standings enable row level security;
alter table data_providers enable row level security;
alter table video_providers enable row level security;
alter table stream_sources enable row level security;
alter table broadcast_rights enable row level security;
alter table plans enable row level security;
alter table subscriptions enable row level security;
alter table favorites enable row level security;
alter table watch_history enable row level security;
alter table devices enable row level security;
alter table audit_logs enable row level security;

-- Lecture publique des données sportives et des plans
create policy "public read sports" on sports for select using (true);
create policy "public read competitions" on competitions for select using (true);
create policy "public read teams" on teams for select using (true);
create policy "public read players" on players for select using (true);
create policy "public read matches" on matches for select using (true);
create policy "public read standings" on standings for select using (true);
create policy "public read plans" on plans for select using (true);

-- Écriture réservée au personnel
create policy "staff write sports" on sports for all using (is_staff()) with check (is_staff());
create policy "staff write competitions" on competitions for all using (is_staff()) with check (is_staff());
create policy "staff write teams" on teams for all using (is_staff()) with check (is_staff());
create policy "staff write players" on players for all using (is_staff()) with check (is_staff());
create policy "staff write matches" on matches for all using (is_staff()) with check (is_staff());
create policy "staff write standings" on standings for all using (is_staff()) with check (is_staff());

-- Fournisseurs, sources et droits : admins uniquement (les apps passent par l'API, jamais en direct)
create policy "admin data_providers" on data_providers for all using (is_admin()) with check (is_admin());
create policy "admin video_providers" on video_providers for all using (is_admin()) with check (is_admin());
create policy "admin stream_sources" on stream_sources for all using (is_admin()) with check (is_admin());
create policy "admin broadcast_rights" on broadcast_rights for all using (is_admin()) with check (is_admin());
create policy "admin plans" on plans for all using (is_admin()) with check (is_admin());
create policy "admin audit" on audit_logs for select using (is_admin());

-- Données personnelles : chaque utilisateur accède uniquement aux siennes
create policy "own profile read" on profiles for select using (id = auth.uid() or is_admin());
create policy "own profile update" on profiles for update using (id = auth.uid())
  with check (id = auth.uid() and role = (select role from profiles where id = auth.uid()));
create policy "own subscriptions read" on subscriptions for select using (user_id = auth.uid() or is_admin());
create policy "own favorites" on favorites for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own history" on watch_history for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own devices" on devices for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ===== Données initiales =====
insert into sports (slug, name) values
 ('football','Football'),('basketball','Basketball'),('tennis','Tennis'),('volleyball','Volleyball'),
 ('rugby','Rugby'),('cricket','Cricket'),('baseball','Baseball'),('boxing','Boxe'),('mma','MMA'),
 ('formula1','Formule 1'),('motogp','MotoGP'),('athletics','Athlétisme'),('handball','Handball'),
 ('cycling','Cyclisme'),('swimming','Natation'),('esports','Sports électroniques');

insert into plans (code, name, interval, price_cents, is_premium) values
 ('free','Gratuit','free',0,false),
 ('monthly','Mensuel','monthly',0,false),
 ('quarterly','Trimestriel','quarterly',0,false),
 ('yearly','Annuel','yearly',0,false),
 ('premium','Premium','yearly',0,true);  -- prix à définir par le propriétaire
