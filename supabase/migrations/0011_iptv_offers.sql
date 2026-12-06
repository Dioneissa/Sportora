-- Offres IPTV unifiées : essai gratuit, abonnements payants et activations manuelles passent par le même moteur (device_activations).
-- Ré-exécutable sans danger. Aucune table ni donnée existante n'est supprimée ; le système « compte » (trials, subscriptions, plans) reste intact.

create table if not exists iptv_offers (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[a-z0-9_]{2,40}$'),
  name text not null,
  description text,
  kind text not null check (kind in ('trial', 'paid')),
  connection_id uuid references iptv_connections(id),
  inherits_from uuid references iptv_offers(id),        -- essai : reprend connexion et bouquet de cette offre quand ils ne sont pas définis ici
  bouquet_id uuid references bouquets(id),
  duration_days int not null check (duration_days between 1 and 3650),
  price_cents int not null default 0 check (price_cents >= 0),
  currency char(3) not null default 'XOF',
  max_devices int not null default 1 check (max_devices between 1 and 20),
  features jsonb not null default '[]',
  is_active boolean not null default false,              -- jamais proposée tant que l'administrateur ne l'a pas activée
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  check (kind = 'paid' or price_cents = 0),
  check (connection_id is not null or inherits_from is not null)
);

alter table device_activations add column if not exists offer_id uuid references iptv_offers(id);
alter table device_activations add column if not exists payment_id uuid references payments(id);
alter table device_activations add column if not exists source text not null default 'admin' check (source in ('admin', 'trial_auto', 'payment'));
update device_activations set source = 'trial_auto' where created_by is null and kind = 'trial' and source = 'admin';
create unique index if not exists device_activations_payment_uidx on device_activations (payment_id) where payment_id is not null;

-- Un paiement d'offre IPTV appartient à un appareil (compte facultatif). Assouplissement sans perte de données.
alter table payments alter column user_id drop not null;
alter table payments alter column plan_id drop not null;
alter table payments add column if not exists offer_id uuid references iptv_offers(id);
alter table payments add column if not exists device_uuid uuid references device_registry(id);
alter table payments add column if not exists activation_id uuid references device_activations(id);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'payments_target_chk') then
    alter table payments add constraint payments_target_chk check (plan_id is not null or offer_id is not null);
  end if;
end $$;
create index if not exists payments_device_idx on payments (device_uuid, created_at desc) where device_uuid is not null;

alter table iptv_offers enable row level security;
drop policy if exists "admin iptv_offers" on iptv_offers;
create policy "admin iptv_offers" on iptv_offers for all using (is_admin()) with check (is_admin());
notify pgrst, 'reload schema';
