-- Isolated candidate; no numbered migration or shared DB application.
create function public.admit_ellie_native_support_evidence(
 p_org uuid,p_run uuid,p_plan_step uuid,p_run_lease uuid,p_step_lease uuid,
 p_event uuid,p_target jsonb
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 r public.agent_runs%rowtype;
 p public.agent_steps%rowtype;
 x public.agent_steps%rowtype;
 a public.actions%rowtype;
 v_system uuid; v_case uuid; v_customer uuid; v_source uuid; v_event_id uuid;
 v_kind text; v_expected jsonb; v_case_customer uuid;
 v_canonical_customer uuid; v_source_permission text; v_key text; v_action_id uuid; v_metadata jsonb;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if auth.jwt()->>'role' is distinct from 'service_role' then
  raise exception 'NATIVE_ADMISSION_WORKER_REQUIRED' using errcode='42501';
 end if;
 select * into r from public.agent_runs where organization_id=p_org and id=p_run for update;
 if not found or r.status<>'RUNNING' or p_run_lease is null or r.lease_token is distinct from p_run_lease
  or r.lease_expires_at is null or r.lease_expires_at<=pg_catalog.clock_timestamp()
  or r.cancellation_requested_at is not null or r.requested_by_actor_id is null then
  raise exception 'NATIVE_ADMISSION_RUN_INVALID';
 end if;
 select * into p from public.agent_steps where organization_id=p_org and agent_run_id=p_run and id=p_plan_step for update;
 if not found or p.step_type<>'PLAN_NATIVE_OPERATION' or p.status<>'RUNNING' or p_step_lease is null
  or p.lease_token is distinct from p_step_lease or p.lease_expires_at is null or p.lease_expires_at<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_ADMISSION_STEP_INVALID';
 end if;
 if pg_catalog.jsonb_typeof(p_target) is distinct from 'object' then raise exception 'NATIVE_ADMISSION_TARGET_INVALID'; end if;
 v_case:=(p_target->>'caseId')::uuid;
 v_customer:=(p_target->>'expectedCustomerId')::uuid;
 v_source:=(p_target->'evidence'->>'id')::uuid;
 v_kind:=p_target->'evidence'->>'kind';
 v_expected:=pg_catalog.jsonb_build_object('schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT',
  'operationKey','attach_evidence','caseId',v_case,'expectedCustomerId',v_customer,
  'evidence',pg_catalog.jsonb_build_object('kind',v_kind,'id',v_source));
 if v_case is null or v_customer is null or v_source is null or v_kind is distinct from 'communication.message'
  or p_target is distinct from v_expected or p.input->'nativeOperation' is distinct from
   pg_catalog.jsonb_build_object('schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence','targetId',v_case)
  or r.input->>'source' is distinct from 'connected_provider_activity'
  or r.input->>'nativeOperationKey' is distinct from 'CUSTOMER_SUPPORT/attach_evidence'
  or r.input->>'eventId' is distinct from p_event::text then
  raise exception 'NATIVE_ADMISSION_TARGET_INVALID';
 end if;
 select e.id into v_event_id
 from public.events e
 join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
 join public.connected_activity_occurrences c on c.organization_id=e.organization_id
   and c.id::text=e.provenance->>'source_record_id'
 join public.communication_messages m on m.organization_id=c.organization_id and m.id=c.source_record_id
   and m.connection_id=c.connection_id
 where e.organization_id=p_org and e.id=p_event
   and o.id::text=r.input->>'observationId' and c.id::text=r.input->>'sourceRecordId'
   and c.connection_id::text=r.input->>'connectionId' and c.connector_key=r.input->>'connectorKey'
   and c.provider_key=r.input->>'providerKey'
   and e.provenance->>'kind'='connected_provider_activity' and o.provenance->>'source_record_id'=c.id::text
   and c.source_table='communication_messages' and m.id=v_source and m.direction='INBOUND'
 for share of e,o,c,m;
 if v_event_id is null then raise exception 'NATIVE_ADMISSION_EVENT_PROVENANCE_INVALID'; end if;
 perform private.assert_native_customer_actor(p_org,r.requested_by_actor_id,
  array['action.create','customer.read','customer.write','communication.read']);
 perform 1 from public.organization_capabilities
  where organization_id=p_org and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_org
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_org and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_org and policy_key='ellie_governance'
   and status='ACTIVE' and effective_to is null and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb)
 then raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501'; end if;
 select customer_id into v_case_customer from public.customer_support_cases
  where organization_id=p_org and id=v_case and status not in ('RESOLVED','CLOSED') for share;
 select customer_id,required_permission into v_canonical_customer,v_source_permission
  from private.lock_support_evidence_source(p_org,v_kind,v_source);
 if v_case_customer is distinct from v_customer or v_canonical_customer is distinct from v_customer
  or v_source_permission is distinct from 'communication.read' then
  raise exception 'NATIVE_ADMISSION_EVIDENCE_IDENTITY_MISMATCH';
 end if;
 -- The existing approval step must sit immediately before this run's explicit effect.
 perform 1 from public.agent_steps where organization_id=p_org and agent_run_id=p_run
  and sequence_number=p.sequence_number+1 and status='PENDING' and step_type='REQUEST_APPROVAL' for share;
 if not found then raise exception 'NATIVE_ADMISSION_APPROVAL_STEP_REQUIRED'; end if;
 select * into x from public.agent_steps where organization_id=p_org and agent_run_id=p_run
  and sequence_number=p.sequence_number+2 and status='PENDING' and step_type='EXECUTE_ACTION' for update;
 if not found then raise exception 'NATIVE_ADMISSION_EXECUTION_STEP_REQUIRED'; end if;
 v_system:=private.require_ellie_operational_principal(p_org);
 v_key:='native-support:'||p_run::text||':'||p_plan_step::text;
 if r.lease_expires_at<=pg_catalog.clock_timestamp() or p.lease_expires_at<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_ADMISSION_AUTHORITY_EXPIRED';
 end if;
 select * into a from public.actions where organization_id=p_org and idempotency_key=v_key for update;
 if found then
  if a.target is distinct from p_target or a.action_type is distinct from 'ATTACH_SUPPORT_EVIDENCE'
   or a.requested_by_actor_id is distinct from v_system or a.metadata->>'sourceEventId' is distinct from p_event::text
   or a.metadata->>'requesterActorId' is distinct from r.requested_by_actor_id::text
   or a.scope_key is distinct from ('customer-support:'||v_case::text)
  then raise exception 'NATIVE_ADMISSION_IDEMPOTENCY_CONFLICT'; end if;
  v_action_id:=a.id;
 else
  perform pg_catalog.set_config('app.actor_id',v_system::text,true);
  v_action_id:=gen_random_uuid();
  v_metadata:=pg_catalog.jsonb_build_object('sourceEventId',p_event,'requesterActorId',r.requested_by_actor_id,
    'capabilityInvocation','{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb);
  insert into private.native_support_proposal_fences(action_id,organization_id,principal_actor_id,scope_key,request_key,target,metadata)
    values(v_action_id,p_org,v_system,'customer-support:'||v_case::text,v_key,p_target,v_metadata);
  insert into public.actions(id,organization_id,work_item_id,scope_type,scope_key,action_type,consequence_class,status,
   requested_by_actor_id,idempotency_key,target,metadata)
  values(v_action_id,p_org,null,'ORGANIZATION','customer-support:'||v_case::text,'ATTACH_SUPPORT_EVIDENCE','OPERATIONAL',
   'PROPOSED',v_system,v_key,p_target,v_metadata);
  if exists(select 1 from private.native_support_proposal_fences where action_id=v_action_id)
   then raise exception 'NATIVE_SUPPORT_ACTION_GUARD_NOT_INSTALLED'; end if;
  perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 end if;
 if x.input->>'actionId' is not null and x.input->>'actionId' is distinct from v_action_id::text then
  raise exception 'NATIVE_ADMISSION_EXECUTION_TARGET_CONFLICT';
 end if;
 update public.agent_steps set input=coalesce(input,'{}'::jsonb)||pg_catalog.jsonb_build_object('actionId',v_action_id)
  where id=x.id and organization_id=p_org and agent_run_id=p_run and status='PENDING';
 if not found then raise exception 'NATIVE_ADMISSION_EXECUTION_STEP_CHANGED'; end if;
 return pg_catalog.jsonb_build_object('action_id',v_action_id,'status','PROPOSED');
end;
$fn$;
revoke all on function public.admit_ellie_native_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,jsonb)
 from public,anon,authenticated;
grant execute on function public.admit_ellie_native_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,jsonb) to service_role;
