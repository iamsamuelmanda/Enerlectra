-- Isolated candidate: app routes stay disabled until the signed-in gate passes.
-- Queue an existing ledger run and its three trusted steps atomically. No action,
-- Work item, approval, provider call or native mutation is created here.
create function public.queue_ellie_support_evidence_review(
 p_organization uuid,p_case uuid,p_event uuid
) returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
 v_actor uuid; v_case_customer uuid; v_evidence_customer uuid; v_permission text;
 v_event record; v_run_id uuid; v_existing public.agent_runs%rowtype;
 v_key text; v_input jsonb; v_duplicate boolean:=false;
begin
 if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated' then
  raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501';
 end if;
 select id into v_actor from public.actors where auth_user_id=auth.uid()
  and actor_type='HUMAN' and status='ACTIVE' for share;
 if v_actor is null then raise exception 'NATIVE_QUEUE_CALLER_REQUIRED' using errcode='42501'; end if;
 perform private.assert_native_customer_actor(p_organization,v_actor,
  array['action.create','customer.read','customer.write','communication.read','event.read']);
 perform 1 from public.organization_capabilities where organization_id=p_organization
  and capability_key='CUSTOMER_SUPPORT' and status='ENABLED' for share;
 if not found then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_organization
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'NATIVE_QUEUE_NOT_ENABLED' using errcode='42501'; end if;

 select e.id as event_id,e.correlation_id,e.source_observation_id,c.id as occurrence_id,c.connection_id,
  c.connector_key,c.provider_key,c.source_record_id as message_id into v_event
 from public.events e
 join public.observations o on o.organization_id=e.organization_id and o.id=e.source_observation_id
 join public.connected_activity_occurrences c on c.organization_id=e.organization_id
  and c.id::text=e.provenance->>'source_record_id'
 join public.communication_messages m on m.organization_id=c.organization_id
  and m.id=c.source_record_id and m.connection_id=c.connection_id
 where e.organization_id=p_organization and e.id=p_event
  and e.provenance->>'kind'='connected_provider_activity' and o.provenance->>'source_record_id'=c.id::text
  and c.source_table='communication_messages' and m.direction='INBOUND'
 for share of e,o,c,m;
 if not found then raise exception 'NATIVE_QUEUE_EVENT_UNAVAILABLE'; end if;
 select customer_id into v_case_customer from public.customer_support_cases
  where organization_id=p_organization and id=p_case and status not in ('RESOLVED','CLOSED') for share;
 select customer_id,required_permission into v_evidence_customer,v_permission
  from private.lock_support_evidence_source(p_organization,'communication.message',v_event.message_id);
 if v_case_customer is null or v_case_customer is distinct from v_evidence_customer
  or v_permission is distinct from 'communication.read' then raise exception 'NATIVE_QUEUE_IDENTITY_MISMATCH'; end if;
 v_key:='support-evidence:'||p_case::text||':'||v_event.message_id::text;
 v_input:=pg_catalog.jsonb_build_object('source','connected_provider_activity','eventId',v_event.event_id,
  'observationId',v_event.source_observation_id,'sourceRecordType','connected_activity_occurrences',
  'sourceRecordId',v_event.occurrence_id,'connectionId',v_event.connection_id,'connectorKey',v_event.connector_key,
  'providerKey',v_event.provider_key,'nativeOperationKey','CUSTOMER_SUPPORT/attach_evidence');
 insert into public.agent_runs(organization_id,requested_by_actor_id,agent_key,objective,idempotency_key,correlation_id,input)
 values(p_organization,v_actor,'ellie','Review evidence to attach to the selected Support case',v_key,v_event.correlation_id,v_input)
 on conflict (organization_id,agent_key,idempotency_key) where idempotency_key is not null do nothing
 returning id into v_run_id;
 if v_run_id is null then
  select * into v_existing from public.agent_runs
   where organization_id=p_organization and agent_key='ellie' and idempotency_key=v_key;
  if not found or v_existing.requested_by_actor_id is distinct from v_actor then
   raise exception 'NATIVE_QUEUE_ALREADY_REQUESTED';
  end if;
  v_run_id:=v_existing.id;
  v_duplicate:=true;
 else
  insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input) values
   (p_organization,v_run_id,'plan-native-support-evidence',0,'PLAN_NATIVE_OPERATION',
     pg_catalog.jsonb_build_object('nativeOperation',pg_catalog.jsonb_build_object(
       'schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence','targetId',p_case))),
   (p_organization,v_run_id,'approve-native-support-evidence',1,'REQUEST_APPROVAL','{}'),
   (p_organization,v_run_id,'execute-native-support-evidence',2,'EXECUTE_ACTION','{}');
  insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
   values(p_organization,v_run_id,'RUN_READY','native-support:'||v_run_id::text,
    pg_catalog.jsonb_build_object('origin','SUPPORT_CASE_EVIDENCE_REVIEW'));
 end if;
 return pg_catalog.jsonb_build_object('runId',v_run_id,'duplicate',v_duplicate);
end;
$fn$;
revoke all on function public.queue_ellie_support_evidence_review(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.queue_ellie_support_evidence_review(uuid,uuid,uuid) to authenticated;
