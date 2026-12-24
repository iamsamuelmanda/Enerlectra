-- Migration 203 preflight capture (read-only).
-- Run against the target production project immediately before applying 203.
-- Save the output with the change record. Do not edit the database here.

\echo '== migration head before 203 =='
select version, name
from supabase_migrations.schema_migrations
order by version desc
limit 5;

\echo '== conflicting 203 record (must be zero rows before apply) =='
select version, name
from supabase_migrations.schema_migrations
where name = '203_tenant_access_hardening';

\echo '== private.is_active_member definition =='
select pg_get_functiondef('private.is_active_member(uuid)'::regprocedure);

\echo '== private.has_org_permission definition =='
select pg_get_functiondef('private.has_org_permission(uuid,text)'::regprocedure);

\echo '== private.enforce_action_integrity definition =='
select pg_get_functiondef('private.enforce_action_integrity()'::regprocedure);

\echo '== actors privileges before change =='
select grantee, privilege_type
from information_schema.table_privileges
where table_schema = 'public' and table_name = 'actors'
order by grantee, privilege_type;

select grantee, column_name, privilege_type
from information_schema.column_privileges
where table_schema = 'public' and table_name = 'actors'
order by grantee, column_name;

\echo '== trigger function ACL and settings before change =='
select n.nspname as schema, p.proname,
       pg_get_userbyid(p.proowner) as owner,
       p.proacl,
       p.proconfig
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname = 'capture_capability_operation_event';

\echo '== deliberate exceptions (must remain unchanged) =='
select pg_get_functiondef('public.decide_agent_approval(uuid,uuid,text,text)'::regprocedure);
select p.proconfig
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'private' and p.proname = 'mark_tenant_aggregate_purge';

\echo '== checkpoint =='
-- Take/confirm the Supabase backup or PITR checkpoint here and record its time.
-- Then apply 203 only through the controlled migration runner.
