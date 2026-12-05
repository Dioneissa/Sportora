-- Chaînes de sport en direct gratuites et publiques (annuaire iptv-org, liste blanche de chaînes officielles/FAST).
-- Rafraîchi automatiquement par l'API (contrôle de disponibilité à chaque passage). Aucune protection contournée.
create table if not exists live_channels (
  id uuid primary key default gen_random_uuid(),
  external_id text not null unique,          -- identifiant iptv-org, ex. "Stadium.us"
  name text not null,
  country text,                              -- pays d'origine (ISO 3166-1 alpha-2)
  languages text[] not null default '{}',
  logo_url text,
  stream_url text not null,
  protocol stream_protocol not null default 'hls',
  source text not null default 'iptv-org',
  is_active boolean not null default true,   -- faux = le dernier contrôle a échoué
  last_checked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists live_channels_active_idx on live_channels (is_active, country);

alter table live_channels enable row level security;
-- Lecture réservée au personnel côté base ; le public passe par l'API (clé service) qui filtre.
create policy live_channels_staff_all on live_channels for all using (is_staff()) with check (is_staff());
