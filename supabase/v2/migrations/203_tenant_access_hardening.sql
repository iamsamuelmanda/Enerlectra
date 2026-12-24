-- 203: tenant access hardening derived from the December 2026 security assessment.
--
-- Findings addressed:
--   1. RLS helpers `private.is_active_member` and `private.has_org_permission`
--      did not verify that the organisation itself was ACTIVE. The API tenant
--      resolver blocks suspended/archived organisations, but a caller using a
--      Supabase access token directly against PostgREST bypassed that check.
--   2. `actors_update_self` allowed an authenticated actor to update every
--      column of its own actor row, including `status` and `actor_type`. A
--      suspended actor could therefore reactivate itself.
--   3. The action integrity trigger froze identity, target and consequence
--      fields but not `metadata`. Freeze it for every update so an approved
--      action's invocation binding cannot be edited later.
--   4. Re-assert the trigger-function ACL that was present in the repository
--      migrations but had drifted on the test project.
--
-- This migration is repository-only until reviewed and applied through the
-- normal controlled migration process. It does not mutate production.

-- 1. Organisation status participates in every RLS membership decision.
create or replace function private.is_active_member(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = 'public', 'pg_temp'
as $$
  select exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.organizations o on o.id = m.organization_id
    where a.auth_user_id = auth.uid()
      and a.status = 'ACTIVE'
      and m.organization_id = p_organization_id
      and m.status = 'ACTIVE'
      and o.status = 'ACTIVE'
  );
$$;

create or replace function private.has_org_permission(p_organization_id uuid, p_permission_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.actors a on a.id = m.actor_id
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    join public.organizations o on o.id = m.organization_id
    where (
      case when auth.jwt()->>'role' = 'service_role'
        then a.id = private.current_actor_id()
        else a.auth_user_id = auth.uid()
      end
    )
      and a.status = 'ACTIVE'
      and m.organization_id = p_organization_id
      and m.status = 'ACTIVE'
      and o.status = 'ACTIVE'
      and p.key = p_permission_key
  );
$$;

revoke all on function private.is_active_member(uuid) from public, anon;
grant execute on function private.is_active_member(uuid) to authenticated;

revoke all on function private.has_org_permission(uuid, text) from public, anon;
grant execute on function private.has_org_permission(uuid, text) to authenticated, service_role;

-- 2. Self-service profile updates cannot change administrative identity or
--    lifecycle columns. Only human-editable profile fields remain writable.
revoke update on public.actors from authenticated;
grant update (display_name, email, phone) on public.actors to authenticated;

-- 3. Freeze the complete execution contract once an action exists.
create or replace function private.enforce_action_integrity()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor_id uuid;
  v_has_create boolean;
  v_has_authorize boolean;
  v_is_system boolean;
begin
  v_actor_id := private.current_actor_id();
  v_is_system := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') = 'service_role';

  if tg_op = 'INSERT' then
    if new.status <> 'PROPOSED' then raise exception 'ACTION_MUST_START_PROPOSED'; end if;
    if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
    if new.requested_by_actor_id is distinct from v_actor_id then raise exception 'ACTION_REQUESTER_MUST_BE_CURRENT_ACTOR'; end if;
    v_has_create := private.has_org_permission(new.organization_id, 'action.create');
    if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
    if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;

    if new.scope_type = 'ORGANIZATION' and (
      new.work_item_id is not null
      or new.scope_key is null
      or length(btrim(new.scope_key)) not between 1 and 120
    ) then raise exception 'ACTION_SCOPE_TARGET_INVALID'; end if;
    if new.scope_type = 'WORK_ITEM' and (
      new.work_item_id is null or new.scope_key is not null
    ) then raise exception 'ACTION_SCOPE_TARGET_INVALID'; end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('SUCCEEDED','FAILED','CANCELLED') then raise exception 'ACTION_TERMINAL_IMMUTABLE'; end if;

    -- Everything that determines what will be executed is fixed at creation.
    -- `metadata` carries the capability invocation binding and must not be
    -- rewritten between proposal, approval and execution.
    if (
      old.organization_id is distinct from new.organization_id
      or old.work_item_id is distinct from new.work_item_id
      or old.scope_type is distinct from new.scope_type
      or old.scope_key is distinct from new.scope_key
      or old.action_type is distinct from new.action_type
      or old.consequence_class is distinct from new.consequence_class
      or old.requested_by_actor_id is distinct from new.requested_by_actor_id
      or old.requested_at is distinct from new.requested_at
      or old.idempotency_key is distinct from new.idempotency_key
      or old.target is distinct from new.target
      or old.metadata is distinct from new.metadata
    ) then raise exception 'AUTHORIZED_ACTION_FIELDS_IMMUTABLE'; end if;

    -- Only the authorization transition may establish approval attribution.
    if not (old.status = 'PROPOSED' and new.status = 'AUTHORIZED') and (
      old.authorized_by_actor_id is distinct from new.authorized_by_actor_id
      or old.authorized_at is distinct from new.authorized_at
      or old.authorization_metadata is distinct from new.authorization_metadata
    ) then raise exception 'AUTHORIZED_ACTION_FIELDS_IMMUTABLE'; end if;

    if old.status = 'PROPOSED' and new.status = 'AUTHORIZED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      v_has_authorize := private.has_org_permission(new.organization_id, 'action.authorize');
      if not v_has_authorize then raise exception 'ACTION_AUTHORIZE_PERMISSION_REQUIRED'; end if;
      if new.authorized_by_actor_id is distinct from v_actor_id then raise exception 'AUTHORIZED_BY_MUST_BE_CURRENT_ACTOR'; end if;
      new.authorized_at := coalesce(new.authorized_at, now());
      new.authorization_metadata := coalesce(new.authorization_metadata, '{}'::jsonb)
        || jsonb_build_object('authorized_status', old.status, 'authorized_at', new.authorized_at,
          'authorized_by_actor_id', v_actor_id, 'action_type', old.action_type,
          'consequence_class', old.consequence_class,
          'scope_type', old.scope_type, 'scope_key', old.scope_key);
      return new;
    end if;

    if old.status = 'PROPOSED' and new.status = 'CANCELLED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if not private.has_org_permission(new.organization_id, 'action.create') then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'AUTHORIZED' and new.status = 'EXECUTING' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.started_at := coalesce(new.started_at, now());
      return new;
    end if;

    if old.status = 'AUTHORIZED' and new.status = 'CANCELLED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'EXECUTING' and new.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      if new.status in ('SUCCEEDED','FAILED') then new.completed_at := coalesce(new.completed_at, now()); else new.completed_at := null; end if;
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status = 'EXECUTING' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := null;
      new.started_at := coalesce(new.started_at, now());
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status in ('SUCCEEDED','FAILED') then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    if old.status = 'EXECUTION_UNKNOWN' and new.status = 'CANCELLED' then
      if not v_is_system then
        if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if not private.has_org_permission(new.organization_id, 'work.execute') then raise exception 'WORK_EXECUTE_PERMISSION_REQUIRED'; end if;
      end if;
      new.completed_at := coalesce(new.completed_at, now());
      return new;
    end if;

    raise exception 'INVALID_ACTION_TRANSITION: % -> %', old.status, new.status;
  end if;
  return new;
end;
$$;

revoke all on function private.enforce_action_integrity() from public, anon, authenticated;

-- 4. Defence in depth: trigger functions are not directly callable by API
--    roles even though PostgreSQL rejects trigger invocation outside a trigger.
--    Re-assert the repository's empty-search-path convention as well, because
--    the test project had retained the earlier `pg_catalog, public` setting.
alter function public.capture_capability_operation_event() set search_path = pg_catalog;
revoke all on function public.capture_capability_operation_event() from public, anon, authenticated;
