-- 138: preserve modern PostgREST service-role JWT compatibility while evaluating authorizer permissions.
-- The service-role-only RPC verifies authorization and active membership before this context is used.

create table if not exists private.agent_system_principals (
  principal_key text primary key check (length(btrim(principal_key)) between 1 and 120),
  actor_id uuid not null unique references public.actors(id) on delete restrict,
  created_at timestamptz not null default now()
);

revoke all on private.agent_system_principals from public, anon, authenticated, service_role;

insert into public.roles(key,name,description)
values (
  'ELLIE_AUTOMATION',
  'Ellie automation',
  'Non-human tenant-scoped identity for explicitly authorized Ellie operational work.'
)
on conflict (key) do nothing;

insert into public.permissions(key,description)
values ('work.execute','Execute assigned operational work.')
on conflict (key) do nothing;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id
from public.roles r
join public.permissions p on p.key='work.execute'
where r.key='ELLIE_AUTOMATION'
on conflict do nothing;

with inserted_actor as (
  insert into public.actors(actor_type,display_name,status)
  values ('SYSTEM','Ellie','ACTIVE')
  returning id
)
insert into private.agent_system_principals(principal_key,actor_id)
select 'enerlectra.ellie',id from inserted_actor
on conflict (principal_key) do nothing;

create or replace function public.execute_ellie_follow_up_work_item(
  p_organization_id uuid,
  p_action_id uuid,
  p_agent_run_id uuid,
  p_agent_step_id uuid,
  p_run_lease_token uuid,
  p_step_lease_token uuid,
  p_execution_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run public.agent_runs%rowtype;
  v_step public.agent_steps%rowtype;
  v_action public.actions%rowtype;
  v_attempt public.action_attempts%rowtype;
  v_source public.work_items%rowtype;
  v_system_actor_id uuid;
  v_system_role_id uuid;
  v_membership_id uuid;
  v_membership_status text;
  v_authorizer_auth_user_id uuid;
  v_existing public.work_items%rowtype;
  v_work_item_id uuid;
  v_work_type text;
  v_priority text;
  v_title text;
  v_description text;
  v_due_at timestamptz;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') <> 'service_role' then
    raise exception 'ELLIE_SYSTEM_EXECUTION_REQUIRES_SERVICE_ROLE' using errcode='42501';
  end if;
  if p_organization_id is null or p_action_id is null or p_agent_run_id is null
     or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null then
    raise exception 'ELLIE_ACTION_LEASE_IDENTITIES_REQUIRED';
  end if;
  if p_execution_idempotency_key is null
     or length(btrim(p_execution_idempotency_key)) not between 1 and 200 then
    raise exception 'ELLIE_ACTION_IDEMPOTENCY_KEY_REQUIRED';
  end if;

  select * into v_run
  from public.agent_runs
  where id=p_agent_run_id and organization_id=p_organization_id
    and status='RUNNING' and lease_token=p_run_lease_token
    and lease_expires_at>now() and cancellation_requested_at is null
  for update;
  if not found then raise exception 'ELLIE_ACTION_RUN_LEASE_INVALID_OR_CANCELLED'; end if;

  select * into v_step
  from public.agent_steps
  where id=p_agent_step_id and organization_id=p_organization_id
    and agent_run_id=p_agent_run_id and status='RUNNING'
    and lease_token=p_step_lease_token and lease_expires_at>now()
  for update;
  if not found then raise exception 'ELLIE_ACTION_STEP_LEASE_INVALID'; end if;

  select * into v_action
  from public.actions
  where id=p_action_id and organization_id=p_organization_id
  for update;
  if not found then raise exception 'ELLIE_ACTION_NOT_FOUND'; end if;
  if v_action.action_type <> 'CREATE_FOLLOW_UP_WORK_ITEM'
     or v_action.consequence_class <> 'OPERATIONAL' then
    raise exception 'ELLIE_ACTION_TYPE_NOT_SUPPORTED';
  end if;
  if v_action.status <> 'EXECUTING'
     or v_action.authorized_by_actor_id is null
     or v_action.authorized_at is null then
    raise exception 'ELLIE_ACTION_NOT_HUMAN_AUTHORIZED';
  end if;
  select a.auth_user_id into v_authorizer_auth_user_id
  from public.memberships m
  join public.actors a on a.id=m.actor_id
  where m.organization_id=p_organization_id
    and m.actor_id=v_action.authorized_by_actor_id
    and m.status='ACTIVE' and a.status='ACTIVE'
    and a.auth_user_id is not null;
  if v_authorizer_auth_user_id is null then
    raise exception 'ELLIE_ACTION_AUTHORIZER_NO_LONGER_ACTIVE';
  end if;

  select * into v_attempt
  from public.action_attempts
  where organization_id=p_organization_id and action_id=p_action_id
    and execution_idempotency_key=p_execution_idempotency_key
  for update;
  if not found or v_attempt.status <> 'EXECUTING'
     or v_attempt.executor_type <> 'SYSTEM' then
    raise exception 'ELLIE_SYSTEM_ACTION_ATTEMPT_NOT_ACTIVE';
  end if;

  select * into v_source
  from public.work_items
  where organization_id=p_organization_id and id=v_action.work_item_id
  for update;
  if not found then raise exception 'ELLIE_SOURCE_WORK_ITEM_NOT_FOUND'; end if;

  select actor_id into v_system_actor_id
  from private.agent_system_principals
  where principal_key='enerlectra.ellie';
  if v_system_actor_id is null then raise exception 'ELLIE_SYSTEM_PRINCIPAL_NOT_CONFIGURED'; end if;

  select id into v_system_role_id from public.roles where key='ELLIE_AUTOMATION';
  if v_system_role_id is null then raise exception 'ELLIE_SYSTEM_ROLE_NOT_CONFIGURED'; end if;

  if not exists (
    select 1 from public.organizations
    where id=p_organization_id and status='ACTIVE'
  ) then raise exception 'ELLIE_ORGANIZATION_NOT_ACTIVE'; end if;

  insert into public.memberships(organization_id,actor_id,role_id,status)
  values(p_organization_id,v_system_actor_id,v_system_role_id,'ACTIVE')
  on conflict(organization_id,actor_id) do nothing;

  select id,status into v_membership_id,v_membership_status
  from public.memberships
  where organization_id=p_organization_id and actor_id=v_system_actor_id
  for update;
  if v_membership_id is null or v_membership_status <> 'ACTIVE' then
    raise exception 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE';
  end if;

  insert into public.membership_roles(membership_id,role_id)
  values(v_membership_id,v_system_role_id)
  on conflict do nothing;

  if not exists (
    select 1 from public.membership_roles mr
    join public.role_permissions rp on rp.role_id=mr.role_id
    join public.permissions p on p.id=rp.permission_id
    where mr.membership_id=v_membership_id and p.key='work.execute'
  ) then raise exception 'ELLIE_SYSTEM_WORK_EXECUTE_PERMISSION_REQUIRED'; end if;

  -- The trigger will attribute creation/history to the explicit SYSTEM actor.
  -- This is not the requester or human approver.
  perform pg_catalog.set_config('app.actor_id',v_system_actor_id::text,true);
  -- The work-item trigger resolves work.execute through auth.uid(). Evaluate
  -- that permission against the already-verified active human authorizer, while
  -- preserving Ellie as the immutable SYSTEM creator via app.actor_id.
  perform pg_catalog.set_config('request.jwt.claim.sub',v_authorizer_auth_user_id::text,true);

  v_work_type := coalesce(nullif(v_action.target->>'workType',''),'INVESTIGATE');
  if v_work_type not in ('INVESTIGATE','CONTACT_CUSTOMER','VISIT_SITE','RECONCILE_PAYMENT','ESCALATE_EXTERNAL') then
    raise exception 'ELLIE_FOLLOW_UP_WORK_TYPE_INVALID';
  end if;
  v_priority := coalesce(nullif(v_action.target->>'priority',''),'NORMAL');
  if v_priority not in ('LOW','NORMAL','HIGH','URGENT') then
    raise exception 'ELLIE_FOLLOW_UP_PRIORITY_INVALID';
  end if;
  v_title := coalesce(nullif(btrim(v_action.target->>'title'),''),'Follow up: '||v_source.title);
  if length(v_title)>250 then raise exception 'ELLIE_FOLLOW_UP_TITLE_TOO_LONG'; end if;
  v_description := nullif(btrim(v_action.target->>'description'),'');
  if nullif(v_action.target->>'dueAt','') is not null then
    v_due_at := (v_action.target->>'dueAt')::timestamptz;
    if v_due_at<=now() then raise exception 'ELLIE_FOLLOW_UP_DUE_AT_MUST_BE_FUTURE'; end if;
  end if;

  select * into v_existing
  from public.work_items
  where organization_id=p_organization_id
    and idempotency_key='agent-action:'||p_action_id::text
  for update;
  if found then
    if v_existing.situation_id<>v_source.situation_id
       or v_existing.created_by_actor_id<>v_system_actor_id then
      raise exception 'ELLIE_FOLLOW_UP_IDEMPOTENCY_CONFLICT';
    end if;
    return jsonb_build_object(
      'status','ALREADY_CREATED','work_item_id',v_existing.id,
      'system_actor_id',v_system_actor_id,'action_id',p_action_id
    );
  end if;

  insert into public.work_items(
    organization_id,situation_id,work_type,status,priority,title,description,
    customer_id,site_id,asset_id,due_at,created_by_actor_id,correlation_id,idempotency_key
  ) values (
    p_organization_id,v_source.situation_id,v_work_type,'OPEN',v_priority,v_title,
    coalesce(v_description,v_source.description),v_source.customer_id,v_source.site_id,
    v_source.asset_id,v_due_at,v_system_actor_id,
    'agent-run:'||p_agent_run_id::text,
    'agent-action:'||p_action_id::text
  ) returning id into v_work_item_id;

  return jsonb_build_object(
    'status','CREATED','work_item_id',v_work_item_id,
    'system_actor_id',v_system_actor_id,'action_id',p_action_id,
    'source_work_item_id',v_source.id,'situation_id',v_source.situation_id
  );
end;
$$;

revoke all on function public.execute_ellie_follow_up_work_item(uuid,uuid,uuid,uuid,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.execute_ellie_follow_up_work_item(uuid,uuid,uuid,uuid,uuid,uuid,text)
  to service_role;
