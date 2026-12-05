-- Premium : offres administrables, abonnements (annulation/renouvellement), paiements, appareils autorisés.
-- Les écritures passent par l'API (clé serveur) : aucune politique d'écriture pour les utilisateurs.

alter table plans add column if not exists duration_days int;
alter table plans add column if not exists description text;
alter table plans add column if not exists features jsonb not null default '[]';
alter table plans add column if not exists is_active boolean not null default false;  -- une offre n'est proposée qu'une fois tarifée et activée
alter table plans add column if not exists sort_order int not null default 0;
alter table plans add column if not exists max_devices int not null default 2;

update plans set duration_days = 30  where code = 'monthly'   and duration_days is null;
update plans set duration_days = 90  where code = 'quarterly' and duration_days is null;
update plans set duration_days = 365 where code in ('yearly','premium') and duration_days is null;

alter table subscriptions add column if not exists cancel_at_period_end boolean not null default false;
alter table subscriptions add column if not exists cancelled_at timestamptz;
alter table subscriptions add column if not exists payment_id uuid;
create index if not exists subscriptions_user_idx on subscriptions (user_id, status);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles(id) on delete cascade,
  plan_id uuid not null references plans(id),
  amount_cents int not null,              -- figé à la création : le client n'envoie jamais de prix
  currency char(3) not null,
  provider text not null,                 -- simulated | (futur) wave | orange_money | stripe
  provider_ref text unique,
  status text not null default 'pending' check (status in ('pending','paid','failed','refunded')),
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  subscription_id uuid references subscriptions(id)
);
create index if not exists payments_user_idx on payments (user_id, created_at desc);

alter table devices add column if not exists device_key text;
alter table devices add column if not exists revoked_at timestamptz;
create unique index if not exists devices_user_key_idx on devices (user_id, device_key) where device_key is not null;

alter table payments enable row level security;
create policy "own payments read" on payments for select using (user_id = auth.uid() or is_admin());
notify pgrst, 'reload schema';
