-- Permit deletion of an organization aggregate while preserving the owner
-- invariant for every organization that remains in the database.
create or replace function private.assert_organization_has_owner(p_organization_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Deferred membership triggers can fire after the parent organization has
  -- been removed by ON DELETE CASCADE. No surviving tenant exists to validate.
  if not exists (
    select 1 from public.organizations where id = p_organization_id
  ) then
    return;
  end if;

  if exists (
    select 1 from public.organizations
    where id = p_organization_id
      and onboarding_state = 'PENDING_AUTHORITY'
  ) then
    return;
  end if;

  if not exists (
    select 1
    from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles r on r.id = mr.role_id
    where m.organization_id = p_organization_id
      and m.status = 'ACTIVE'
      and r.key = 'OWNER'
  ) then
    raise exception 'ORGANIZATION_MUST_HAVE_ACTIVE_OWNER';
  end if;
end;
$$;

revoke execute on function private.assert_organization_has_owner(uuid)
from public, anon, authenticated;
