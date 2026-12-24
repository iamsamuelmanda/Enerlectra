-- 206: admit a shared run and its complete plan in one transaction. No second
-- runtime, native registry, business effect, approval decision or Work is added.
create or replace function public.create_agent_run_with_plan(
 p_organization_id uuid,p_requested_by_actor_id uuid,p_agent_key text,p_objective text,
 p_idempotency_key text,p_correlation_id uuid,p_input jsonb,p_max_attempts integer,p_steps jsonb
) returns jsonb language plpgsql security invoker set search_path='' set timezone='UTC' as $function$
declare
 v_run public.agent_runs%rowtype;
 v_duplicate boolean;
 v_step jsonb; v_input jsonb; v_plan jsonb:='[]'::jsonb; v_existing jsonb;
begin
 if p_organization_id is null or p_agent_key is null or p_agent_key !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$'
  or p_objective is null or length(btrim(p_objective)) not between 1 and 2000
  or p_idempotency_key is null or p_idempotency_key !~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$'
  or p_input is null or jsonb_typeof(p_input)<>'object'
  or p_max_attempts is null or p_max_attempts not between 1 and 20 then
  raise exception 'AGENT_RUN_PLAN_INPUT_INVALID';
 end if;
 if p_steps is null or jsonb_typeof(p_steps)<>'array' or jsonb_array_length(p_steps) not between 1 and 30 then
  raise exception 'AGENT_PLAN_INVALID_STEP_COUNT';
 end if;
 insert into public.agent_runs(organization_id,requested_by_actor_id,agent_key,objective,idempotency_key,correlation_id,input,max_attempts)
 values(p_organization_id,p_requested_by_actor_id,p_agent_key,btrim(p_objective),p_idempotency_key,p_correlation_id,p_input,p_max_attempts)
 on conflict(organization_id,agent_key,idempotency_key) where idempotency_key is not null do nothing
 returning * into v_run;
 v_duplicate:=not found;
 if v_duplicate then
  select * into v_run from public.agent_runs
  where organization_id=p_organization_id and agent_key=p_agent_key and idempotency_key=p_idempotency_key for update;
  if not found or v_run.requested_by_actor_id is distinct from p_requested_by_actor_id
   or v_run.objective is distinct from btrim(p_objective) or v_run.input is distinct from p_input
   or v_run.max_attempts is distinct from p_max_attempts then
   raise exception 'AGENT_RUN_IDEMPOTENCY_CONFLICT';
  end if;
 end if;
 -- Derive the default approval deadline from this durable run's original time,
 -- so retries (including older unplanned runs) cannot extend its lifetime.
 for v_step in select value from jsonb_array_elements(p_steps) loop
  if jsonb_typeof(v_step)<>'object' or exists(select 1 from jsonb_object_keys(v_step) k
   where k not in ('step_key','sequence_number','step_type','input','max_attempts')) then
   raise exception 'AGENT_PLAN_STEP_INVALID';
  end if;
  v_input:=coalesce(v_step->'input','{}'::jsonb);
  if jsonb_typeof(v_input)<>'object' then raise exception 'AGENT_PLAN_STEP_INPUT_MUST_BE_OBJECT'; end if;
  if v_step->>'step_type'='REQUEST_APPROVAL' and not(v_input?'expiresAt') then
   v_input:=v_input||jsonb_build_object('expiresAt',to_char(v_run.created_at+interval '24 hours','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  end if;
  v_plan:=v_plan||jsonb_build_array(jsonb_build_object('step_key',v_step->>'step_key',
   'sequence_number',(v_step->>'sequence_number')::integer,'step_type',v_step->>'step_type',
   'input',v_input,'max_attempts',coalesce((v_step->>'max_attempts')::integer,5)));
 end loop;
 select jsonb_agg(value order by (value->>'sequence_number')::integer) into v_plan from jsonb_array_elements(v_plan);
 select coalesce(jsonb_agg(jsonb_build_object('step_key',step_key,'sequence_number',sequence_number,
  'step_type',step_type,'input',input,'max_attempts',max_attempts) order by sequence_number),'[]'::jsonb)
 into v_existing from public.agent_steps where organization_id=p_organization_id and agent_run_id=v_run.id;
 if v_existing='[]'::jsonb then
  -- The existing shared plan RPC validates all step identities and transitions.
  -- Any error rolls back this function's new run and every inserted step.
  perform public.create_agent_plan(v_run.id,p_organization_id,v_plan);
 elsif v_existing is distinct from v_plan then
  raise exception 'AGENT_PLAN_IDEMPOTENCY_CONFLICT';
 end if;
 return jsonb_build_object('run',to_jsonb(v_run),'duplicate',v_duplicate);
end;
$function$;
revoke all on function public.create_agent_run_with_plan(uuid,uuid,text,text,text,uuid,jsonb,integer,jsonb) from public,anon,authenticated;
grant execute on function public.create_agent_run_with_plan(uuid,uuid,text,text,text,uuid,jsonb,integer,jsonb) to service_role;
