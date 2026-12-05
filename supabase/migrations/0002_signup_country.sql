-- Le pays déclaré à l'inscription est mémorisé dans le profil (préférence / facturation).
-- Il ne sert PAS de preuve de territoire : le contrôle des droits vidéo utilise le pays détecté côté serveur.
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare c text := upper(new.raw_user_meta_data->>'country_code');
begin
  insert into profiles (id, display_name, country_code)
  values (new.id, new.raw_user_meta_data->>'display_name', case when c ~ '^[A-Z]{2}$' then c else null end);
  return new;
end $$;
