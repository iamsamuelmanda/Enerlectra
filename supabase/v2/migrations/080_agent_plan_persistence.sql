-- 080: atomic insertion of a validated, ordered agent plan.
create or replace function public.create_agent_plan(
  p_run_id uuid,
  p_organization_id uuid,
  p_steps jsonb
)
returns integer
language plpgsql security invoker set search_path=pg_catalog,public
as $$
declare
  v_run public.agent_runs%rowtype;
  v_step jsonb;
  v_count integer;
  v_key text;
  v_type text;
  v_seq integer;
  v_attempts integer;
  v_input jsonb;
begin
  if jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) < 1 or jsonb_array_length(p_steps) > 30 then
    raise exception 'AGENT_PLAN_STEPS_MUST_BE_ARRAY_OF_1_TO_30';
  end if;
  select * into v_run from public.agent_runs
   where id=p_run_id and organization_id=p_organization_id and status='QUEUED'
   for update;
  if not found then raise exception 'AGENT_PLAN_RUN_NOT_QUEUED_OR_NOT_FOUND'; end if;
  if exists(select 1 from public.agent_steps where organization_id=p_organization_id and agent_run_id=p_run_id) then
    raise exception 'AGENT_PLAN_ALREADY_EXISTS';
  end if;

  v_count := jsonb_array_length(p_steps);
  if (select count(distinct (value->>'sequence_number')::integer) from jsonb_array_elements(p_steps)) <> v_count then
    raise exception 'AGENT_PLAN_SEQUENCE_NUMBERS_MUST_BE_UNIQUE';
  end if;

  for v_step in select value from jsonb_array_elements(p_steps) loop
    if jsonb_typeof(v_step) <> 'object' then raise exception 'AGENT_PLAN_STEP_MUST_BE_OBJECT'; end if;
    v_key := v_step->>'step_key';
    v_type := v_step->>'step_type';
    v_seq := (v_step->>'sequence_number')::integer;
    v_attempts := coalesce((v_step->>'max_attempts')::integer,5);
    v_input := coalesce(v_step->'input','{}'::jsonb);
    if v_key is null or length(btrim(v_key)) not between 1 and 120 then raise exception 'AGENT_PLAN_INVALID_STEP_KEY'; end if;
    if v_type is null or length(btrim(v_type)) not between 1 and 100 then raise exception 'AGENT_PLAN_INVALID_STEP_TYPE'; end if;
    if v_seq is null or v_seq < 0 or v_seq >= v_count then raise exception 'AGENT_PLAN_SEQUENCE_OUT_OF_RANGE'; end if;
    if v_attempts < 1 or v_attempts > 20 then raise exception 'AGENT_PLAN_INVALID_MAX_ATTEMPTS'; end if;
    if jsonb_typeof(v_input) <> 'object' then raise exception 'AGENT_PLAN_STEP_INPUT_MUST_BE_OBJECT'; end if;
    insert into public.agent_steps(
      organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts
    ) values (
      p_organization_id,p_run_id,btrim(v_key),v_seq,btrim(v_type),v_input,v_attempts
    );
  end loop;
  return v_count;
end;
$$;
revoke all on function public.create_agent_plan(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.create_agent_plan(uuid,uuid,jsonb) to service_role;
