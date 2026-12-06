-- Cycle de vie du code d'activation court : validité limitée, usage unique, trace des codes retirés.
-- Ré-exécutable sans danger. Aucune donnée existante n'est supprimée.
alter table device_registry add column if not exists code_expires_at timestamptz;
update device_registry set code_expires_at = now() + interval '7 days' where code_expires_at is null;

-- Codes retirés (utilisés ou expirés) : conservés uniquement pour répondre « déjà utilisé » / « expiré » ; jamais réattribués.
create table if not exists retired_activation_codes (
  code text primary key,
  device_uuid uuid references device_registry(id) on delete set null,
  reason text not null check (reason in ('used', 'expired')),
  activation_id uuid references device_activations(id) on delete set null,
  retired_at timestamptz not null default now()
);
alter table retired_activation_codes enable row level security;
drop policy if exists "admin retired_activation_codes" on retired_activation_codes;
create policy "admin retired_activation_codes" on retired_activation_codes for all using (is_admin()) with check (is_admin());

insert into app_settings (key, value) values ('activation_code', '{"ttl_hours": 168}') on conflict (key) do nothing;
notify pgrst, 'reload schema';
