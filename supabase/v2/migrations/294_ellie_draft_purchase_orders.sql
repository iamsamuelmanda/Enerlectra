-- 294: Ellie can prepare a draft purchase order through the same reviewed path as a new customer (204-208, 223).
-- The person who asks never approves it, the approver confirms the exact values shown, and one approval saves one
-- draft. The draft is not sent to anyone and commits no money: a person still marks it as ordered in Stock.
-- Nothing changes for existing data, and nothing runs until PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED is on.

begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

-- The names shown for approval must be the names on the records they stand for.
create or replace function private.assert_purchase_draft_target(p_organization_id uuid, p_target jsonb)
returns void language plpgsql stable security definer set search_path to '' as $function$
begin
 if p_target is null or pg_catalog.jsonb_typeof(p_target)<>'object'
  or (select count(*) from pg_catalog.jsonb_object_keys(p_target))<>7
  or exists(select 1 from pg_catalog.jsonb_object_keys(p_target) k
   where k not in ('supplierId','supplierName','productId','productName','quantity','unitCost','currency'))
  or pg_catalog.jsonb_typeof(p_target->'quantity')<>'number' or pg_catalog.jsonb_typeof(p_target->'unitCost')<>'number'
  or coalesce(p_target->>'currency','') !~ '^[A-Z]{3}$'
  or coalesce(p_target->>'supplierId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
  or coalesce(p_target->>'productId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
  raise exception 'NATIVE_PURCHASE_TARGET_INVALID';
 end if;
 if not exists(select 1 from public.parties where organization_id=p_organization_id
   and id=(p_target->>'supplierId')::uuid and display_name=p_target->>'supplierName')
  or not exists(select 1 from public.stock_products where organization_id=p_organization_id
   and id=(p_target->>'productId')::uuid and status='ACTIVE' and name=p_target->>'productName') then
  raise exception 'NATIVE_PURCHASE_TARGET_CHANGED';
 end if;
end;
$function$;
revoke all on function private.assert_purchase_draft_target(uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.enforce_native_purchase_action_integrity()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 if tg_op='INSERT' then
  if new.action_type<>'CREATE_PURCHASE_ORDER_DRAFT' then
   -- The purchasing contract cannot be claimed by an action that skips these checks.
   if new.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.purchasing' then raise exception 'NATIVE_PURCHASE_ACTION_CONTRACT_INVALID'; end if;
   return new;
  end if;
  if new.scope_type<>'ORGANIZATION' or new.scope_key is distinct from 'STOCK'
   or new.work_item_id is not null or new.consequence_class<>'OPERATIONAL'
   or new.metadata->'capabilityInvocation' is distinct from
    '{"capabilityKey":"enerlectra.purchasing","operationKey":"draft_purchase_order","contractVersion":1}'::jsonb then
   raise exception 'NATIVE_PURCHASE_ACTION_CONTRACT_INVALID';
  end if;
  perform private.assert_native_customer_actor(new.organization_id,new.requested_by_actor_id,array['action.create','purchasing.read','purchasing.write','stock.read']);
  perform 1 from public.organization_capabilities where organization_id=new.organization_id
   and capability_key='STOCK' and status='ENABLED' for share;
  if not found then raise exception 'NATIVE_PURCHASE_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
  perform private.assert_purchase_draft_target(new.organization_id,new.target);
 elsif new.action_type='CREATE_PURCHASE_ORDER_DRAFT' and new.status is distinct from old.status
  and new.status in ('EXECUTING','SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
  if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
   raise exception 'NATIVE_PURCHASE_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
  end if;
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_purchase_action_integrity() from public,anon,authenticated,service_role;
drop trigger if exists actions_native_purchase_integrity on public.actions;
create trigger actions_native_purchase_integrity before insert or update on public.actions
 for each row execute function private.enforce_native_purchase_action_integrity();

create or replace function private.enforce_native_purchase_attempt_executor()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 if new.executor_type='HUMAN' and exists(select 1 from public.actions a
  where a.organization_id=new.organization_id and a.id=new.action_id and a.action_type='CREATE_PURCHASE_ORDER_DRAFT') then
  raise exception 'NATIVE_PURCHASE_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_purchase_attempt_executor() from public,anon,authenticated,service_role;
drop trigger if exists action_attempts_native_purchase_executor on public.action_attempts;
create trigger action_attempts_native_purchase_executor before insert or update on public.action_attempts
 for each row execute function private.enforce_native_purchase_attempt_executor();

-- Authorisation is only possible through the approval below, which leaves a one-time fence for the exact values.
create or replace function private.enforce_native_purchase_reviewed_authorization()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 delete from private.native_support_approval_fences f
  where f.action_id=new.id and f.organization_id=new.organization_id
   and f.decision_actor_id=new.authorized_by_actor_id and f.authorized_at=new.authorized_at
   and f.reviewed_target=new.target;
 if not found then raise exception 'NATIVE_PURCHASE_REVIEW_REQUIRED' using errcode='42501'; end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_purchase_reviewed_authorization() from public,anon,authenticated,service_role;
drop trigger if exists actions_native_purchase_reviewed_authorization on public.actions;
create trigger actions_native_purchase_reviewed_authorization before update of status on public.actions
 for each row when (old.action_type='CREATE_PURCHASE_ORDER_DRAFT' and old.status='PROPOSED' and new.status='AUTHORIZED')
 execute function private.enforce_native_purchase_reviewed_authorization();

-- The shared approval decision, unchanged except for the draft purchase order branch.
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

    if v_action.action_type='ATTACH_SUPPORT_EVIDENCE' or
       v_action.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.support' then
      if v_action.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE'
        or v_action.consequence_class is distinct from 'OPERATIONAL'
        or v_action.scope_type is distinct from 'ORGANIZATION'
        or v_action.work_item_id is not null or v_approval.agent_step_id is null
        or v_action.metadata->'capabilityInvocation' is distinct from
         '{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb
      then raise exception 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID'; end if;
      perform private.assert_native_customer_actor(p_organization_id,v_actor,
        array['action.authorize','customer.read','communication.read']);
      if p_expected_action_target is null or jsonb_typeof(p_expected_action_target) is distinct from 'object'
        then raise exception 'AGENT_APPROVAL_TARGET_REVIEW_REQUIRED'; end if;
      if p_expected_action_target is distinct from v_action.target
        then raise exception 'AGENT_APPROVAL_TARGET_CHANGED'; end if;
      perform 1 from public.organization_capabilities where organization_id=p_organization_id
        and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
      if not found then raise exception 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED'; end if;
    end if;

    if v_action.action_type='CREATE_PURCHASE_ORDER_DRAFT' or
       v_action.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.purchasing' then
      if v_action.action_type is distinct from 'CREATE_PURCHASE_ORDER_DRAFT'
        or v_action.consequence_class is distinct from 'OPERATIONAL'
        or v_action.scope_type is distinct from 'ORGANIZATION'
        or v_action.scope_key is distinct from 'STOCK'
        or v_action.work_item_id is not null
        or v_action.metadata->'capabilityInvocation' is distinct from
         '{"capabilityKey":"enerlectra.purchasing","operationKey":"draft_purchase_order","contractVersion":1}'::jsonb
      then raise exception 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID'; end if;
      perform private.assert_native_customer_actor(p_organization_id,v_actor,array['action.authorize','purchasing.read']);
      if p_expected_action_target is null or jsonb_typeof(p_expected_action_target)<>'object' then
        raise exception 'AGENT_APPROVAL_TARGET_REVIEW_REQUIRED';
      end if;
      if p_expected_action_target is distinct from v_action.target then
        raise exception 'AGENT_APPROVAL_TARGET_CHANGED';
      end if;
      perform 1 from public.organization_capabilities where organization_id=p_organization_id
        and capability_key='STOCK' and status='ENABLED' for share;
      if not found then raise exception 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED'; end if;
    end if;

    if v_action.action_type in ('ATTACH_SUPPORT_EVIDENCE','CREATE_CUSTOMER','CREATE_PURCHASE_ORDER_DRAFT') then
      insert into private.native_support_approval_fences
       (action_id,organization_id,decision_actor_id,authorized_at,reviewed_target)
      values(v_action.id,p_organization_id,v_actor,v_now,p_expected_action_target);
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
        output=coalesce(output,'{}'::jsonb)
          ||jsonb_build_object('approval_decision','APPROVED','decision_actor_id',v_actor)
          ||case when v_action.action_type='ATTACH_SUPPORT_EVIDENCE'
            then jsonb_build_object('reviewedNativeTarget',v_action.target) else '{}'::jsonb end,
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
revoke all on function public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb) from public,anon,service_role;
grant execute on function public.decide_agent_approval_with_target(uuid,uuid,text,text,jsonb) to authenticated;

CREATE OR REPLACE FUNCTION public.execute_ellie_draft_purchase_order(p_organization_id uuid, p_action_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_execution_idempotency_key text)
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
 v_approval public.agent_approval_requests%rowtype;
 v_target jsonb;
 v_order_id uuid;
 v_order public.purchase_orders%rowtype;
 v_system_actor_id uuid;
 v_finished boolean;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
  raise exception 'NATIVE_PURCHASE_SERVICE_ROLE_REQUIRED' using errcode='42501';
 end if;
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null
  or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null
  or p_execution_idempotency_key is distinct from ('agent:'||p_agent_run_id::text||':'||p_agent_step_id::text) then
  raise exception 'NATIVE_PURCHASE_EXECUTION_CONTEXT_INVALID';
 end if;
 -- Same lock order as the shared claim/finalization RPCs. Terminal replay is
 -- handled by the existing worker's canonical receipt recovery, never this write.
 select * into v_run from public.agent_runs
 where organization_id=p_organization_id and id=p_agent_run_id for update;
 if not found or v_run.status<>'RUNNING' or v_run.lease_token is distinct from p_run_lease_token
  or v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_run.cancellation_requested_at is not null then
  raise exception 'NATIVE_PURCHASE_RUN_LEASE_INVALID';
 end if;
 select * into v_step from public.agent_steps
 where organization_id=p_organization_id and id=p_agent_step_id and agent_run_id=p_agent_run_id for update;
 if not found or v_step.status<>'RUNNING' or v_step.step_type<>'EXECUTE_ACTION'
  or v_step.lease_token is distinct from p_step_lease_token
  or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or v_step.input->>'actionId' is distinct from p_action_id::text then
  raise exception 'NATIVE_PURCHASE_STEP_LEASE_INVALID';
 end if;
 select * into v_action from public.actions
 where organization_id=p_organization_id and id=p_action_id for update;
 if not found or v_action.status<>'EXECUTING' or v_action.action_type<>'CREATE_PURCHASE_ORDER_DRAFT'
  or v_action.consequence_class<>'OPERATIONAL' or v_action.scope_type<>'ORGANIZATION'
  or v_action.scope_key is distinct from 'STOCK' or v_action.work_item_id is not null
  or v_action.requested_by_actor_id is distinct from v_run.requested_by_actor_id
  or v_action.authorized_by_actor_id is null or v_action.authorized_at is null
  or v_action.authorized_by_actor_id=v_action.requested_by_actor_id
  or v_action.metadata->'capabilityInvocation' is distinct from
   '{"capabilityKey":"enerlectra.purchasing","operationKey":"draft_purchase_order","contractVersion":1}'::jsonb then
  raise exception 'NATIVE_PURCHASE_ACTION_CONTRACT_INVALID';
 end if;
 select * into v_attempt from public.action_attempts
 where organization_id=p_organization_id and action_id=p_action_id
  and execution_idempotency_key=p_execution_idempotency_key for update;
 if not found or v_attempt.status<>'EXECUTING' or v_attempt.executor_type<>'SYSTEM'
  or v_attempt.metadata->>'system_principal' is distinct from 'enerlectra.ellie'
  or v_attempt.metadata->>'agent_run_id' is distinct from p_agent_run_id::text
  or v_attempt.metadata->>'agent_step_id' is distinct from p_agent_step_id::text
  or v_attempt.metadata->>'run_lease_token' is distinct from p_run_lease_token::text
  or v_attempt.metadata->>'step_lease_token' is distinct from p_step_lease_token::text then
  raise exception 'NATIVE_PURCHASE_ATTEMPT_FENCE_INVALID';
 end if;
 select approval.* into v_approval from public.agent_approval_requests approval
 join public.agent_steps approval_step on approval_step.id=approval.agent_step_id
  and approval_step.organization_id=p_organization_id and approval_step.agent_run_id=p_agent_run_id
 where approval.organization_id=p_organization_id and approval.agent_run_id=p_agent_run_id
  and approval.action_id=p_action_id and approval.status='APPROVED'
  and approval.consequence_class='OPERATIONAL'
  and approval.requested_by_actor_id=v_run.requested_by_actor_id
  and approval.decision_actor_id=v_action.authorized_by_actor_id
  and approval.decided_at=v_action.authorized_at
  and approval_step.step_type='REQUEST_APPROVAL' and approval_step.status='SUCCEEDED'
  and approval_step.sequence_number<v_step.sequence_number
 order by approval.created_at desc limit 1 for share of approval,approval_step;
 if not found or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_PURCHASE_CURRENT_INDEPENDENT_APPROVAL_REQUIRED' using errcode='42501';
 end if;
 perform private.assert_native_customer_actor(p_organization_id,v_run.requested_by_actor_id,
  array['action.create','purchasing.read','purchasing.write','stock.read']);
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize','purchasing.read']);
 perform 1 from public.organization_capabilities
 where organization_id=p_organization_id and capability_key='STOCK' and status='ENABLED' for share;
 if not found then raise exception 'NATIVE_PURCHASE_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
 -- Lock existing policies before reading; the check is repeated after any wait.
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' and status='ACTIVE' and effective_to is null
  and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb) then
  raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501';
 end if;
 v_target:=v_action.target;
 perform private.assert_purchase_draft_target(p_organization_id,v_target);
 v_system_actor_id:=private.require_ellie_operational_principal(p_organization_id);
 -- Locks above can wait: expire leases/approval using wall time at the effect.
 if v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_PURCHASE_AUTHORITY_EXPIRED_BEFORE_EFFECT';
 end if;
 perform pg_catalog.set_config('app.actor_id',v_run.requested_by_actor_id::text,true);
 -- The same function people use to save an order. A derived id means one approval is one order.
 v_order_id:=private.derived_uuid(p_action_id,'purchase-order');
 if exists(select 1 from public.purchase_orders where organization_id=p_organization_id and id=v_order_id) then
  raise exception 'NATIVE_PURCHASE_ORDER_ALREADY_EXISTS';
 end if;
 v_order:=public.save_purchase_order(p_organization_id,v_run.requested_by_actor_id,v_order_id,pg_catalog.jsonb_build_object(
  'supplierId',v_target->>'supplierId','currency',v_target->>'currency','notes','Prepared by Ellie and approved before saving.',
  'lines',pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('productId',v_target->>'productId','quantity',v_target->'quantity','unitCost',v_target->'unitCost'))));
 -- What was saved must be exactly what was approved, or nothing is saved at all.
 if v_order.status is distinct from 'DRAFT' or v_order.supplier_party_id is distinct from (v_target->>'supplierId')::uuid
  or v_order.currency is distinct from v_target->>'currency'
  or (select count(*) from public.purchase_order_lines where organization_id=p_organization_id and purchase_order_id=v_order_id)<>1
  or not exists(select 1 from public.purchase_order_lines where organization_id=p_organization_id and purchase_order_id=v_order_id
   and product_id=(v_target->>'productId')::uuid and quantity_ordered=(v_target->>'quantity')::numeric and unit_cost=(v_target->>'unitCost')::numeric) then
  raise exception 'NATIVE_PURCHASE_ORDER_RESULT_MISMATCH';
 end if;
 v_finished:=public.finish_agent_action_attempt(p_organization_id,p_agent_run_id,p_agent_step_id,
  p_action_id,v_attempt.id,p_run_lease_token,p_step_lease_token,'SUCCEEDED',
  'PURCHASE_ORDER_DRAFTED','Draft purchase order saved through the approved native operation.',
  'enerlectra',v_order_id::text,null,null,
  pg_catalog.jsonb_build_object('purchaseOrderId',v_order_id,'actionId',p_action_id,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,
   'verificationRequired',true,'systemActorId',v_system_actor_id));
 if v_finished is distinct from true then raise exception 'NATIVE_PURCHASE_RECEIPT_NOT_RECORDED'; end if;
 perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 return pg_catalog.jsonb_build_object('status','CREATED','purchase_order_id',v_order_id,'po_number',v_order.po_number,'action_id',p_action_id,
  'attempt_id',v_attempt.id,'verification_required',true);
end;
$function$;
revoke all on function public.execute_ellie_draft_purchase_order(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.execute_ellie_draft_purchase_order(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;

commit;
