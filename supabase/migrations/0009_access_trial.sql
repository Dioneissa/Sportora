-- Essai gratuit automatique, accès par offre, suspension, activation manuelle. Ré-exécutable sans danger.
-- L'essai est DÉSACTIVÉ par défaut : personne n'en reçoit tant qu'un administrateur ne l'active pas.

create table if not exists app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles(id) on delete set null
);
insert into app_settings (key, value)
values ('trial', '{"enabled": false, "days": 7, "plan_id": null, "enabled_at": null, "ip_daily_cap": 5}')
on conflict (key) do nothing;

-- Suspension : accès aux contenus bloqué, compte conservé.
alter table profiles add column if not exists suspended_at timestamptz;
alter table profiles add column if not exists suspended_reason text;

-- Un essai par client. Les signaux anti-doublon sont conservés HACHÉS (jamais l'e-mail ni l'adresse IP en clair).
create table if not exists trials (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references profiles(id) on delete cascade,
  plan_id uuid references plans(id),
  started_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > started_at),
  source text not null default 'auto' check (source in ('auto', 'admin')),
  device_hash text,
  email_hash text,
  ip_hash text,
  granted_by uuid references profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
-- Verrou final contre les comptes multiples (deux inscriptions simultanées : une seule passe).
create unique index if not exists trials_device_uidx on trials (device_hash) where source = 'auto' and device_hash is not null;
create unique index if not exists trials_email_uidx on trials (email_hash) where source = 'auto' and email_hash is not null;
create index if not exists trials_ip_idx on trials (ip_hash, created_at) where ip_hash is not null;

-- Chaînes comprises dans une offre. includes_all_channels = vrai : toutes les chaînes payantes (comportement historique).
alter table plans add column if not exists includes_all_channels boolean not null default true;
create table if not exists plan_channels (
  plan_id uuid not null references plans(id) on delete cascade,
  channel_id uuid not null references iptv_channels(id) on delete cascade,
  primary key (plan_id, channel_id)
);

-- Activation manuelle exceptionnelle par un administrateur : traçable.
alter table subscriptions add column if not exists granted_by uuid references profiles(id) on delete set null;
alter table subscriptions add column if not exists granted_reason text;

alter table app_settings enable row level security;
alter table trials enable row level security;
alter table plan_channels enable row level security;
drop policy if exists "admin app_settings" on app_settings;
create policy "admin app_settings" on app_settings for all using (is_admin()) with check (is_admin());
drop policy if exists "own trials read" on trials;
create policy "own trials read" on trials for select using (user_id = auth.uid() or is_admin());
drop policy if exists "admin plan_channels" on plan_channels;
create policy "admin plan_channels" on plan_channels for all using (is_admin()) with check (is_admin());
notify pgrst, 'reload schema';
