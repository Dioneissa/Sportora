-- GOAL API : suivi des compétitions, quota, scoreurs, vidéos, enrichissement joueurs/équipes.

-- Suivi administrable : seules les compétitions suivies sont synchronisées (économie du quota gratuit).
alter table competitions add column if not exists tracked boolean not null default false;
alter table competitions add column if not exists track_priority int not null default 0;   -- plus grand = plus prioritaire (direct, quota)
alter table competitions add column if not exists has_standings boolean;                   -- null = inconnu
alter table competitions add column if not exists has_scorers boolean;
alter table matches add column if not exists track_boost int not null default 0;           -- priorité manuelle d'un match (admin)

-- Compteur de requêtes par fournisseur et par jour (UTC) : la source de vérité reste l'en-tête X-RateLimit-Remaining.
create table if not exists provider_quota_usage (
  provider text not null,
  day date not null,
  used int not null default 0,
  remaining int,
  quota int,
  updated_at timestamptz not null default now(),
  primary key (provider, day)
);

-- Meilleurs buteurs / passeurs d'une compétition.
create table if not exists competition_scorers (
  competition_id uuid primary key references competitions(id) on delete cascade,
  season text not null default '',
  rows jsonb not null default '[]',
  source text not null,
  fetched_at timestamptz not null default now()
);

-- Vidéos de résumé (jamais des flux en direct).
create table if not exists videos (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references matches(id) on delete cascade,
  provider text not null,
  external_id text not null,
  title text not null,
  url text not null,
  host text,
  kind text not null default 'highlight',
  published_at timestamptz,
  unique (provider, external_id)
);
create index if not exists videos_match_idx on videos (match_id);

alter table players add column if not exists photo_url text;
alter table players add column if not exists nationality text;
alter table players add column if not exists birth_date date;
alter table players add column if not exists shirt_number int;
alter table players add column if not exists stats jsonb;           -- statistiques telles que fournies, jamais complétées
alter table players add column if not exists fetched_at timestamptz;
alter table teams add column if not exists venue jsonb;
alter table teams add column if not exists founded int;
alter table teams add column if not exists roster_fetched_at timestamptz;

alter table provider_quota_usage enable row level security;
alter table competition_scorers enable row level security;
alter table videos enable row level security;
create policy "public read competition_scorers" on competition_scorers for select using (true);
create policy "public read videos" on videos for select using (true);
create policy "admin quota" on provider_quota_usage for select using (is_admin());
create policy "staff write competition_scorers" on competition_scorers for all using (is_staff()) with check (is_staff());
create policy "staff write videos" on videos for all using (is_staff()) with check (is_staff());
notify pgrst, 'reload schema';
