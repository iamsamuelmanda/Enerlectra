-- 300: Ellie can book a site visit and send it to the technician, through the same reviewed path as a new customer
-- and a draft order (204-208, 223, 294). The person who asks never approves it, the approver confirms the exact job,
-- place, technician and time shown, and one approval books one visit. Booking and sending happen together or not at all.
-- Everything is checked again when it is approved and when it is saved: the job is still open and has no other visit,
-- the time has not passed and the technician is still free. Customers are not messaged. Existing data does not change,
-- and nothing runs unless PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED is on.

begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create or replace function private.assert_site_visit_target(p_organization_id uuid, p_target jsonb)
returns void language plpgsql stable security definer set search_path to '' as $function$
declare
 v_id constant text:='^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
 v_source jsonb; v_start timestamptz; v_end timestamptz; v_place uuid; v_site public.sites%rowtype; v_customer text;
 v_technician uuid;
begin
 if p_target is null or pg_catalog.jsonb_typeof(p_target)<>'object'
  or (select count(*) from pg_catalog.jsonb_object_keys(p_target))<>10
  or exists(select 1 from pg_catalog.jsonb_each(p_target) f
   where f.key not in ('source','sourceId','sourceTitle','customerName','siteId','siteName','technicianId','technicianName','scheduledStart','scheduledEnd')
    or (pg_catalog.jsonb_typeof(f.value)<>'string' and not (f.key='customerName' and pg_catalog.jsonb_typeof(f.value)='null')))
  or p_target->>'source' not in ('CUSTOMER_SUPPORT','WARRANTY','WORK')
  or p_target->>'sourceId' !~* v_id or p_target->>'siteId' !~* v_id or p_target->>'technicianId' !~* v_id then
  raise exception 'NATIVE_VISIT_TARGET_INVALID';
 end if;
 begin
  v_start:=(p_target->>'scheduledStart')::timestamptz; v_end:=(p_target->>'scheduledEnd')::timestamptz;
 exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then raise exception 'NATIVE_VISIT_TARGET_INVALID';
 end;
 if not pg_catalog.isfinite(v_start) or not pg_catalog.isfinite(v_end) or v_end<=v_start or v_end>v_start+interval '24 hours' then
  raise exception 'NATIVE_VISIT_TARGET_INVALID';
 end if;
 if v_start<=pg_catalog.clock_timestamp() then raise exception 'NATIVE_VISIT_TIME_PASSED'; end if;
 if p_target->>'source'='CUSTOMER_SUPPORT' then
  select pg_catalog.to_jsonb(r) into v_source from public.customer_support_cases r where r.organization_id=p_organization_id and r.id=(p_target->>'sourceId')::uuid;
 elsif p_target->>'source'='WARRANTY' then
  select pg_catalog.to_jsonb(r) into v_source from public.warranty_claims r where r.organization_id=p_organization_id and r.id=(p_target->>'sourceId')::uuid;
 else
  select pg_catalog.to_jsonb(r) into v_source from public.work_items r where r.organization_id=p_organization_id and r.id=(p_target->>'sourceId')::uuid;
 end if;
 if v_source is null or v_source->>'title' is distinct from p_target->>'sourceTitle' then raise exception 'NATIVE_VISIT_TARGET_CHANGED'; end if;
 if v_source->>'status' in ('REJECTED','RESOLVED','CLOSED','COMPLETED','CANCELLED') then raise exception 'NATIVE_VISIT_JOB_CLOSED'; end if;
 if exists(select 1 from public.field_service_orders v where v.organization_id=p_organization_id and v.status not in ('COMPLETED','FAILED','CANCELLED')
   and (exists(select 1 from public.service_case_field_visits l where l.organization_id=v.organization_id and l.field_service_order_id=v.id
      and l.source_capability=p_target->>'source' and l.source_record_id=(p_target->>'sourceId')::uuid)
    or (p_target->>'source'='WORK' and exists(select 1 from public.work_item_field_visits l where l.organization_id=v.organization_id
      and l.field_service_order_id=v.id and l.work_item_id=(p_target->>'sourceId')::uuid)))) then
  raise exception 'NATIVE_VISIT_ALREADY_BOOKED';
 end if;
 select * into v_site from public.sites where organization_id=p_organization_id and id=(p_target->>'siteId')::uuid and status='ACTIVE';
 if not found or v_site.name is distinct from p_target->>'siteName' then raise exception 'NATIVE_VISIT_TARGET_CHANGED'; end if;
 v_place:=coalesce((v_source->>'site_id')::uuid,(select a.site_id from public.assets a where a.organization_id=p_organization_id and a.id=(v_source->>'asset_id')::uuid));
 -- A job with no place of its own can only go to a place that belongs to the same customer.
 if (v_place is not null and v_place<>v_site.id)
  or (v_place is null and (v_source->>'customer_id' is null or v_site.customer_id is distinct from (v_source->>'customer_id')::uuid)) then
  raise exception 'NATIVE_VISIT_TARGET_CHANGED';
 end if;
 select c.name into v_customer from public.customers c where c.organization_id=p_organization_id
  and c.id=coalesce((v_source->>'customer_id')::uuid,v_site.customer_id);
 if v_customer is distinct from p_target->>'customerName' then raise exception 'NATIVE_VISIT_TARGET_CHANGED'; end if;
 v_technician:=(p_target->>'technicianId')::uuid;
 if not exists(select 1 from public.actors a where a.id=v_technician
   and coalesce(nullif(pg_catalog.btrim(a.display_name),''),a.email)=p_target->>'technicianName') then
  raise exception 'NATIVE_VISIT_TARGET_CHANGED';
 end if;
 if not exists(select 1 from public.memberships m join public.actors a on a.id=m.actor_id and a.status='ACTIVE' and a.actor_type='HUMAN'
   join public.membership_roles mr on mr.membership_id=m.id join public.role_permissions rp on rp.role_id=mr.role_id
   join public.permissions p on p.id=rp.permission_id and p.key='work.execute'
   where m.organization_id=p_organization_id and m.actor_id=v_technician and m.status='ACTIVE') then
  raise exception 'NATIVE_VISIT_TECHNICIAN_UNAVAILABLE';
 end if;
 if exists(select 1 from public.field_service_orders v where v.organization_id=p_organization_id and v.assigned_to=v_technician
   and v.status not in ('COMPLETED','FAILED','CANCELLED') and v.scheduled_start<v_end
   and coalesce(v.scheduled_end,v.scheduled_start+interval '1 hour')>v_start) then
  raise exception 'NATIVE_VISIT_TECHNICIAN_BUSY';
 end if;
end;
$function$;
revoke all on function private.assert_site_visit_target(uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.enforce_native_visit_action_integrity()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 if tg_op='INSERT' then
  if new.action_type<>'BOOK_SITE_VISIT' then
   -- The visit contract cannot be claimed by an action that skips these checks.
   if new.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.field_service' then raise exception 'NATIVE_VISIT_ACTION_CONTRACT_INVALID'; end if;
   return new;
  end if;
  if new.scope_type<>'ORGANIZATION' or new.scope_key is distinct from 'FIELD_SERVICE'
   or new.work_item_id is not null or new.consequence_class<>'OPERATIONAL'
   or new.metadata->'capabilityInvocation' is distinct from
    '{"capabilityKey":"enerlectra.field_service","operationKey":"book_site_visit","contractVersion":1}'::jsonb then
   raise exception 'NATIVE_VISIT_ACTION_CONTRACT_INVALID';
  end if;
  perform private.assert_native_customer_actor(new.organization_id,new.requested_by_actor_id,array['action.create','customer.read','site.read','work.execute','work.assign']);
  perform 1 from public.organization_capabilities where organization_id=new.organization_id
   and capability_key='FIELD_SERVICE' and status='ENABLED' for share;
  if not found then raise exception 'NATIVE_VISIT_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
  perform private.assert_site_visit_target(new.organization_id,new.target);
 elsif new.action_type='BOOK_SITE_VISIT' and new.status is distinct from old.status
  and new.status in ('EXECUTING','SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
  if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
   raise exception 'NATIVE_VISIT_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
  end if;
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_visit_action_integrity() from public,anon,authenticated,service_role;
drop trigger if exists actions_native_visit_integrity on public.actions;
create trigger actions_native_visit_integrity before insert or update on public.actions
 for each row execute function private.enforce_native_visit_action_integrity();

create or replace function private.enforce_native_visit_attempt_executor()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 if new.executor_type='HUMAN' and exists(select 1 from public.actions a
  where a.organization_id=new.organization_id and a.id=new.action_id and a.action_type='BOOK_SITE_VISIT') then
  raise exception 'NATIVE_VISIT_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_visit_attempt_executor() from public,anon,authenticated,service_role;
drop trigger if exists action_attempts_native_visit_executor on public.action_attempts;
create trigger action_attempts_native_visit_executor before insert or update on public.action_attempts
 for each row execute function private.enforce_native_visit_attempt_executor();

-- Authorisation is only possible through the approval below, which leaves a one-time fence for the exact values.
create or replace function private.enforce_native_visit_reviewed_authorization()
returns trigger language plpgsql security definer set search_path to '' as $function$
begin
 delete from private.native_support_approval_fences f
  where f.action_id=new.id and f.organization_id=new.organization_id
   and f.decision_actor_id=new.authorized_by_actor_id and f.authorized_at=new.authorized_at
   and f.reviewed_target=new.target;
 if not found then raise exception 'NATIVE_VISIT_REVIEW_REQUIRED' using errcode='42501'; end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_visit_reviewed_authorization() from public,anon,authenticated,service_role;
drop trigger if exists actions_native_visit_reviewed_authorization on public.actions;
create trigger actions_native_visit_reviewed_authorization before update of status on public.actions
 for each row when (old.action_type='BOOK_SITE_VISIT' and old.status='PROPOSED' and new.status='AUTHORIZED')
 execute function private.enforce_native_visit_reviewed_authorization();

-- The shared approval decision from 294, unchanged except for the site visit branch.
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

    if v_action.action_type='BOOK_SITE_VISIT' or
       v_action.metadata->'capabilityInvocation'->>'capabilityKey'='enerlectra.field_service' then
      if v_action.action_type is distinct from 'BOOK_SITE_VISIT'
        or v_action.consequence_class is distinct from 'OPERATIONAL'
        or v_action.scope_type is distinct from 'ORGANIZATION'
        or v_action.scope_key is distinct from 'FIELD_SERVICE'
        or v_action.work_item_id is not null
        or v_action.metadata->'capabilityInvocation' is distinct from
         '{"capabilityKey":"enerlectra.field_service","operationKey":"book_site_visit","contractVersion":1}'::jsonb
      then raise exception 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID'; end if;
      perform private.assert_native_customer_actor(p_organization_id,v_actor,array['action.authorize','customer.read','site.read']);
      if p_expected_action_target is null or jsonb_typeof(p_expected_action_target)<>'object' then
        raise exception 'AGENT_APPROVAL_TARGET_REVIEW_REQUIRED';
      end if;
      if p_expected_action_target is distinct from v_action.target then
        raise exception 'AGENT_APPROVAL_TARGET_CHANGED';
      end if;
      perform 1 from public.organization_capabilities where organization_id=p_organization_id
        and capability_key='FIELD_SERVICE' and status='ENABLED' for share;
      if not found then raise exception 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED'; end if;
      -- The approver hears at once when the time has passed or the technician is no longer free.
      perform private.assert_site_visit_target(p_organization_id,v_action.target);
    end if;

    if v_action.action_type in ('ATTACH_SUPPORT_EVIDENCE','CREATE_CUSTOMER','CREATE_PURCHASE_ORDER_DRAFT','BOOK_SITE_VISIT') then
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

CREATE OR REPLACE FUNCTION public.execute_ellie_book_site_visit(p_organization_id uuid, p_action_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_execution_idempotency_key text)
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
 v_visit_id uuid;
 v_visit public.field_service_orders%rowtype;
 v_system_actor_id uuid;
 v_finished boolean;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
  raise exception 'NATIVE_VISIT_SERVICE_ROLE_REQUIRED' using errcode='42501';
 end if;
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null
  or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null
  or p_execution_idempotency_key is distinct from ('agent:'||p_agent_run_id::text||':'||p_agent_step_id::text) then
  raise exception 'NATIVE_VISIT_EXECUTION_CONTEXT_INVALID';
 end if;
 -- Same lock order as the shared claim/finalization RPCs. Terminal replay is
 -- handled by the existing worker's canonical receipt recovery, never this write.
 select * into v_run from public.agent_runs
 where organization_id=p_organization_id and id=p_agent_run_id for update;
 if not found or v_run.status<>'RUNNING' or v_run.lease_token is distinct from p_run_lease_token
  or v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_run.cancellation_requested_at is not null then
  raise exception 'NATIVE_VISIT_RUN_LEASE_INVALID';
 end if;
 select * into v_step from public.agent_steps
 where organization_id=p_organization_id and id=p_agent_step_id and agent_run_id=p_agent_run_id for update;
 if not found or v_step.status<>'RUNNING' or v_step.step_type<>'EXECUTE_ACTION'
  or v_step.lease_token is distinct from p_step_lease_token
  or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or v_step.input->>'actionId' is distinct from p_action_id::text then
  raise exception 'NATIVE_VISIT_STEP_LEASE_INVALID';
 end if;
 select * into v_action from public.actions
 where organization_id=p_organization_id and id=p_action_id for update;
 if not found or v_action.status<>'EXECUTING' or v_action.action_type<>'BOOK_SITE_VISIT'
  or v_action.consequence_class<>'OPERATIONAL' or v_action.scope_type<>'ORGANIZATION'
  or v_action.scope_key is distinct from 'FIELD_SERVICE' or v_action.work_item_id is not null
  or v_action.requested_by_actor_id is distinct from v_run.requested_by_actor_id
  or v_action.authorized_by_actor_id is null or v_action.authorized_at is null
  or v_action.authorized_by_actor_id=v_action.requested_by_actor_id
  or v_action.metadata->'capabilityInvocation' is distinct from
   '{"capabilityKey":"enerlectra.field_service","operationKey":"book_site_visit","contractVersion":1}'::jsonb then
  raise exception 'NATIVE_VISIT_ACTION_CONTRACT_INVALID';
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
  raise exception 'NATIVE_VISIT_ATTEMPT_FENCE_INVALID';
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
  raise exception 'NATIVE_VISIT_CURRENT_INDEPENDENT_APPROVAL_REQUIRED' using errcode='42501';
 end if;
 perform private.assert_native_customer_actor(p_organization_id,v_run.requested_by_actor_id,
  array['action.create','customer.read','site.read','work.execute','work.assign']);
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize','customer.read','site.read']);
 perform 1 from public.organization_capabilities
 where organization_id=p_organization_id and capability_key='FIELD_SERVICE' and status='ENABLED' for share;
 if not found then raise exception 'NATIVE_VISIT_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
 -- Lock existing policies before reading; the check is repeated after any wait.
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' and status='ACTIVE' and effective_to is null
  and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb) then
  raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501';
 end if;
 -- Two approvals for the same technician are saved one after the other, so neither can miss the other.
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_organization_id::text||':visit:'||(v_action.target->>'technicianId'),0));
 v_target:=v_action.target;
 perform private.assert_site_visit_target(p_organization_id,v_target);
 v_system_actor_id:=private.require_ellie_operational_principal(p_organization_id);
 -- Locks above can wait: expire leases/approval using wall time at the effect.
 if v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_VISIT_AUTHORITY_EXPIRED_BEFORE_EFFECT';
 end if;
 perform pg_catalog.set_config('app.actor_id',v_run.requested_by_actor_id::text,true);
 -- The same functions people use to book a visit. A derived id means one approval is one visit.
 -- The same visit every time this action runs, in the standard id format that the visit and report screens accept.
 v_visit_id:=overlay(overlay(pg_catalog.md5(p_action_id::text||':site-visit') placing '8' from 13 for 1) placing 'a' from 17 for 1)::uuid;
 if exists(select 1 from public.field_service_orders where id=v_visit_id) then raise exception 'NATIVE_VISIT_ALREADY_SAVED'; end if;
 if v_target->>'source'='WORK' then
  v_visit:=public.arrange_work_field_visit(p_organization_id,v_run.requested_by_actor_id,(v_target->>'sourceId')::uuid,v_visit_id,pg_catalog.jsonb_build_object(
   'purpose',v_target->>'sourceTitle','assignedTo',v_target->>'technicianId','scheduledStart',v_target->>'scheduledStart','scheduledEnd',v_target->>'scheduledEnd'));
 else
  v_visit:=public.arrange_service_case_field_visit(p_organization_id,v_run.requested_by_actor_id,v_target->>'source',(v_target->>'sourceId')::uuid,v_visit_id,pg_catalog.jsonb_build_object(
   'purpose',v_target->>'sourceTitle','siteId',v_target->>'siteId','assignedTo',v_target->>'technicianId','scheduledStart',v_target->>'scheduledStart','scheduledEnd',v_target->>'scheduledEnd'));
 end if;
 update public.field_service_orders set status='DISPATCHED',outcome='Sent to the technician after approval.',last_actor_id=v_run.requested_by_actor_id,updated_at=pg_catalog.now()
  where organization_id=p_organization_id and id=v_visit_id and status='OPEN' returning * into v_visit;
 -- What was saved must be exactly what was approved, or nothing is saved at all.
 if not found or v_visit.status is distinct from 'DISPATCHED' or v_visit.site_id is distinct from (v_target->>'siteId')::uuid
  or v_visit.assigned_to is distinct from (v_target->>'technicianId')::uuid
  or v_visit.scheduled_start is distinct from (v_target->>'scheduledStart')::timestamptz or v_visit.scheduled_end is distinct from (v_target->>'scheduledEnd')::timestamptz then
  raise exception 'NATIVE_VISIT_RESULT_MISMATCH';
 end if;
 v_finished:=public.finish_agent_action_attempt(p_organization_id,p_agent_run_id,p_agent_step_id,
  p_action_id,v_attempt.id,p_run_lease_token,p_step_lease_token,'SUCCEEDED',
  'SITE_VISIT_SENT','Site visit booked and sent through the approved native operation.',
  'enerlectra',v_visit_id::text,null,null,
  pg_catalog.jsonb_build_object('visitId',v_visit_id,'actionId',p_action_id,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,
   'verificationRequired',true,'systemActorId',v_system_actor_id));
 if v_finished is distinct from true then raise exception 'NATIVE_VISIT_RECEIPT_NOT_RECORDED'; end if;
 perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 return pg_catalog.jsonb_build_object('status','CREATED','visit_id',v_visit_id,'action_id',p_action_id,
  'attempt_id',v_attempt.id,'verification_required',true);
end;
$function$;
revoke all on function public.execute_ellie_book_site_visit(uuid,uuid,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.execute_ellie_book_site_visit(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;

commit;
