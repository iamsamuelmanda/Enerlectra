-- Restore only the schedule materializer from migration 096. A hosted
-- baseline still has the approval-only migration 092 function, whereas the
-- API already persists four-step plans. Do not replay other migration 096 DDL.
-- CREATE OR REPLACE preserves the existing function OID, owner and grants.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $guard$
declare
  target regprocedure := to_regprocedure('public.materialize_due_agent_schedules(integer)');
begin
  if not exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = target
       and md5(p.prosrc) in (
         '551415cc4279064bd92d24bb95480d4f', -- original 092 / hosted Canonical
         '8277dff70dc4db563c0be303f5719b91'  -- 096 / Peekaboo / clean install
       )
       and not p.prosecdef
       and p.proconfig = array['search_path=pg_catalog, public']
       and p.prolang = (select oid from pg_catalog.pg_language where lanname = 'plpgsql')
       and p.prorettype = 'integer'::regtype
       and p.proargnames = array['p_limit']
       and pg_catalog.pg_get_expr(p.proargdefaults, 0) = '20'
       and pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
       and not pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
       and not pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
       and not exists (
         select 1 from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) acl
          where acl.grantee not in (p.proowner, 'service_role'::regrole)
             or (acl.grantee = 'service_role'::regrole and acl.is_grantable)
       )
  ) then
    raise exception 'Unexpected scheduled materializer baseline or privileges; migration 228 was not applied';
  end if;
end;
$guard$;

create or replace function public.materialize_due_agent_schedules(p_limit integer default 20)
returns integer
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  rule public.agent_schedule_trigger_rules%rowtype;
  step jsonb;
  step_index integer;
  run_id uuid;
  occurrence_no integer;
  materialized integer:=0;
  now_at timestamptz:=clock_timestamp();
  wake_key text;
begin
  if p_limit is null or p_limit<1 or p_limit>100 then raise exception 'AGENT_SCHEDULE_INVALID_BATCH_LIMIT'; end if;
  for rule in
    select * from public.agent_schedule_trigger_rules
     where enabled and next_run_at<=now_at and (ends_at is null or next_run_at<=ends_at)
       and occurrence_count<max_occurrences
     order by next_run_at,id for update skip locked limit p_limit
  loop
    occurrence_no:=rule.occurrence_count+1;
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,input,max_attempts)
    values(rule.organization_id,'ellie',rule.objective,'QUEUED','schedule:'||rule.id::text||':'||occurrence_no::text,
      jsonb_build_object('source','schedule_trigger','scheduleRuleId',rule.id,'occurrenceNumber',occurrence_no,'scheduledFor',rule.next_run_at),8)
    returning id into run_id;

    step_index:=0;
    for step in select value from jsonb_array_elements(rule.plan)
    loop
      if jsonb_typeof(step)<>'object'
        or coalesce(step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(step->>'step_type','') not in ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL')
        or jsonb_typeof(coalesce(step->'input','{}'::jsonb))<>'object'
        or coalesce((step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((step->>'max_attempts')::integer,3) not between 1 and 5
      then raise exception 'AGENT_SCHEDULE_PLAN_INVALID'; end if;

      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(rule.organization_id,run_id,step->>'step_key',step_index,step->>'step_type',
        coalesce(step->'input','{}'::jsonb),coalesce((step->>'max_attempts')::integer,3));
      step_index:=step_index+1;
    end loop;
    if step_index <> 4 then raise exception 'AGENT_SCHEDULE_PLAN_INVALID'; end if;

    insert into public.agent_schedule_occurrences(organization_id,schedule_rule_id,occurrence_number,scheduled_for,agent_run_id)
    values(rule.organization_id,rule.id,occurrence_no,rule.next_run_at,run_id);

    wake_key:='schedule:'||rule.id::text||':'||occurrence_no::text;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(rule.organization_id,run_id,'RUN_READY',wake_key,jsonb_build_object('scheduleRuleId',rule.id,'occurrenceNumber',occurrence_no));

    update public.agent_schedule_trigger_rules
       set occurrence_count=occurrence_no,
           next_run_at=next_run_at+make_interval(secs=>interval_seconds),
           enabled=(occurrence_no<max_occurrences) and (ends_at is null or next_run_at+make_interval(secs=>interval_seconds)<=ends_at),
           updated_at=now_at
     where id=rule.id;
    materialized:=materialized+1;
  end loop;
  return materialized;
end;
$$;

commit;
