-- 101: keep Ellie-only roles bound to the canonical Ellie SYSTEM principal.
-- Prevent ordinary members from acquiring action-proposal/execution privileges
-- by assigning an Ellie role through either primary or secondary membership.

create or replace function private.enforce_ellie_system_role_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid;
  v_ellie_actor_id uuid;
  v_role_key text;
begin
  if tg_table_name='memberships' then
    v_actor_id:=new.actor_id;
  else
    select m.actor_id into v_actor_id
    from public.memberships m
    where m.id=new.membership_id;
  end if;

  select actor_id into v_ellie_actor_id
  from private.agent_system_principals
  where principal_key='enerlectra.ellie';

  select key into v_role_key
  from public.roles
  where id=new.role_id;

  if v_role_key in ('ELLIE_AUTOMATION','ELLIE_PROPOSAL')
     and v_actor_id is distinct from v_ellie_actor_id then
    raise exception 'ELLIE_SYSTEM_ROLE_REQUIRES_ELLIE_SYSTEM_ACTOR' using errcode='42501';
  end if;

  if v_actor_id=v_ellie_actor_id
     and v_role_key not in ('ELLIE_AUTOMATION','ELLIE_PROPOSAL') then
    raise exception 'ELLIE_SYSTEM_ACTOR_CANNOT_RECEIVE_HUMAN_ROLE' using errcode='42501';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_ellie_system_role_assignment() from public,anon,authenticated,service_role;

drop trigger if exists memberships_ellie_system_role_guard on public.memberships;
create trigger memberships_ellie_system_role_guard
before insert or update of actor_id,role_id on public.memberships
for each row execute function private.enforce_ellie_system_role_assignment();

drop trigger if exists membership_roles_ellie_system_role_guard on public.membership_roles;
create trigger membership_roles_ellie_system_role_guard
before insert or update of membership_id,role_id on public.membership_roles
for each row execute function private.enforce_ellie_system_role_assignment();
