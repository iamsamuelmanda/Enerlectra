-- Isolated acceptance only. Every run, step and organisation rolls back.
begin;
do $acceptance$
declare
 v_org uuid:=gen_random_uuid();v_other uuid:=gen_random_uuid();v_run uuid;v_legacy uuid;
 v_result jsonb;v_retry jsonb;v_steps jsonb;v_input jsonb:='{"source":"ATOMIC_ADMISSION_ACCEPTANCE"}'::jsonb;
 v_failed boolean;v_case text;v_key text;v_expiry text;v_created timestamptz;
begin
 if has_function_privilege('anon','public.create_agent_run_with_plan(uuid,uuid,text,text,text,uuid,jsonb,integer,jsonb)','EXECUTE')
  or has_function_privilege('authenticated','public.create_agent_run_with_plan(uuid,uuid,text,text,text,uuid,jsonb,integer,jsonb)','EXECUTE')
  or not has_function_privilege('service_role','public.create_agent_run_with_plan(uuid,uuid,text,text,text,uuid,jsonb,integer,jsonb)','EXECUTE') then
  raise exception 'Atomic admission ACL invalid';
 end if;
 insert into public.organizations(id,name) values(v_org,'Atomic admission rollback acceptance'),(v_other,'Atomic admission other tenant');
 v_steps:='[{"step_key":"approval","sequence_number":0,"step_type":"REQUEST_APPROVAL","input":{"actionId":"123e4567-e89b-42d3-a456-426614174002"},"max_attempts":3},{"step_key":"execute","sequence_number":1,"step_type":"EXECUTE_ACTION","input":{"actionId":"123e4567-e89b-42d3-a456-426614174002"},"max_attempts":3}]'::jsonb;
 v_result:=public.create_agent_run_with_plan(v_org,null,'ellie','Atomic request','atomic-request',gen_random_uuid(),v_input,8,v_steps);
 v_run:=(v_result->'run'->>'id')::uuid;v_created:=(v_result->'run'->>'created_at')::timestamptz;
 if (v_result->>'duplicate')::boolean or (select count(*) from public.agent_steps where agent_run_id=v_run)<>2 then raise exception 'Complete admission failed';end if;
 select input->>'expiresAt' into v_expiry from public.agent_steps where agent_run_id=v_run and step_key='approval';
 if v_expiry is distinct from to_char((v_created at time zone 'UTC')+interval '24 hours','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') then raise exception 'Default expiry is not fixed to run creation';end if;
 v_retry:=public.create_agent_run_with_plan(v_org,null,'ellie','Atomic request','atomic-request',gen_random_uuid(),v_input,8,v_steps);
 if not(v_retry->>'duplicate')::boolean or v_retry->'run'->>'id' is distinct from v_run::text then raise exception 'Duplicate created another run';end if;
 foreach v_case in array array['requester','objective','input','attempts','plan','deadline'] loop
  v_failed:=false;
  begin
   perform public.create_agent_run_with_plan(v_org,case when v_case='requester' then gen_random_uuid() else null end,'ellie',
    case when v_case='objective' then 'Changed request' else 'Atomic request' end,'atomic-request',null,
    case when v_case='input' then '{"source":"CHANGED"}'::jsonb else v_input end,case when v_case='attempts' then 9 else 8 end,
    case when v_case='plan' then jsonb_set(v_steps,'{1,input,actionId}','"changed"')
     when v_case='deadline' then jsonb_set(v_steps,'{0,input,expiresAt}','"2099-01-01T00:00:00.000Z"') else v_steps end);
  exception when others then
   if sqlerrm not in ('AGENT_RUN_IDEMPOTENCY_CONFLICT','AGENT_PLAN_IDEMPOTENCY_CONFLICT') then raise;end if;v_failed:=true;
  end;
  if not v_failed then raise exception 'Changed % was silently accepted',v_case;end if;
 end loop;
 -- The second step fails after the first insert. Neither the new run nor that
 -- first step may survive the failed function call.
 v_failed:=false;
 begin
  perform public.create_agent_run_with_plan(v_org,null,'ellie','Invalid plan','failed-plan',null,v_input,8,
   jsonb_set(v_steps,'{1,step_key}','"approval"'));
 exception when unique_violation then v_failed:=true;
 end;
 if not v_failed or exists(select 1 from public.agent_runs where organization_id=v_org and idempotency_key='failed-plan') then
  raise exception 'Failed plan left an orphan run';end if;
 if exists(select 1 from public.agent_steps s left join public.agent_runs r on r.id=s.agent_run_id where s.organization_id=v_org and r.id is null) then raise exception 'Failed plan left orphan steps';end if;
 -- An older queued run with no plan is repaired under its original identity and
 -- deadline. Existing ISO millisecond deadlines from the TS path match exactly.
 insert into public.agent_runs(organization_id,agent_key,objective,idempotency_key,input,max_attempts,created_at)
 values(v_org,'ellie','Legacy request','legacy-request',v_input,8,'2026-12-01T09:00:00.123456Z') returning id into v_legacy;
 v_result:=public.create_agent_run_with_plan(v_org,null,'ellie','Legacy request','legacy-request',null,v_input,8,v_steps);
 if not(v_result->>'duplicate')::boolean or v_result->'run'->>'id' is distinct from v_legacy::text then raise exception 'Legacy run not recovered';end if;
 if (select input->>'expiresAt' from public.agent_steps where agent_run_id=v_legacy and step_key='approval') is distinct from '2026-12-02T09:00:00.123Z' then raise exception 'Legacy expiry was extended or formatted differently';end if;
 perform public.create_agent_run_with_plan(v_org,null,'ellie','Legacy request','legacy-request',null,v_input,8,v_steps);
 v_result:=public.create_agent_run_with_plan(v_other,null,'ellie','Atomic request','atomic-request',null,v_input,8,v_steps);
 if v_result->'run'->>'id'=v_run::text or v_result->'run'->>'organization_id' is distinct from v_other::text then raise exception 'Tenant run identity crossed organisations';end if;
 if exists(select 1 from public.customers where organization_id in (v_org,v_other)) or exists(select 1 from public.work_items where organization_id in (v_org,v_other))
  or exists(select 1 from public.agent_approval_requests where organization_id in(v_org,v_other)) then raise exception 'Admission manufactured business work or approval';end if;
end;
$acceptance$;
rollback;
