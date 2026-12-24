-- 099: let evidence-backed Ellie plans create a narrowly scoped Action proposal.
-- The proposal is attributed to the Ellie SYSTEM actor and cannot execute until
-- a different human with action.authorize approves it.

insert into public.roles(key,name,description)
values (
  'ELLIE_PROPOSAL',
  'Ellie proposal author',
  'Non-human identity permitted to create constrained operational Action proposals; cannot authorize or execute them.'
)
on conflict (key) do nothing;

insert into public.permissions(key,description)
values ('action.create','Create an operational action proposal.')
on conflict (key) do nothing;

insert into public.role_permissions(role_id,permission_id)
select r.id,p.id
from public.roles r
join public.permissions p on p.key='action.create'
where r.key='ELLIE_PROPOSAL'
on conflict do nothing;

create or replace function public.create_ellie_operational_action_proposal(
  p_organization_id uuid,
  p_agent_run_id uuid,
  p_agent_step_id uuid,
  p_run_lease_token uuid,
  p_step_lease_token uuid,
  p_situation_id uuid,
  p_source_work_item_id uuid,
  p_operation text,
  p_task_key text,
  p_rationale text,
  p_evidence_refs jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  if coalesce(current_setting('request.jwt.claim.role',true),'') <> 'service_role' then
    raise exception 'ELLIE_PROPOSAL_REQUIRES_SERVICE_ROLE' using errcode='42501';
  end if;
  if p_organization_id is null or p_agent_run_id is null or p_agent_step_id is null
     or p_run_lease_token is null or p_step_lease_token is null
     or p_situation_id is null or p_source_work_item_id is null then
    raise exception 'ELLIE_PROPOSAL_IDENTITIES_REQUIRED';
  end if;
  if p_operation not in ('INSPECT_SITE_OR_ASSET','ASSESS_REPAIR_REQUIREMENT')
     or p_task_key is distinct from p_source_work_item_id::text||':'||p_operation then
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
  -- is_active_member() is tied to the authenticated run requester; action
  -- attribution and action.create permission remain bound to the Ellie actor.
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
$$;

revoke all on function public.create_ellie_operational_action_proposal(
  uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,jsonb
) from public,anon,authenticated,service_role;
grant execute on function public.create_ellie_operational_action_proposal(
  uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,jsonb
) to service_role;
