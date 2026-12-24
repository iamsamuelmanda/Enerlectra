-- People were shown as "Team member" because actors.display_name was never filled: the name a
-- person types at sign-up or in setup is saved on their sign-in profile (auth user metadata
-- full_name), not on their actor. This fills missing names from the profile once, and keeps the
-- actor's name in step when the person changes the name on their profile later.

update public.actors a
   set display_name = left(btrim(u.raw_user_meta_data->>'full_name'), 120), updated_at = now()
  from auth.users u
 where u.id = a.auth_user_id
   and nullif(btrim(a.display_name), '') is null
   and nullif(btrim(u.raw_user_meta_data->>'full_name'), '') is not null;

create function public.sync_actor_name_from_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  new_name text := nullif(btrim(new.raw_user_meta_data->>'full_name'), '');
  old_name text := nullif(btrim(old.raw_user_meta_data->>'full_name'), '');
begin
  if new_name is not null and new_name is distinct from old_name then
    -- Only replace a name that is empty or still the previous profile name, so a name set
    -- elsewhere on purpose is not overwritten.
    update public.actors a
       set display_name = left(new_name, 120), updated_at = now()
     where a.auth_user_id = new.id
       and (nullif(btrim(a.display_name), '') is null or a.display_name = old_name);
  end if;
  return new;
end;
$$;
revoke all on function public.sync_actor_name_from_profile() from public, anon, authenticated;

create trigger sync_actor_name_from_profile
after update of raw_user_meta_data on auth.users
for each row execute function public.sync_actor_name_from_profile();
