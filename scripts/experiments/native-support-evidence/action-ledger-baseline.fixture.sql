-- Exact historical Peekaboo claim/finalizer function bodies for disposable regression only.
CREATE OR REPLACE FUNCTION public.finish_agent_action_attempt(p_organization_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_action_id uuid, p_attempt_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_status text, p_result_code text DEFAULT NULL::text, p_result_summary text DEFAULT NULL::text, p_external_system text DEFAULT NULL::text, p_external_reference text DEFAULT NULL::text, p_error_code text DEFAULT NULL::text, p_error_summary text DEFAULT NULL::text, p_evidence jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare v_run public.agent_runs%rowtype; v_step public.agent_steps%rowtype;
 v_attempt public.action_attempts%rowtype; v_receipt_type text;
begin
 if p_status not in ('SUCCEEDED','FAILED','EXECUTION_UNKNOWN') then raise exception 'AGENT_ACTION_INVALID_FINISH_STATUS'; end if;
 if p_evidence is null or jsonb_typeof(p_evidence)<>'object' then raise exception 'AGENT_ACTION_EVIDENCE_MUST_BE_OBJECT'; end if;
 if coalesce(length(p_result_code),0)>120 or coalesce(length(p_result_summary),0)>2000
  or coalesce(length(p_external_system),0)>120 or coalesce(length(p_external_reference),0)>500
  or coalesce(length(p_error_code),0)>120 or coalesce(length(p_error_summary),0)>2000 then
  raise exception 'AGENT_ACTION_RESULT_FIELD_TOO_LONG';
 end if;

 select * into v_run from public.agent_runs
  where id=p_agent_run_id and organization_id=p_organization_id and status='RUNNING'
   and lease_token=p_run_lease_token and lease_expires_at>now()
  for update;
 if not found then raise exception 'AGENT_ACTION_RUN_LEASE_LOST'; end if;

 select * into v_step from public.agent_steps
  where id=p_agent_step_id and organization_id=p_organization_id and agent_run_id=p_agent_run_id
   and status='RUNNING' and lease_token=p_step_lease_token and lease_expires_at>now()
  for update;
 if not found then raise exception 'AGENT_ACTION_STEP_LEASE_LOST'; end if;

 select * into v_attempt from public.action_attempts
  where id=p_attempt_id and organization_id=p_organization_id and action_id=p_action_id
   and executor_type='SYSTEM' and status='EXECUTING'
   and metadata->>'agent_run_id'=p_agent_run_id::text
   and metadata->>'agent_step_id'=p_agent_step_id::text
   and metadata->>'run_lease_token'=p_run_lease_token::text
   and metadata->>'step_lease_token'=p_step_lease_token::text
  for update;
 if not found then return false; end if;

 update public.action_attempts set status=p_status,result_code=p_result_code,result_summary=p_result_summary,
  external_system=p_external_system,external_reference=p_external_reference,
  error_code=p_error_code,error_summary=p_error_summary
 where id=p_attempt_id and organization_id=p_organization_id and status='EXECUTING';
 if not found then return false; end if;

 update public.actions set status=p_status,updated_at=now()
  where id=p_action_id and organization_id=p_organization_id and status='EXECUTING';
 if not found then raise exception 'AGENT_ACTION_ACTION_TRANSITION_FAILED'; end if;

 v_receipt_type:=case p_status when 'SUCCEEDED' then 'SYSTEM_ACTION_SUCCEEDED'
  when 'FAILED' then 'SYSTEM_ACTION_FAILED' else 'SYSTEM_ACTION_EXECUTION_UNKNOWN' end;
 insert into public.agent_execution_receipts(
  organization_id,agent_run_id,agent_step_id,action_id,action_attempt_id,
  receipt_type,external_reference,evidence
 ) values (
  p_organization_id,p_agent_run_id,p_agent_step_id,p_action_id,p_attempt_id,
  v_receipt_type,p_external_reference,
  p_evidence||jsonb_build_object('status',p_status,'result_code',p_result_code,
   'result_summary',p_result_summary,'external_system',p_external_system,
   'error_code',p_error_code,'error_summary',p_error_summary)
 ) on conflict(organization_id,action_attempt_id) do nothing;
 return true;
end;
$function$;
CREATE OR REPLACE FUNCTION public.start_agent_action_attempt(p_organization_id uuid, p_action_id uuid, p_agent_run_id uuid, p_agent_step_id uuid, p_run_lease_token uuid, p_step_lease_token uuid, p_execution_idempotency_key text, p_system_principal text DEFAULT 'enerlectra.ellie'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
 v_run public.agent_runs%rowtype; v_step public.agent_steps%rowtype;
 v_action public.actions%rowtype; v_attempt public.action_attempts%rowtype; v_number integer;
begin
 if p_organization_id is null or p_action_id is null or p_agent_run_id is null or p_agent_step_id is null
  or p_run_lease_token is null or p_step_lease_token is null then
  raise exception 'AGENT_ACTION_TRUSTED_IDENTITIES_REQUIRED';
 end if;
 if p_execution_idempotency_key is null or length(btrim(p_execution_idempotency_key)) not between 1 and 200 then
  raise exception 'AGENT_ACTION_IDEMPOTENCY_KEY_REQUIRED';
 end if;
 if p_system_principal is null or length(btrim(p_system_principal)) not between 1 and 120 then
  raise exception 'AGENT_ACTION_SYSTEM_PRINCIPAL_REQUIRED';
 end if;

 select * into v_run from public.agent_runs
  where id=p_agent_run_id and organization_id=p_organization_id
   and status='RUNNING' and lease_token=p_run_lease_token
   and lease_expires_at>now() and cancellation_requested_at is null
  for update;
 if not found then raise exception 'AGENT_ACTION_RUN_LEASE_INVALID_OR_CANCELLED'; end if;

 select * into v_step from public.agent_steps
  where id=p_agent_step_id and organization_id=p_organization_id and agent_run_id=p_agent_run_id
   and status='RUNNING' and lease_token=p_step_lease_token and lease_expires_at>now()
  for update;
 if not found then raise exception 'AGENT_ACTION_STEP_LEASE_INVALID'; end if;

 select * into v_action from public.actions
  where id=p_action_id and organization_id=p_organization_id for update;
 if not found then return jsonb_build_object('status','ACTION_NOT_FOUND'); end if;
 if v_action.status='EXECUTION_UNKNOWN' or v_action.status='EXECUTING' then
  return jsonb_build_object('status','RECONCILIATION_REQUIRED','action_id',v_action.id,'action_status',v_action.status);
 end if;
 if v_action.status<>'AUTHORIZED' then
  return jsonb_build_object('status','ACTION_NOT_AUTHORIZED','action_status',v_action.status);
 end if;

 select * into v_attempt from public.action_attempts
  where organization_id=p_organization_id and action_id=p_action_id
   and execution_idempotency_key=p_execution_idempotency_key;
 if found then
  return jsonb_build_object('status','RECONCILIATION_REQUIRED','action_id',v_action.id,
   'attempt_id',v_attempt.id,'attempt_status',v_attempt.status);
 end if;

 select coalesce(max(attempt_number),0)+1 into v_number from public.action_attempts
  where organization_id=p_organization_id and action_id=p_action_id;

 update public.actions set status='EXECUTING',updated_at=now()
  where id=p_action_id and organization_id=p_organization_id and status='AUTHORIZED';
 if not found then return jsonb_build_object('status','ACTION_NOT_AUTHORIZED'); end if;

 insert into public.action_attempts(
  organization_id,action_id,attempt_number,status,executor_type,executor_actor_id,
  execution_idempotency_key,metadata
 ) values (
  p_organization_id,p_action_id,v_number,'CREATED','SYSTEM',null,
  p_execution_idempotency_key,jsonb_build_object('system_principal',btrim(p_system_principal),
   'agent_run_id',p_agent_run_id,'agent_step_id',p_agent_step_id,
   'run_lease_token',p_run_lease_token,'step_lease_token',p_step_lease_token)
 ) returning * into v_attempt;

 update public.action_attempts set status='EXECUTING'
  where id=v_attempt.id and organization_id=p_organization_id returning * into v_attempt;

 return jsonb_build_object('status','STARTED','action_id',v_action.id,'action_type',v_action.action_type,
  'consequence_class',v_action.consequence_class,'target',v_action.target,
  'attempt_id',v_attempt.id,'attempt_number',v_attempt.attempt_number,
  'execution_idempotency_key',v_attempt.execution_idempotency_key);
end;
$function$;
