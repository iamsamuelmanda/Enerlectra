-- Isolated candidate only; depends on the governed native-action programme. Not a numbered or applied migration.
create or replace function public.execute_ellie_attach_support_evidence(
 p_organization_id uuid,p_action_id uuid,p_agent_run_id uuid,p_agent_step_id uuid,
 p_run_lease_token uuid,p_step_lease_token uuid,p_execution_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $function$
declare
 v_run public.agent_runs%rowtype;
 v_step public.agent_steps%rowtype;
 v_action public.actions%rowtype;
 v_attempt public.action_attempts%rowtype;
 v_approval public.agent_approval_requests%rowtype;
 v_case_id uuid;
 v_customer_id uuid;
 v_source_id uuid;
 v_kind text;
 v_result jsonb;
 v_target jsonb;
 v_not_after timestamptz;
 v_system_actor_id uuid;
 v_finished boolean;
 v_saved_actor text:=pg_catalog.current_setting('app.actor_id',true);
begin
 if coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.role',true),''),auth.jwt()->>'role','')<>'service_role' then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_SERVICE_ROLE_REQUIRED' using errcode='42501';
 end if;
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null
  or p_agent_step_id is null or p_run_lease_token is null or p_step_lease_token is null
  or p_execution_idempotency_key is distinct from ('agent:'||p_agent_run_id::text||':'||p_agent_step_id::text) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_EXECUTION_CONTEXT_INVALID';
 end if;
 -- Same lock order as the shared claim/finalization RPCs. Terminal replay is
 -- handled by the existing worker's canonical receipt recovery, never this write.
 select * into v_run from public.agent_runs
 where organization_id=p_organization_id and id=p_agent_run_id for update;
 if not found or v_run.status<>'RUNNING' or v_run.lease_token is distinct from p_run_lease_token
  or v_run.lease_expires_at is null or v_run.lease_expires_at<=pg_catalog.clock_timestamp() or v_run.cancellation_requested_at is not null then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_RUN_LEASE_INVALID';
 end if;
 select * into v_step from public.agent_steps
 where organization_id=p_organization_id and id=p_agent_step_id and agent_run_id=p_agent_run_id for update;
 if not found or v_step.status<>'RUNNING' or v_step.step_type<>'EXECUTE_ACTION'
  or v_step.lease_token is distinct from p_step_lease_token
  or v_step.lease_expires_at is null or v_step.lease_expires_at<=pg_catalog.clock_timestamp()
  or v_step.input->>'actionId' is distinct from p_action_id::text then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_STEP_LEASE_INVALID';
 end if;
 v_system_actor_id:=private.require_ellie_operational_principal(p_organization_id);
 select * into v_action from public.actions
 where organization_id=p_organization_id and id=p_action_id for update;
 if not found or v_action.status<>'EXECUTING' or v_action.action_type<>'ATTACH_SUPPORT_EVIDENCE'
  or v_action.consequence_class<>'OPERATIONAL' or v_action.scope_type<>'ORGANIZATION'
  or v_action.work_item_id is not null
  or v_action.requested_by_actor_id is distinct from v_system_actor_id
  or v_action.metadata->>'requesterActorId' is distinct from v_run.requested_by_actor_id::text
  or v_action.authorized_by_actor_id=v_run.requested_by_actor_id
  or v_action.authorized_by_actor_id is null or v_action.authorized_at is null
  or v_action.authorized_by_actor_id=v_action.requested_by_actor_id
  or v_action.metadata->'capabilityInvocation' is distinct from
   '{"capabilityKey":"enerlectra.support","operationKey":"attach_evidence","contractVersion":1}'::jsonb then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_ACTION_CONTRACT_INVALID';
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
  raise exception 'NATIVE_SUPPORT_EVIDENCE_ATTEMPT_FENCE_INVALID';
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
  and approval_step.output->'reviewedNativeTarget' = v_action.target
 order by approval.created_at desc limit 1 for share of approval,approval_step;
 if not found or (v_approval.expires_at is not null and v_approval.expires_at<=pg_catalog.clock_timestamp()) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_CURRENT_INDEPENDENT_APPROVAL_REQUIRED' using errcode='42501';
 end if;
 -- Require positive policy opt-in, even on the internal worker path.
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='support_evidence_attachment_enabled' and status='ACTIVE'
  and effective_from<=pg_catalog.clock_timestamp()
  and (effective_to is null or effective_to>pg_catalog.clock_timestamp())
  and value='true'::jsonb for share;
 if not found then raise exception 'SUPPORT_EVIDENCE_FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' for share;
 if exists(select 1 from public.organization_policies where organization_id=p_organization_id
  and policy_key='ellie_governance' and status='ACTIVE' and effective_to is null
  and value @> '{"blockedConsequenceClasses":["OPERATIONAL"]}'::jsonb) then
  raise exception 'ELLIE_ACTION_BLOCKED_BY_ORGANIZATION_POLICY' using errcode='42501';
 end if;
 v_target:=v_action.target;
 if pg_catalog.jsonb_typeof(v_target) is distinct from 'object'
  or pg_catalog.jsonb_typeof(v_target->'evidence') is distinct from 'object'
  or v_target->>'caseId' is null or v_target->>'expectedCustomerId' is null
  or v_target->'evidence'->>'id' is null or v_target->'evidence'->>'kind' is null then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_TARGET_INVALID';
 end if;
 v_case_id:=(v_target->>'caseId')::uuid;
 v_customer_id:=(v_target->>'expectedCustomerId')::uuid;
 v_source_id:=(v_target->'evidence'->>'id')::uuid;
 v_kind:=v_target->'evidence'->>'kind';
 if v_action.scope_key is distinct from ('customer-support:'||v_case_id::text)
  or v_target is distinct from pg_catalog.jsonb_build_object(
   'schemaVersion',1,'capabilityKey','CUSTOMER_SUPPORT','operationKey','attach_evidence',
   'caseId',v_case_id,'expectedCustomerId',v_customer_id,
   'evidence',pg_catalog.jsonb_build_object('kind',v_kind,'id',v_source_id)) then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_TARGET_INVALID';
 end if;
 perform private.assert_native_customer_actor(p_organization_id,v_run.requested_by_actor_id,
  array['action.create','customer.read','customer.write']);
 perform private.assert_native_customer_actor(p_organization_id,v_action.authorized_by_actor_id,array['action.authorize','customer.read']);
 v_not_after:=least(v_run.lease_expires_at,v_step.lease_expires_at,v_approval.expires_at);
 perform pg_catalog.set_config('app.actor_id',v_system_actor_id::text,true);
 v_result:=private.commit_support_case_evidence(
  p_organization_id,v_case_id,v_customer_id,v_kind,v_source_id,
  v_run.requested_by_actor_id,v_system_actor_id,v_not_after);
 if v_not_after<=pg_catalog.clock_timestamp() then
  raise exception 'NATIVE_SUPPORT_EVIDENCE_AUTHORITY_EXPIRED_BEFORE_RECEIPT';
 end if;
 v_finished:=public.finish_agent_action_attempt(p_organization_id,p_agent_run_id,p_agent_step_id,
  p_action_id,v_attempt.id,p_run_lease_token,p_step_lease_token,'SUCCEEDED',
  case when v_result->>'duplicate'='true' then 'SUPPORT_EVIDENCE_ALREADY_LINKED' else 'SUPPORT_EVIDENCE_ATTACHED' end,
  'The evidence link exists on the native Support case. No case outcome was changed.',
  'enerlectra',v_result->>'evidenceLinkId',null,null,
  pg_catalog.jsonb_build_object('supportCaseId',v_case_id,'evidenceLinkId',v_result->'evidenceLinkId',
   'evidence',v_target->'evidence','duplicate',v_result->'duplicate','verificationRequired',true,
   'requestedByActorId',v_run.requested_by_actor_id,'authorizedByActorId',v_action.authorized_by_actor_id,
   'systemActorId',v_system_actor_id));
 if v_finished is distinct from true then raise exception 'NATIVE_SUPPORT_EVIDENCE_RECEIPT_NOT_RECORDED'; end if;
 perform pg_catalog.set_config('app.actor_id',coalesce(v_saved_actor,''),true);
 return v_result || pg_catalog.jsonb_build_object('actionId',p_action_id,'attemptId',v_attempt.id,'verificationRequired',true);
end;
$function$;
revoke all on function public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text)
 from public,anon,authenticated;
grant execute on function public.execute_ellie_attach_support_evidence(uuid,uuid,uuid,uuid,uuid,uuid,text) to service_role;
