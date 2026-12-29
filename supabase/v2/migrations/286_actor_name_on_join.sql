-- Migration 260 copies a person's name to their actor when the name changes on their sign-in
-- profile. Someone whose profile already has a name when they join (Google sign-in, or an account
-- made earlier) never triggers that change, so their team still sees "Team member". This fills the
-- name when the actor is created, and once more for anyone missed since 260.

create function public.fill_actor_name_from_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.auth_user_id is not null and nullif(btrim(new.display_name), '') is null then
    select left(nullif(btrim(u.raw_user_meta_data->>'full_name'), ''), 120)
      into new.display_name
      from auth.users u
     where u.id = new.auth_user_id;
  end if;
  return new;
end;
$$;
revoke all on function public.fill_actor_name_from_profile() from public, anon, authenticated;

create trigger fill_actor_name_from_profile
before insert on public.actors
for each row execute function public.fill_actor_name_from_profile();

update public.actors a
   set display_name = left(btrim(u.raw_user_meta_data->>'full_name'), 120), updated_at = now()
  from auth.users u
 where u.id = a.auth_user_id
   and nullif(btrim(a.display_name), '') is null
   and nullif(btrim(u.raw_user_meta_data->>'full_name'), '') is not null;
