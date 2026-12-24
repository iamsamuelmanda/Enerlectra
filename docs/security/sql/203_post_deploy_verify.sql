-- Migration 203 post-deploy assertions (read-only).
-- Every row must have passed = true. Run immediately after the controlled
-- migration runner records 203, before any traffic is restored.

with checks as (
  select
    'migration_203_recorded' as check_name,
    exists (
      select 1 from supabase_migrations.schema_migrations
      where name = '203_tenant_access_hardening'
    ) as passed
  union all
  select
    'is_active_member_requires_active_organisation',
    position('organizations' in lower(pg_get_functiondef('private.is_active_member(uuid)'::regprocedure))) > 0
    and pg_get_functiondef('private.is_active_member(uuid)'::regprocedure)
      ~* 'status[[:space:]]*=[[:space:]]*''ACTIVE'''
  union all
  select
    'has_org_permission_requires_active_organisation',
    position('organizations' in lower(pg_get_functiondef('private.has_org_permission(uuid,text)'::regprocedure))) > 0
    and pg_get_functiondef('private.has_org_permission(uuid,text)'::regprocedure)
      ~* 'status[[:space:]]*=[[:space:]]*''ACTIVE'''
  union all
  select
    'action_metadata_frozen_after_creation',
    coalesce(pg_get_functiondef('private.enforce_action_integrity()'::regprocedure)
      ~* 'old\.metadata[[:space:]]+is[[:space:]]+distinct[[:space:]]+from[[:space:]]+new\.metadata', false)
  union all
  select
    'actors_no_table_level_update_for_authenticated',
    not has_table_privilege('authenticated', 'public.actors', 'UPDATE')
  union all
  select
    'actor_profile_columns_still_editable',
    has_column_privilege('authenticated', 'public.actors', 'display_name', 'UPDATE')
    and has_column_privilege('authenticated', 'public.actors', 'email', 'UPDATE')
    and has_column_privilege('authenticated', 'public.actors', 'phone', 'UPDATE')
  union all
  select
    'actor_lifecycle_columns_not_editable',
    not has_column_privilege('authenticated', 'public.actors', 'status', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.actors', 'actor_type', 'UPDATE')
  union all
  select
    'trigger_function_not_executable_by_api_roles',
    not has_function_privilege('anon', 'public.capture_capability_operation_event()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.capture_capability_operation_event()', 'EXECUTE')
  union all
  select
    'trigger_function_search_path_pinned',
    coalesce((
      select p.proconfig @> array['search_path=pg_catalog']
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'capture_capability_operation_event'
    ), false)
  union all
  select
    'approval_exception_preserved',
    has_function_privilege('authenticated', 'public.decide_agent_approval(uuid,uuid,text,text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.decide_agent_approval(uuid,uuid,text,text)', 'EXECUTE')
  union all
  select
    'purge_marker_exception_preserved',
    coalesce((
      select p.proconfig is null
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname = 'mark_tenant_aggregate_purge'
    ), false)
)
select check_name, passed
from checks
order by passed asc, check_name asc;

-- Authenticated acceptance checks are performed separately with real sessions:
--   1. profile display_name/email/phone update succeeds;
--   2. suspended actor cannot update status/actor_type;
--   3. suspended organisation returns zero rows and cannot self-reactivate;
--   4. service_role recovery of a suspended organisation succeeds;
--   5. action metadata/target/consequence_class rewrite is rejected after approval;
--   6. PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED still succeeds;
--   7. terminal action mutation is rejected;
--   8. anon has no table access.
