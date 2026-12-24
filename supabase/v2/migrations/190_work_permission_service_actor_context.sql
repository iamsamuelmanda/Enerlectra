-- Server RPCs establish app.actor_id after validating the actor and tenant.
-- Only service-role requests may use that context. Browser RLS stays tied to auth.uid().
create or replace function private.has_org_permission(
  p_organization_id uuid, p_permission_key text
) returns boolean
language sql stable security definer set search_path = '' as $function$
  select exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where (
      case when auth.jwt()->>'role' = 'service_role'
        then a.id = private.current_actor_id()
        else a.auth_user_id = auth.uid()
      end
    )
      and a.status = 'ACTIVE'
      and m.organization_id = p_organization_id
      and m.status = 'ACTIVE'
      and p.key = p_permission_key
  );
$function$;
revoke all on function private.has_org_permission(uuid,text) from public,anon;
grant execute on function private.has_org_permission(uuid,text) to authenticated,service_role;
