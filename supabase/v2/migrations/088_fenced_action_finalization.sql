-- 088: fence system action finalization with the same run and step leases.
drop function if exists public.finish_agent_action_attempt(uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,jsonb);

create or replace function public.finish_agent_action_attempt(
 p_organization_id uuid,p_agent_run_id uuid,p_agent_step_id uuid,p_action_id uuid,p_attempt_id uuid,
 p_run_lease_token uuid,p_step_lease_token uuid,p_status text,
 p_result_code text default null,p_result_summary text default null,
 p_external_system text default null,p_external_reference text default null,
 p_error_code text default null,p_error_summary text default null,p_evidence jsonb default '{}'::jsonb
)
returns boolean
language plpgsql security invoker set search_path=pg_catalog,public
as $$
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
$$;

revoke all on function public.finish_agent_action_attempt(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.finish_agent_action_attempt(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,text,text,text,jsonb) to service_role;
