-- Empreinte d'appareil : lie un appareil physique à son historique d'essai, même après réinstallation (nouveau Device ID).
-- Seul un HMAC (clé serveur) de l'identifiant plateforme est stocké, jamais la valeur brute. Ré-exécutable sans danger.
alter table device_registry add column if not exists fingerprint text;
alter table device_registry add column if not exists reinstall_of uuid references device_registry(id) on delete set null;
create index if not exists device_registry_fingerprint_idx on device_registry (fingerprint) where fingerprint is not null;

-- Registre durable des essais consommés (survit à la suppression d'un appareil).
create table if not exists device_fingerprints (
  fingerprint text primary key,
  platform text,
  trial_used_at timestamptz,
  created_at timestamptz not null default now()
);
alter table device_fingerprints enable row level security;
drop policy if exists "admin device_fingerprints" on device_fingerprints;
create policy "admin device_fingerprints" on device_fingerprints for all using (is_admin()) with check (is_admin());
notify pgrst, 'reload schema';
