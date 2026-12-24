-- Exact legacy Peekaboo trigger body; disposable tests only.
CREATE OR REPLACE FUNCTION public.bind_agent_trigger_operating_context()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare run_key text; rule_id uuid; context_snapshot jsonb;
begin
  if new.step_type<>'PLAN_OPERATIONAL_RESPONSE' then return new; end if;
  select idempotency_key into run_key from public.agent_runs
   where id=new.agent_run_id and organization_id=new.organization_id;
  if run_key like 'integration-event:%:%' or run_key like 'native-event:%:%'
     or run_key like 'provider-event:%:%' then
    rule_id:=split_part(run_key,':',3)::uuid;
    select operating_context into context_snapshot from public.agent_event_trigger_rules
     where id=rule_id and organization_id=new.organization_id and enabled;
  elsif run_key like 'schedule:%:%' then
    rule_id:=split_part(run_key,':',2)::uuid;
    select operating_context into context_snapshot from public.agent_schedule_trigger_rules
     where id=rule_id and organization_id=new.organization_id and enabled;
  end if;
  if context_snapshot is null or context_snapshot='{}'::jsonb then
    raise exception 'AGENT_TRIGGER_OPERATING_CONTEXT_REQUIRED';
  end if;
  new.input:=jsonb_set(coalesce(new.input,'{}'::jsonb),'{operatingContext}',context_snapshot,true);
  return new;
end;
$function$;
