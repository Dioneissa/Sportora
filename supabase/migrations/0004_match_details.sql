-- Profondeur de données : classements par groupe/portée, fiche détaillée de match, infos de compétition.
-- Les anciennes tables (dont `standings`) sont conservées telles quelles.

alter table competitions add column if not exists logo_url text;
alter table competitions add column if not exists season_label text;

-- Classement d'une compétition : une ligne par (saison, groupe, portée). `rows` est un tableau normalisé.
create table if not exists competition_tables (
  id uuid primary key default gen_random_uuid(),
  competition_id uuid not null references competitions(id) on delete cascade,
  season text not null default '',
  group_name text not null default '',
  scope text not null default 'overall' check (scope in ('overall','home','away')),
  rows jsonb not null default '[]',
  source text not null,                  -- fournisseur qui a fourni les données
  fetched_at timestamptz not null default now(),
  unique (competition_id, season, group_name, scope)
);

-- Fiche détaillée d'un match. Chaque colonne ne contient QUE ce que la source a fourni (jamais de valeur inventée).
create table if not exists match_details (
  match_id uuid primary key references matches(id) on delete cascade,
  source text not null,
  fetched_at timestamptz not null default now(),
  venue jsonb,                           -- {name, city, country, attendance}
  referee text,
  periods jsonb,                         -- score par période : {home:[..], away:[..]}
  events jsonb not null default '[]',    -- chronologie
  team_stats jsonb not null default '[]',-- [{key,label,home,away}]
  lineups jsonb not null default '[]',
  players jsonb not null default '[]',   -- statistiques individuelles (basket, etc.)
  h2h jsonb,
  form jsonb,
  coverage jsonb not null default '{}'   -- sections réellement fournies par la source
);

alter table competition_tables enable row level security;
alter table match_details enable row level security;
create policy "public read competition_tables" on competition_tables for select using (true);
create policy "public read match_details" on match_details for select using (true);
create policy "staff write competition_tables" on competition_tables for all using (is_staff()) with check (is_staff());
create policy "staff write match_details" on match_details for all using (is_staff()) with check (is_staff());
notify pgrst, 'reload schema';
