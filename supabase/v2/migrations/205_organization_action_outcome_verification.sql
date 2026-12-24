-- 205: preserve one verification system while admitting organisation Actions
-- and independent routine Work. Existing situation resolution is unchanged.
create or replace function public.record_operational_verification(
 p_organization_id uuid,p_actor_id uuid,p_situation_id uuid default null,
 p_work_item_id uuid default null,p_action_id uuid default null,
 p_verification_type text default 'OPERATOR_CONFIRMATION',p_status text default 'VERIFIED',
 p_result jsonb default '{}'::jsonb,p_observation_id uuid default null,p_event_id uuid default null
) returns table(verification_id uuid,situation_id uuid,work_item_id uuid,action_id uuid,
 verification_status text,situation_status text)
language plpgsql security definer set search_path='' as $function$
declare
 v_now timestamptz:=pg_catalog.clock_timestamp();
 v_situation_id uuid:=p_situation_id; v_work_item_id uuid:=p_work_item_id;
 v_action public.actions%rowtype; v_work public.work_items%rowtype;
 v_observation public.observations%rowtype;
 v_verification_id uuid; v_situation_status text; v_evidence_after timestamptz;
 v_agent_action boolean:=false;
begin
 if p_organization_id is null or p_actor_id is null then raise exception 'ORGANIZATION_AND_ACTOR_REQUIRED'; end if;
 if p_situation_id is null and p_work_item_id is null and p_action_id is null then raise exception 'VERIFICATION_TARGET_REQUIRED'; end if;
 if p_verification_type is null or p_verification_type not in ('OPERATOR_CONFIRMATION','TECHNICIAN_CONFIRMATION','CUSTOMER_CONFIRMATION','TELEMETRY','METER_READING','PAYMENT_CONFIRMATION','SYSTEM_STATE') then raise exception 'INVALID_VERIFICATION_TYPE'; end if;
 if p_status is null or p_status not in ('VERIFIED','PARTIAL','FAILED','REOPENED') then raise exception 'INVALID_VERIFICATION_STATUS'; end if;
 if p_result is not null and pg_catalog.jsonb_typeof(p_result)<>'object' then raise exception 'VERIFICATION_RESULT_INVALID'; end if;
 perform 1 from public.memberships m join public.actors a on a.id=m.actor_id
 join public.organizations o on o.id=m.organization_id
 where o.id=p_organization_id and o.status='ACTIVE' and m.actor_id=p_actor_id
  and m.status='ACTIVE' and a.status='ACTIVE' for share of m,a,o;
 if not found then raise exception 'ACTOR_NOT_ACTIVE_MEMBER' using errcode='42501'; end if;
 perform 1 from public.memberships m join public.membership_roles mr on mr.membership_id=m.id
 join public.role_permissions rp on rp.role_id=mr.role_id join public.permissions p on p.id=rp.permission_id
 where m.organization_id=p_organization_id and m.actor_id=p_actor_id
  and m.status='ACTIVE' and p.key='verification.write' for share of m,mr,rp,p;
 if not found then raise exception 'VERIFICATION_WRITE_PERMISSION_REQUIRED' using errcode='42501'; end if;

 if v_situation_id is not null and not exists(select 1 from public.situations s
  where s.id=v_situation_id and s.organization_id=p_organization_id) then raise exception 'SITUATION_NOT_FOUND'; end if;

 if p_action_id is not null then
  select * into v_action from public.actions where id=p_action_id and organization_id=p_organization_id for share;
  if not found then raise exception 'ACTION_NOT_FOUND'; end if;
  if v_action.scope_type='ORGANIZATION' then
   if v_work_item_id is not null then raise exception 'ACTION_WORK_TARGET_MISMATCH'; end if;
   if v_situation_id is not null then raise exception 'ACTION_SITUATION_TARGET_MISMATCH'; end if;
  else
   if v_work_item_id is not null and v_work_item_id is distinct from v_action.work_item_id then raise exception 'ACTION_WORK_TARGET_MISMATCH'; end if;
   v_work_item_id:=v_action.work_item_id;
  end if;
 end if;
 if v_work_item_id is not null then
  select * into v_work from public.work_items where id=v_work_item_id and organization_id=p_organization_id for share;
  if not found then raise exception 'WORK_ITEM_NOT_FOUND'; end if;
  if v_situation_id is not null and v_situation_id is distinct from v_work.situation_id then
   if p_action_id is not null then raise exception 'ACTION_SITUATION_TARGET_MISMATCH'; end if;
   raise exception 'WORK_SITUATION_TARGET_MISMATCH';
  end if;
  v_situation_id:=v_work.situation_id;
 end if;
 if v_situation_id is not null then
  select s.opened_at into v_evidence_after from public.situations s
   where s.id=v_situation_id and s.organization_id=p_organization_id for share;
  if not found then raise exception 'SITUATION_NOT_FOUND'; end if;
 elsif p_action_id is not null then
  v_evidence_after:=v_action.completed_at;
  if p_status='VERIFIED' and (v_action.status<>'SUCCEEDED' or v_evidence_after is null) then raise exception 'VERIFICATION_ACTION_NOT_SUCCESSFUL'; end if;
 elsif v_work_item_id is not null then
  v_evidence_after:=v_work.completed_at;
  if p_status='VERIFIED' and (v_work.status<>'COMPLETED' or v_evidence_after is null) then raise exception 'VERIFICATION_WORK_NOT_COMPLETED'; end if;
 end if;
 if p_observation_id is not null then
  select * into v_observation from public.observations
   where id=p_observation_id and organization_id=p_organization_id;
  if not found then raise exception 'VERIFICATION_EVIDENCE_NOT_FOUND'; end if;
 end if;
 if p_status='VERIFIED' then
  if p_observation_id is null or v_evidence_after is null
   or v_observation.observation_type not in ('OUTCOME_CONFIRMATION','POST_ACTION_CHECK','METER_READING','PAYMENT_CONFIRMATION','TELEMETRY','SYSTEM_STATE')
   or v_observation.observed_at<v_evidence_after then raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED'; end if;
  if v_situation_id is null then
   if v_observation.actor_id is distinct from p_actor_id or v_observation.observed_at>pg_catalog.clock_timestamp() then
    raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
   end if;
   if p_action_id is not null and v_observation.value->>'actionId' is distinct from p_action_id::text then
    raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
   end if;
   if p_action_id is null and v_observation.value->>'workItemId' is distinct from v_work_item_id::text then
    raise exception 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
   end if;
   v_agent_action:=p_action_id is not null and (
    v_action.metadata->'capabilityInvocation' is not null or exists(select 1 from public.action_attempts a
     where a.organization_id=p_organization_id and a.action_id=p_action_id and a.executor_type='SYSTEM'));
   if v_agent_action then
    if p_actor_id in (v_action.requested_by_actor_id,v_action.authorized_by_actor_id) then raise exception 'VERIFICATION_VERIFIER_NOT_INDEPENDENT' using errcode='42501'; end if;
    if not exists(select 1 from public.agent_execution_receipts r join public.action_attempts a
     on a.id=r.action_attempt_id and a.organization_id=r.organization_id and a.action_id=r.action_id
     where r.organization_id=p_organization_id and r.action_id=p_action_id
      and r.receipt_type='SYSTEM_ACTION_SUCCEEDED' and r.evidence->>'status'='SUCCEEDED'
      and a.status='SUCCEEDED' and a.executor_type='SYSTEM'
      and a.metadata->>'agent_run_id'=r.agent_run_id::text and a.metadata->>'agent_step_id'=r.agent_step_id::text) then
     raise exception 'VERIFICATION_EXECUTION_RECEIPT_REQUIRED';
    end if;
   end if;
  end if;
 end if;
 if p_event_id is not null and not exists(select 1 from public.events e
  where e.id=p_event_id and e.organization_id=p_organization_id) then raise exception 'VERIFICATION_EVENT_NOT_FOUND'; end if;
 insert into public.verifications(organization_id,situation_id,work_item_id,action_id,verification_type,status,
  verified_by_actor_id,verified_at,result,observation_id,event_id)
 values(p_organization_id,v_situation_id,v_work_item_id,p_action_id,p_verification_type,p_status,
  p_actor_id,v_now,coalesce(p_result,'{}'::jsonb),p_observation_id,p_event_id) returning id into v_verification_id;
 if v_situation_id is not null then
  if p_status='VERIFIED' then
   update public.situations set status='RESOLVED',resolved_at=v_now,
    resolution_summary=coalesce(p_result->>'summary','Operational outcome verified.')
   where id=v_situation_id and organization_id=p_organization_id;
  elsif p_status='REOPENED' then
   update public.situations set status='OPEN',resolved_at=null,resolution_summary=null
   where id=v_situation_id and organization_id=p_organization_id;
  else
   update public.situations set status='INVESTIGATING',resolved_at=null where id=v_situation_id and organization_id=p_organization_id;
  end if;
  select s.status into v_situation_status from public.situations s where s.id=v_situation_id;
 end if;
 return query select v_verification_id,v_situation_id,v_work_item_id,p_action_id,p_status,v_situation_status;
end;
$function$;
revoke all on function public.record_operational_verification(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.record_operational_verification(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,uuid,uuid) to service_role;

-- A native domain effect cannot be replaced by a human marking its ledger row
-- successful. Direct human customer operations retain their existing resource API.
create or replace function private.enforce_native_customer_action_integrity()
returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if new.action_type<>'CREATE_CUSTOMER' then return new; end if;
 if tg_op='INSERT' then
  if new.scope_type<>'ORGANIZATION' or new.scope_key is distinct from 'CUSTOMER_MANAGEMENT'
   or new.work_item_id is not null or new.consequence_class<>'OPERATIONAL'
   or new.metadata->'capabilityInvocation' is distinct from
    '{"capabilityKey":"enerlectra.customers","operationKey":"create_customer","contractVersion":1}'::jsonb then
   raise exception 'NATIVE_CUSTOMER_ACTION_CONTRACT_INVALID';
  end if;
  perform private.assert_native_customer_actor(new.organization_id,new.requested_by_actor_id,array['action.create','customer.read','customer.write']);
  perform 1 from public.organization_capabilities where organization_id=new.organization_id
   and capability_key='CUSTOMER_MANAGEMENT' and status='ENABLED' for share;
  if not found then raise exception 'NATIVE_CUSTOMER_CAPABILITY_NOT_ENABLED' using errcode='42501'; end if;
 elsif new.status is distinct from old.status and new.status in ('EXECUTING','SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then
  if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
   raise exception 'NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
  end if;
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_customer_action_integrity() from public,anon,authenticated,service_role;
create trigger actions_native_customer_integrity before insert or update on public.actions
 for each row execute function private.enforce_native_customer_action_integrity();

create or replace function private.enforce_native_customer_attempt_executor()
returns trigger language plpgsql security definer set search_path='' as $function$
begin
 if new.executor_type='HUMAN' and exists(select 1 from public.actions a
  where a.organization_id=new.organization_id and a.id=new.action_id and a.action_type='CREATE_CUSTOMER') then
  raise exception 'NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED' using errcode='42501';
 end if;
 return new;
end;
$function$;
revoke all on function private.enforce_native_customer_attempt_executor() from public,anon,authenticated,service_role;
create trigger action_attempts_native_customer_executor before insert or update on public.action_attempts
 for each row execute function private.enforce_native_customer_attempt_executor();
