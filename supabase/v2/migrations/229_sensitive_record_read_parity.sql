-- Align the two remaining legacy SELECT policies with Peekaboo. Accept only
-- the exact known legacy or hardened state; never discard an unexpected policy.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $migration$
declare
  target record;
  rel regclass;
  policy record;
  hardened text;
begin
  lock table public.recommendations, public.verifications in access exclusive mode;
  if exists (select from pg_roles where rolname in ('anon','authenticated') and rolbypassrls)
    or not has_function_privilege('authenticated','private.is_active_member(uuid)','execute')
    or not has_function_privilege('authenticated','private.has_org_permission(uuid,text)','execute') then
    raise exception 'Sensitive read migration: unexpected privileges';
  end if;

  for target in select * from (values
    ('recommendations','recommendation.read'),
    ('verifications','verification.read')
  ) as settings(table_name, permission_key)
  loop
    rel := to_regclass(format('public.%I',target.table_name));
    if not exists (select from pg_class where oid=rel and relrowsecurity and relforcerowsecurity)
      or not has_table_privilege('authenticated',rel,'select')
      or has_table_privilege('anon',rel,'select')
      or not has_table_privilege('service_role',rel,'select') then
      raise exception 'Sensitive read migration: unexpected grants or RLS on %',target.table_name;
    end if;

    select * into strict policy
      from pg_policies
      where schemaname='public' and tablename=target.table_name and cmd in ('SELECT','ALL');
    if policy.roles <> array['authenticated']::name[] or policy.cmd <> 'SELECT'
      or policy.permissive <> 'PERMISSIVE' or policy.with_check is not null then
      raise exception 'Sensitive read migration: unexpected SELECT policy on %',target.table_name;
    end if;

    hardened := format('(private.is_active_member(organization_id) AND private.has_org_permission(organization_id, %L::text))',target.permission_key);
    if policy.policyname=target.table_name||'_select_permission' and policy.qual=hardened then
      continue;
    end if;
    if policy.policyname<>target.table_name||'_select_member'
      or policy.qual is distinct from 'private.is_active_member(organization_id)' then
      raise exception 'Sensitive read migration: unknown SELECT predicate on %',target.table_name;
    end if;

    execute format(
      'alter policy %I on public.%I using (private.is_active_member(organization_id) and private.has_org_permission(organization_id, %L))',
      policy.policyname,target.table_name,target.permission_key
    );
    execute format('alter policy %I on public.%I rename to %I',
      policy.policyname,target.table_name,target.table_name||'_select_permission');
  end loop;
end;
$migration$;

commit;
