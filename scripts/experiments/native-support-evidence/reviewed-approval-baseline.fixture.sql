-- Captured historical baseline for disposable tests only. Do not install on shared databases.
CREATE OR REPLACE FUNCTION public.decide_agent_approval_with_target(p_approval_id uuid, p_organization_id uuid, p_decision text, p_decision_reason text DEFAULT NULL::text, p_expected_action_target jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid; v_approval public.agent_approval_requests%rowtype;
  v_run public.agent_runs%rowtype; v_action public.actions%rowtype;
  v_wakeup_id uuid; v_now timestamptz:=now();
begin
  v_actor:=private.current_actor_id();
  if v_actor is null then raise exception 'ACTIVE_ACTOR_REQUIRED'; end if;
  if p_decision is null or p_decision not in ('APPROVED','REJECTED') then raise exception 'INVALID_AGENT_APPROVAL_DECISION'; end if;
  if p_decision_reason is not null and length(p_decision_reason)>2000 then raise exception 'INVALID_AGENT_APPROVAL_REASON'; end if;
  select * into v_approval from public.agent_approval_requests
   where id=p_approval_id and organization_id=p_organization_id for update;
  if not found then return jsonb_build_object('status','NOT_FOUND'); end if;
  if not private.is_active_member(p_organization_id) then raise exception 'ACTIVE_ORG_MEMBERSHIP_REQUIRED'; end if;
  if not private.has_org_permission(p_organization_id,'action.authorize') then raise exception 'ACTION_AUTHORIZE_PERMISSION_REQUIRED'; end if;
  select * into v_run from public.agent_runs where id=v_approval.agent_run_id and organization_id=p_organization_id for update;
  if not found then raise exception 'AGENT_APPROVAL_RUN_NOT_FOUND'; end if;
  if v_approval.status<>'PENDING' then return jsonb_build_object('status',v_approval.status,'run_status',v_run.status); end if;
  if v_run.status<>'WAITING_APPROVAL' then raise exception 'AGENT_RUN_NOT_WAITING_FOR_APPROVAL'; end if;
  if v_actor=v_approval.requested_by_actor_id or v_actor=v_run.requested_by_actor_id then raise exception 'AGENT_APPROVAL_SEPARATION_OF_DUTIES_REQUIRED'; end if;
  if v_approval.agent_step_id is not null and not exists (
    select 1 from public.agent_steps s where s.id=v_approval.agent_step_id and s.organization_id=p_organization_id
      and s.agent_run_id=v_approval.agent_run_id and s.status='WAITING_APPROVAL'
  ) then raise exception 'AGENT_APPROVAL_STEP_RUN_MISMATCH_OR_NOT_WAITING'; end if;
  if v_approval.expires_at is not null and v_approval.expires_at<=v_now then
    update public.agent_approval_requests set status='EXPIRED',decided_at=v_now where id=v_approval.id;
    update public.agent_runs set status='FAILED',error_code='AGENT_APPROVAL_EXPIRED',finished_at=v_now,updated_at=v_now
     where id=v_run.id and organization_id=p_organization_id;
    update public.agent_steps set status=case when id=v_approval.agent_step_id then 'FAILED' else 'CANCELLED' end,
      error_code='AGENT_APPROVAL_EXPIRED',finished_at=v_now,lease_token=null,lease_expires_at=null,updated_at=v_now
     where organization_id=p_organization_id and agent_run_id=v_run.id and status in ('PENDING','WAITING_APPROVAL','CLAIMED');
    return jsonb_build_object('status','EXPIRED','run_status','FAILED');
  end if;
  if p_decision='APPROVED' and v_approval.action_id is not null then
    select * into v_action from public.actions where id=v_approval.action_id and organization_id=p_organization_id for update;
    if not found then raise exception 'AGENT_APPROVAL_ACTION_NOT_FOUND'; end if;
    if v_action.status<>'PROPOSED' then raise exception 'ACTION_NOT_AUTHORIZABLE'; end if;
    if v_action.requested_by_actor_id=v_actor then raise exception 'AGENT_APPROVAL_SEPARATION_OF_DUTIES_REQUIRED'; end if;
    if v_action.consequence_class<>v_approval.consequence_class then raise exception 'AGENT_APPROVAL_CONSEQUENCE_MISMATCH'; end if;
    -- Bind consent to the exact values displayed, with the same current human
    -- authority locks used at the native effect. No alternate approval engine.
    if v_action.action_type='CREATE_CUSTOMER' or
       v_action.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.customers' then
      if v_action.action_type is distinct from 'CREATE_CUSTOMER'
        or v_action.consequence_class is distinct from 'OPERATIONAL'
        or v_action.scope_type is distinct from 'ORGANIZATION'
        or v_action.scope_key is distinct from 'CUSTOMER_MANAGEMENT'
        or v_action.work_item_id is not null
        or v_action.metadata->'capabilityInvocation' is distinct from
         '{"capabilityKey":"enerlectra.customers","operationKey":"create_customer","contractVersion":1}'::jsonb
      then raise exception 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID'; end if;
      perform private.assert_native_customer_actor(p_organization_id,v_actor,array['action.authorize','customer.read']);
      if p_expected_action_target is null or jsonb_typeof(p_expected_action_target)<>'object' then
        raise exception 'AGENT_APPROVAL_TARGET_REVIEW_REQUIRED';
      end if;
      if p_expected_action_target is distinct from v_action.target then
        raise exception 'AGENT_APPROVAL_TARGET_CHANGED';
      end if;
      perform 1 from public.organization_capabilities where organization_id=p_organization_id
        and capability_key='CUSTOMER_MANAGEMENT' and status='ENABLED' for share;
      if not found then raise exception 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED'; end if;
    end if;
    update public.actions set status='AUTHORIZED',authorized_by_actor_id=v_actor,authorized_at=v_now
     where id=v_action.id and organization_id=p_organization_id and status='PROPOSED';
  end if;
  update public.agent_approval_requests set status=p_decision,decision_actor_id=v_actor,
    decision_reason=p_decision_reason,decided_at=v_now
   where id=v_approval.id and organization_id=p_organization_id and status='PENDING';
  if p_decision='APPROVED' then
    update public.agent_runs set status='QUEUED',available_at=v_now,error_code=null,updated_at=v_now
     where id=v_run.id and organization_id=p_organization_id;
    if v_approval.agent_step_id is not null then
      update public.agent_steps set status='PENDING',
        output=coalesce(output,'{}'::jsonb)||jsonb_build_object('approval_decision','APPROVED','decision_actor_id',v_actor),
        error_code=null,available_at=v_now,started_at=null,finished_at=null,
        lease_token=null,lease_expires_at=null,updated_at=v_now
       where id=v_approval.agent_step_id and organization_id=p_organization_id
         and agent_run_id=v_approval.agent_run_id and status='WAITING_APPROVAL';
    end if;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(p_organization_id,v_approval.agent_run_id,'APPROVAL_DECISION',
      'approval:'||v_approval.id::text||':decision',
      jsonb_build_object('approval_id',v_approval.id,'decision','APPROVED'))
    on conflict(organization_id,deduplication_key) do nothing returning id into v_wakeup_id;
    if v_wakeup_id is null then
      select id into v_wakeup_id from public.agent_wakeups
       where organization_id=p_organization_id and deduplication_key='approval:'||v_approval.id::text||':decision';
    end if;
    return jsonb_build_object('status','APPROVED','run_status','QUEUED','wakeup_id',v_wakeup_id);
  end if;
  update public.agent_runs set status='FAILED',error_code='AGENT_APPROVAL_REJECTED',finished_at=v_now,updated_at=v_now
   where id=v_run.id and organization_id=p_organization_id;
  update public.agent_steps set status=case when id=v_approval.agent_step_id then 'FAILED' else 'CANCELLED' end,
    error_code='AGENT_APPROVAL_REJECTED',finished_at=v_now,lease_token=null,lease_expires_at=null,updated_at=v_now
   where organization_id=p_organization_id and agent_run_id=v_run.id and status in ('PENDING','WAITING_APPROVAL','CLAIMED');
  return jsonb_build_object('status','REJECTED','run_status','FAILED');
end;
$function$;
