-- Atomic organization operating-context update.
-- Applied and contract-checked on the isolated test project only.
-- All writes and the audit record execute in one PostgreSQL transaction.

create or replace function public.server_update_organization_context(
  p_organization_id uuid,
  p_actor_id uuid,
  p_profile_name text,
  p_profile_configuration jsonb,
  p_business_models jsonb,
  p_capabilities jsonb,
  p_policies jsonb,
  p_correlation_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_profile public.operating_model_profiles%rowtype;
  v_now timestamptz := pg_catalog.now();
  v_policy jsonb;
begin
  if p_organization_id is null or p_actor_id is null then
    raise exception 'ORGANIZATION_AND_ACTOR_REQUIRED';
  end if;
  if p_profile_name is null or pg_catalog.length(pg_catalog.btrim(p_profile_name)) < 1
     or pg_catalog.length(pg_catalog.btrim(p_profile_name)) > 120 then
    raise exception 'INVALID_PROFILE_NAME';
  end if;
  if pg_catalog.jsonb_typeof(coalesce(p_profile_configuration, '{}'::jsonb)) <> 'object'
     or pg_catalog.jsonb_typeof(coalesce(p_business_models, '[]'::jsonb)) <> 'array'
     or pg_catalog.jsonb_typeof(coalesce(p_capabilities, '[]'::jsonb)) <> 'array'
     or pg_catalog.jsonb_typeof(coalesce(p_policies, '[]'::jsonb)) <> 'array' then
    raise exception 'INVALID_CONTEXT_PAYLOAD';
  end if;

  if not exists (
    select 1 from public.memberships m
    join public.actors a on a.id = m.actor_id
    where m.organization_id = p_organization_id and m.actor_id = p_actor_id
      and m.status = 'ACTIVE' and a.status = 'ACTIVE'
  ) then
    raise exception 'ACTOR_NOT_ACTIVE_MEMBER';
  end if;

  if not exists (
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where m.organization_id = p_organization_id and m.actor_id = p_actor_id
      and m.status = 'ACTIVE' and p.key = 'organization.manage'
  ) then
    raise exception 'ORGANIZATION_MANAGE_PERMISSION_REQUIRED';
  end if;

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(coalesce(p_business_models, '[]'::jsonb)) as x(item)
    where pg_catalog.jsonb_typeof(x.item) <> 'string'
       or pg_catalog.length(pg_catalog.btrim(x.item #>> '{}')) = 0
       or pg_catalog.length(pg_catalog.btrim(x.item #>> '{}')) > 100
  ) then raise exception 'INVALID_BUSINESS_MODEL'; end if;

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(coalesce(p_capabilities, '[]'::jsonb)) as x(item)
    where pg_catalog.jsonb_typeof(x.item) <> 'object'
       or coalesce(x.item->>'key','') = ''
       or coalesce(x.item->>'status','') not in ('ENABLED','DISABLED','CONFIGURED')
       or pg_catalog.jsonb_typeof(coalesce(x.item->'configuration','{}'::jsonb)) <> 'object'
  ) then raise exception 'INVALID_CAPABILITY'; end if;

  if exists (
    select 1 from pg_catalog.jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) as x(item)
    where pg_catalog.jsonb_typeof(x.item) <> 'object'
       or coalesce(x.item->>'key','') = ''
       or pg_catalog.jsonb_typeof(coalesce(x.item->'value','{}'::jsonb)) <> 'object'
  ) then raise exception 'INVALID_POLICY'; end if;

  if (select count(*) <> count(distinct value)
      from pg_catalog.jsonb_array_elements_text(coalesce(p_business_models, '[]'::jsonb)) as x(value)) then
    raise exception 'DUPLICATE_BUSINESS_MODEL';
  end if;
  if (select count(*) <> count(distinct x.item->>'key')
      from pg_catalog.jsonb_array_elements(coalesce(p_capabilities, '[]'::jsonb)) as x(item)) then
    raise exception 'DUPLICATE_CAPABILITY';
  end if;
  if (select count(*) <> count(distinct x.item->>'key')
      from pg_catalog.jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) as x(item)) then
    raise exception 'DUPLICATE_POLICY';
  end if;

  insert into public.operating_model_profiles (
    organization_id, name, status, configuration, updated_at
  ) values (
    p_organization_id, pg_catalog.btrim(p_profile_name), 'ACTIVE',
    coalesce(p_profile_configuration, '{}'::jsonb), v_now
  )
  on conflict (organization_id) do update set
    name = excluded.name, status = 'ACTIVE',
    configuration = excluded.configuration, updated_at = v_now
  returning * into v_profile;

  delete from public.operating_model_business_models
  where organization_id = p_organization_id
    and operating_model_profile_id = v_profile.id;

  insert into public.operating_model_business_models (
    organization_id, operating_model_profile_id, business_model_key, is_primary
  )
  select p_organization_id, v_profile.id, x.value, x.ordinality = 1
  from pg_catalog.jsonb_array_elements_text(coalesce(p_business_models, '[]'::jsonb))
       with ordinality as x(value, ordinality);

  insert into public.organization_capabilities (
    organization_id, capability_key, status, configuration,
    enabled_at, disabled_at, updated_at
  )
  select p_organization_id, x.item->>'key', x.item->>'status',
    coalesce(x.item->'configuration','{}'::jsonb),
    case when x.item->>'status' = 'DISABLED' then null else v_now end,
    case when x.item->>'status' = 'DISABLED' then v_now else null end, v_now
  from pg_catalog.jsonb_array_elements(coalesce(p_capabilities, '[]'::jsonb)) as x(item)
  on conflict (organization_id, capability_key) do update set
    status = excluded.status, configuration = excluded.configuration,
    enabled_at = excluded.enabled_at, disabled_at = excluded.disabled_at,
    updated_at = v_now;

  for v_policy in
    select x.item from pg_catalog.jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) as x(item)
  loop
    update public.organization_policies
    set value = coalesce(v_policy->'value','{}'::jsonb), updated_at = v_now
    where organization_id = p_organization_id
      and policy_key = v_policy->>'key'
      and status = 'ACTIVE' and effective_to is null;

    if not found then
      insert into public.organization_policies (
        organization_id, policy_key, value, status, effective_from, effective_to
      ) values (
        p_organization_id, v_policy->>'key',
        coalesce(v_policy->'value','{}'::jsonb), 'ACTIVE', v_now, null
      );
    end if;
  end loop;

  insert into public.audit_records (
    organization_id, actor_id, action, resource_type, resource_id,
    outcome, correlation_id, metadata, occurred_at
  ) values (
    p_organization_id, p_actor_id, 'ORGANIZATION_CONTEXT_UPDATED',
    'OPERATING_MODEL_PROFILE', v_profile.id, 'SUCCESS', p_correlation_id,
    jsonb_build_object(
      'businessModels', coalesce(p_business_models, '[]'::jsonb),
      'capabilities', coalesce(p_capabilities, '[]'::jsonb),
      'policyKeys', coalesce((select jsonb_agg(x.item->>'key')
        from pg_catalog.jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) as x(item)), '[]'::jsonb)
    ), v_now
  );

  return jsonb_build_object(
    'success', true, 'profileId', v_profile.id, 'profileName', v_profile.name,
    'profileConfiguration', v_profile.configuration,
    'businessModels', coalesce(p_business_models, '[]'::jsonb),
    'capabilities', coalesce((select jsonb_agg(x.item->>'key')
      from pg_catalog.jsonb_array_elements(coalesce(p_capabilities, '[]'::jsonb)) as x(item)
      where x.item->>'status' <> 'DISABLED'), '[]'::jsonb),
    'capabilityConfiguration', coalesce((select jsonb_object_agg(x.item->>'key', coalesce(x.item->'configuration','{}'::jsonb))
      from pg_catalog.jsonb_array_elements(coalesce(p_capabilities, '[]'::jsonb)) as x(item)
      where x.item->>'status' <> 'DISABLED'), '{}'::jsonb),
    'policies', coalesce((select jsonb_object_agg(x.item->>'key', coalesce(x.item->'value','{}'::jsonb))
      from pg_catalog.jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) as x(item)), '{}'::jsonb)
  );
end;
$function$;

revoke execute on function public.server_update_organization_context(uuid,uuid,text,jsonb,jsonb,jsonb,jsonb,text)
from public, anon, authenticated;
grant execute on function public.server_update_organization_context(uuid,uuid,text,jsonb,jsonb,jsonb,jsonb,text)
to service_role;
