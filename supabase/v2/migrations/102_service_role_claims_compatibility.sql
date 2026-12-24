-- 102: recognise service-role requests from the complete JWT claims object.
-- Modern PostgREST may populate request.jwt.claims without setting the legacy
-- scalar request.jwt.claim.role GUC. Preserve legacy compatibility and read
-- the signed role claim through auth.jwt() for Ellie proposal/execution and
-- trusted action-trigger checks.;

CREATE OR REPLACE FUNCTION private.enforce_action_attempt_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_action_status text;
  v_current_actor uuid;
  v_is_system boolean;
begin
  v_current_actor := private.current_actor_id();
  v_is_system := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') = 'service_role';

  select a.status into v_action_status
  from public.actions a
  where a.organization_id = new.organization_id and a.id = new.action_id;

  if v_action_status is null then raise exception 'ACTION_NOT_FOUND'; end if;

  if tg_op = 'INSERT' then
    if v_action_status not in ('AUTHORIZED','EXECUTING','EXECUTION_UNKNOWN') then raise exception 'ACTION_NOT_EXECUTABLE'; end if;
    if new.status <> 'CREATED' then raise exception 'ATTEMPT_MUST_START_CREATED'; end if;

    if new.executor_type = 'HUMAN' then
      if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      if new.executor_actor_id <> v_current_actor then raise exception 'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR'; end if;
      if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
    elsif new.executor_type = 'SYSTEM' then
      if not v_is_system then raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION'; end if;
      if nullif(btrim(new.metadata ->> 'system_principal'), '') is null then raise exception 'SYSTEM_PRINCIPAL_REQUIRED'; end if;
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN','CANCELLED') then raise exception 'ATTEMPT_TERMINAL_IMMUTABLE'; end if;

    if old.organization_id <> new.organization_id
      or old.action_id <> new.action_id
      or old.attempt_number <> new.attempt_number
      or old.executor_type <> new.executor_type
      or old.executor_actor_id is distinct from new.executor_actor_id
      or old.execution_idempotency_key <> new.execution_idempotency_key then
      raise exception 'ATTEMPT_IDENTITY_IMMUTABLE';
    end if;

    if old.status = 'CREATED' and new.status in ('EXECUTING','CANCELLED') then
      if new.executor_type = 'HUMAN' then
        if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
        if new.executor_actor_id <> v_current_actor then raise exception 'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR'; end if;
      elsif not v_is_system then
        raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION';
      end if;

      if new.status = 'EXECUTING' then new.started_at := coalesce(new.started_at, now());
      else new.finished_at := coalesce(new.finished_at, now());
      end if;
      return new;
    end if;

    if old.status = 'EXECUTING' and new.status in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
      if new.executor_type = 'HUMAN' then
        if v_current_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      elsif not v_is_system then
        raise exception 'SYSTEM_ATTEMPTS_REQUIRE_TRUSTED_SERVER_EXECUTION';
      end if;
      new.started_at := coalesce(new.started_at, old.started_at, now());
      new.finished_at := coalesce(new.finished_at, now());
      return new;
    end if;

    raise exception 'INVALID_ATTEMPT_TRANSITION: % -> %', old.status, new.status;
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION private.enforce_action_integrity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    if new.requested_by_actor_id <> v_actor_id then raise exception 'ACTION_REQUESTER_MUST_BE_CURRENT_ACTOR'; end if;
    v_has_create := private.has_org_permission(new.organization_id, 'action.create');
    if not v_has_create then raise exception 'ACTION_CREATE_PERMISSION_REQUIRED'; end if;
    if not private.is_active_member(new.organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status in ('SUCCEEDED','FAILED','CANCELLED') then raise exception 'ACTION_TERMINAL_IMMUTABLE'; end if;

    if old.status <> 'PROPOSED' and (
      old.organization_id <> new.organization_id
      or old.work_item_id <> new.work_item_id
      or old.action_type <> new.action_type
      or old.consequence_class <> new.consequence_class
      or old.requested_by_actor_id <> new.requested_by_actor_id
      or old.requested_at <> new.requested_at
      or old.idempotency_key is distinct from new.idempotency_key
      or old.target is distinct from new.target
    ) then raise exception 'AUTHORIZED_ACTION_FIELDS_IMMUTABLE'; end if;

    if old.status = 'PROPOSED' and new.status = 'AUTHORIZED' then
      if v_actor_id is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
      v_has_authorize := private.has_org_permission(new.organization_id, 'action.authorize');
      if not v_has_authorize then raise exception 'ACTION_AUTHORIZE_PERMISSION_REQUIRED'; end if;
      if new.authorized_by_actor_id <> v_actor_id then raise exception 'AUTHORIZED_BY_MUST_BE_CURRENT_ACTOR'; end if;
      new.authorized_at := coalesce(new.authorized_at, now());
      new.authorization_metadata := coalesce(new.authorization_metadata, '{}'::jsonb)
        || jsonb_build_object('authorized_status', old.status, 'authorized_at', new.authorized_at,
          'authorized_by_actor_id', v_actor_id, 'action_type', old.action_type,
          'consequence_class', old.consequence_class);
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
$function$
;

CREATE OR REPLACE FUNCTION public.create_ellie_operational_action_proposal(p_organization_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_situation_id uuid, p_source_work_item_id uuid, p_operation text, p_task_key text, p_rationale text, p_evidence_refs jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_run public.agent_runs%rowtype;
  v_step public.agent_steps%rowtype;
  v_analysis public.agent_steps%rowtype;
  v_source public.work_items%rowtype;
  v_finding jsonb;
  v_system_actor_id uuid;
  v_automation_role_id uuid;
  v_proposal_role_id uuid;
  v_membership_id uuid;
  v_membership_status text;
  v_requester public.actors%rowtype;
  v_action public.actions%rowtype;
  v_idempotency_key text;
  v_priority text;
  v_title text;
  v_description text;
  v_action_id uuid;
begin
  if coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(auth.jwt() ->> 'role', ''), '') <> 'service_role' then
    raise exception 'ELLIE_PROPOSAL_REQUIRES_SERVICE_ROLE' using errcode='42501';
  end if;
  if p_organization_id is null or p_agent_run_id is null or p_agent_step_id is null
     or p_run_lease_token is null or p_step_lease_token is null
     or p_situation_id is null or p_source_work_item_id is null then
    raise exception 'ELLIE_PROPOSAL_IDENTITIES_REQUIRED';
  end if;
  if p_operation not in ('INSPECT_SITE_OR_ASSET','ASSESS_REPAIR_REQUIREMENT')
     or p_task_key is distinct from (p_source_work_item_id::text||':'||p_operation) then
    raise exception 'ELLIE_PROPOSAL_OPERATION_NOT_SUPPORTED';
  end if;
  if p_rationale is null or length(btrim(p_rationale)) not between 1 and 1000 then
    raise exception 'ELLIE_PROPOSAL_RATIONALE_REQUIRED';
  end if;
  if p_evidence_refs is null or pg_catalog.jsonb_typeof(p_evidence_refs)<>'array'
     or pg_catalog.jsonb_array_length(p_evidence_refs) not between 2 and 20 then
    raise exception 'ELLIE_PROPOSAL_EVIDENCE_REQUIRED';
  end if;
  if not (p_evidence_refs @> pg_catalog.jsonb_build_array(p_situation_id::text))
     or not (p_evidence_refs @> pg_catalog.jsonb_build_array(p_source_work_item_id::text)) then
    raise exception 'ELLIE_PROPOSAL_EVIDENCE_BINDING_REQUIRED';
  end if;

  select * into v_run
  from public.agent_runs
  where id=p_agent_run_id and organization_id=p_organization_id
    and status='RUNNING' and lease_token=p_run_lease_token
    and lease_expires_at>pg_catalog.now() and cancellation_requested_at is null
  for update;
  if not found then raise exception 'ELLIE_PROPOSAL_RUN_LEASE_INVALID_OR_CANCELLED'; end if;

  select * into v_step
  from public.agent_steps
  where id=p_agent_step_id and organization_id=p_organization_id
    and agent_run_id=p_agent_run_id and step_type='PLAN_OPERATIONAL_RESPONSE'
    and status='RUNNING' and lease_token=p_step_lease_token
    and lease_expires_at>pg_catalog.now()
  for update;
  if not found then raise exception 'ELLIE_PROPOSAL_STEP_LEASE_INVALID'; end if;

  select * into v_analysis
  from public.agent_steps
  where organization_id=p_organization_id and agent_run_id=p_agent_run_id
    and step_type='ANALYZE_OPERATIONAL_STATE' and status='SUCCEEDED'
    and sequence_number<v_step.sequence_number
  order by sequence_number desc limit 1;
  if not found or v_analysis.output->>'organizationId' is distinct from p_organization_id::text then
    raise exception 'ELLIE_PROPOSAL_ANALYSIS_NOT_FOUND';
  end if;

  select finding into v_finding
  from pg_catalog.jsonb_array_elements(v_analysis.output->'findings') as finding
  where finding->>'situationId'=p_situation_id::text
    and finding->'evidenceRefs' @> pg_catalog.jsonb_build_array(p_source_work_item_id::text)
    and exists (
      select 1
      from pg_catalog.jsonb_array_elements(coalesce(finding->'workItems','[]'::jsonb)) as work_item
      where work_item->>'id'=p_source_work_item_id::text
    )
  limit 1;
  if v_finding is null or not (v_finding->'evidenceRefs' @> p_evidence_refs) then
    raise exception 'ELLIE_PROPOSAL_EVIDENCE_NOT_IN_ANALYSIS';
  end if;

  select * into v_source
  from public.work_items
  where id=p_source_work_item_id and organization_id=p_organization_id
    and situation_id=p_situation_id and status not in ('COMPLETED','CANCELLED')
  for update;
  if not found then raise exception 'ELLIE_PROPOSAL_SOURCE_WORK_NOT_FOUND'; end if;
  if (p_operation='INSPECT_SITE_OR_ASSET' and v_source.work_type not in ('VISIT_SITE','INSPECT'))
     or (p_operation='ASSESS_REPAIR_REQUIREMENT' and v_source.work_type<>'REPAIR') then
    raise exception 'ELLIE_PROPOSAL_SOURCE_WORK_TYPE_MISMATCH';
  end if;

  if not exists (
    select 1 from public.organizations
    where id=p_organization_id and status='ACTIVE'
  ) then raise exception 'ELLIE_PROPOSAL_ORGANIZATION_NOT_ACTIVE'; end if;

  select * into v_requester
  from public.actors
  where id=v_run.requested_by_actor_id and actor_type='HUMAN' and status='ACTIVE'
    and auth_user_id is not null;
  if not found or not exists (
    select 1 from public.memberships m
    where m.organization_id=p_organization_id and m.actor_id=v_requester.id and m.status='ACTIVE'
  ) then raise exception 'ELLIE_PROPOSAL_RUN_REQUESTER_NOT_ACTIVE_MEMBER'; end if;

  select actor_id into v_system_actor_id
  from private.agent_system_principals
  where principal_key='enerlectra.ellie';
  if v_system_actor_id is null then raise exception 'ELLIE_SYSTEM_PRINCIPAL_NOT_CONFIGURED'; end if;

  select id into v_automation_role_id from public.roles where key='ELLIE_AUTOMATION';
  select id into v_proposal_role_id from public.roles where key='ELLIE_PROPOSAL';
  if v_automation_role_id is null or v_proposal_role_id is null then
    raise exception 'ELLIE_PROPOSAL_ROLE_NOT_CONFIGURED';
  end if;

  insert into public.memberships(organization_id,actor_id,role_id,status)
  values(p_organization_id,v_system_actor_id,v_automation_role_id,'ACTIVE')
  on conflict(organization_id,actor_id) do nothing;

  select id,status into v_membership_id,v_membership_status
  from public.memberships
  where organization_id=p_organization_id and actor_id=v_system_actor_id
  for update;
  if v_membership_id is null or v_membership_status<>'ACTIVE' then
    raise exception 'ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE';
  end if;

  insert into public.membership_roles(membership_id,role_id,is_primary)
  values(v_membership_id,v_proposal_role_id,false)
  on conflict(membership_id,role_id) do nothing;

  perform pg_catalog.set_config('app.actor_id',v_system_actor_id::text,true);
  perform pg_catalog.set_config('request.jwt.claim.sub',v_requester.auth_user_id::text,true);
  if not private.has_org_permission(p_organization_id,'action.create') then
    raise exception 'ELLIE_ACTION_CREATE_PERMISSION_REQUIRED';
  end if;

  v_idempotency_key:='ellie-plan:'||p_agent_run_id::text||':'||p_agent_step_id::text||':'||p_source_work_item_id::text;
  select * into v_action from public.actions
  where organization_id=p_organization_id and idempotency_key=v_idempotency_key
  for update;
  if found then
    if v_action.requested_by_actor_id<>v_system_actor_id
       or v_action.work_item_id<>p_source_work_item_id
       or v_action.action_type<>'CREATE_FOLLOW_UP_WORK_ITEM'
       or v_action.consequence_class<>'OPERATIONAL' then
      raise exception 'ELLIE_PROPOSAL_IDEMPOTENCY_CONFLICT';
    end if;
    return pg_catalog.jsonb_build_object(
      'status','ALREADY_PROPOSED','action_id',v_action.id,
      'consequence_class',v_action.consequence_class,'rationale',p_rationale
    );
  end if;

  v_priority:=case upper(coalesce(v_finding->>'severity','MEDIUM'))
    when 'CRITICAL' then 'URGENT' when 'HIGH' then 'HIGH' else 'NORMAL' end;
  v_title:=left('Follow up: '||v_source.title,250);
  v_description:=left(
    btrim(p_rationale)||E'\n\nEvidence references: '||
    (select pg_catalog.string_agg(value#>>'{}',', ') from pg_catalog.jsonb_array_elements(p_evidence_refs)),
    1900
  );

  insert into public.actions(
    organization_id,work_item_id,action_type,consequence_class,status,
    requested_by_actor_id,idempotency_key,target,metadata
  ) values (
    p_organization_id,p_source_work_item_id,'CREATE_FOLLOW_UP_WORK_ITEM','OPERATIONAL','PROPOSED',
    v_system_actor_id,v_idempotency_key,
    pg_catalog.jsonb_build_object(
      'workType','INVESTIGATE','priority',v_priority,'title',v_title,
      'description',v_description
    ),
    pg_catalog.jsonb_build_object(
      'proposalSource','ELLIE_EVIDENCE_BACKED_OPERATIONAL_PLAN',
      'agentRunId',p_agent_run_id,'planStepId',p_agent_step_id,
      'analysisStepId',v_analysis.id,'taskKey',p_task_key,
      'operation',p_operation,'situationId',p_situation_id,
      'sourceWorkItemId',p_source_work_item_id,
      'evidenceRefs',p_evidence_refs,'rationale',p_rationale
    )
  ) returning id into v_action_id;

  return pg_catalog.jsonb_build_object(
    'status','PROPOSED','action_id',v_action_id,
    'consequence_class','OPERATIONAL','rationale',p_rationale
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.execute_ellie_follow_up_work_item(p_organization_id uuid, p_action_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_execution_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if not exists (
    select 1 from public.memberships m
    join public.actors a on a.id=m.actor_id
    where m.organization_id=p_organization_id
      and m.actor_id=v_action.authorized_by_actor_id
      and m.status='ACTIVE' and a.status='ACTIVE'
  ) then raise exception 'ELLIE_ACTION_AUTHORIZER_NO_LONGER_ACTIVE'; end if;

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
$function$;
