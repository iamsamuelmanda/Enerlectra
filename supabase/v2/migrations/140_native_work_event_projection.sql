-- 140: project native workspace work transitions into the canonical evidence/event stream.
-- New work-history rows become observations and events; no historical backfill is performed.

create unique index if not exists events_org_native_work_history_unique_idx
  on public.events (organization_id, (provenance->>'work_item_history_id'))
  where provenance ? 'work_item_history_id';

create or replace function public.enqueue_native_work_event_awareness(
  p_organization_id uuid, p_event_id uuid, p_observation_id uuid,
  p_work_item_history_id uuid, p_work_item_id uuid, p_event_type text, p_correlation_id uuid
) returns integer
language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  trigger_rule public.agent_event_trigger_rules%rowtype;
  plan_step jsonb;
  step_index integer;
  new_run_id uuid;
  dedupe_key text;
  run_input jsonb;
  materialized integer := 0;
begin
  run_input:=jsonb_build_object(
    'source','native_workspace_activity','eventId',p_event_id,'observationId',p_observation_id,
    'workItemHistoryId',p_work_item_history_id,'workItemId',p_work_item_id,
    'eventType',p_event_type,'sourceRecordId',p_work_item_history_id,
    'provenance',jsonb_build_object('kind','native_work_item_history',
      'work_item_history_id',p_work_item_history_id,'work_item_id',p_work_item_id)
  );
  for trigger_rule in
    select rule.* from public.agent_event_trigger_rules rule
     where rule.organization_id=p_organization_id and rule.enabled and rule.connector_key is null
       and (rule.event_type=p_event_type or (
         rule.event_type='*' and not exists (
           select 1 from public.agent_event_trigger_rules exact_rule
            where exact_rule.organization_id=p_organization_id and exact_rule.enabled
              and exact_rule.connector_key is null and exact_rule.event_type=p_event_type
         )
       ))
     order by rule.id
  loop
    insert into public.agent_runs(
      organization_id,agent_key,objective,status,idempotency_key,correlation_id,causation_id,input
    ) values(
      p_organization_id,trigger_rule.agent_key,trigger_rule.objective,'QUEUED',
      'native-event:'||p_work_item_history_id::text||':'||trigger_rule.id::text,
      p_correlation_id,p_event_id,run_input
    ) returning id into new_run_id;

    step_index:=0;
    for plan_step in select value from jsonb_array_elements(trigger_rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in
          ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL')
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

      insert into public.agent_steps(
        organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts
      ) values(
        p_organization_id,new_run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5)
      );
      step_index:=step_index+1;
    end loop;
    if step_index<>4 then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

    dedupe_key:='native-event:'||p_work_item_history_id::text||':'||trigger_rule.id::text;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(p_organization_id,new_run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('eventId',p_event_id,'observationId',p_observation_id,
        'workItemHistoryId',p_work_item_history_id,'workItemId',p_work_item_id,'triggerRuleId',trigger_rule.id));
    materialized:=materialized+1;
  end loop;
  return materialized;
end;
$$;

create or replace function public.bind_agent_trigger_run_creator()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare rule_id uuid; creator uuid;
begin
  if new.idempotency_key like 'integration-event:%:%' or new.idempotency_key like 'native-event:%:%' then
    rule_id:=split_part(new.idempotency_key,':',3)::uuid;
    select created_by_actor_id into creator from public.agent_event_trigger_rules
     where id=rule_id and organization_id=new.organization_id;
  elsif new.idempotency_key like 'schedule:%:%' then
    rule_id:=split_part(new.idempotency_key,':',2)::uuid;
    select created_by_actor_id into creator from public.agent_schedule_trigger_rules
     where id=rule_id and organization_id=new.organization_id;
  else return new;
  end if;
  if creator is null then raise exception 'AGENT_TRIGGER_CREATOR_REQUIRED'; end if;
  if new.requested_by_actor_id is not null and new.requested_by_actor_id<>creator then
    raise exception 'AGENT_TRIGGER_CREATOR_MISMATCH';
  end if;
  new.requested_by_actor_id:=creator;
  return new;
end;
$$;

create or replace function public.bind_agent_trigger_operating_context()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare run_key text; rule_id uuid; context_snapshot jsonb;
begin
  if new.step_type<>'PLAN_OPERATIONAL_RESPONSE' then return new; end if;
  select idempotency_key into run_key from public.agent_runs
   where id=new.agent_run_id and organization_id=new.organization_id;
  if run_key like 'integration-event:%:%' or run_key like 'native-event:%:%' then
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
$$;

create or replace function public.project_native_work_item_history_event()
returns trigger language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  work_item public.work_items%rowtype;
  observation_id uuid;
  event_id uuid;
  correlation_uuid uuid;
  evidence jsonb;
  provenance_value jsonb;
begin
  select * into work_item from public.work_items
   where organization_id=new.organization_id and id=new.work_item_id;
  if not found then raise exception 'NATIVE_WORK_EVENT_WORK_ITEM_NOT_FOUND'; end if;
  if new.correlation_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    correlation_uuid:=new.correlation_id::uuid;
  else correlation_uuid:=null; end if;

  evidence:=jsonb_build_object(
    'workItemId',work_item.id,'workType',work_item.work_type,'title',work_item.title,
    'priority',work_item.priority,'status',new.new_status,'previousStatus',new.previous_status,
    'assignedActorId',new.new_assigned_actor_id,'previousAssignedActorId',new.previous_assigned_actor_id,
    'reason',new.reason,'historyEventType',new.event_type,'historyMetadata',coalesce(new.metadata,'{}'::jsonb)
  );
  provenance_value:=jsonb_build_object(
    'kind','native_work_item_history','source_table','work_item_history',
    'work_item_history_id',new.id,'work_item_id',work_item.id,'actor_id',new.actor_id
  );

  insert into public.observations(
    organization_id,actor_id,source,observation_type,observed_at,customer_id,site_id,asset_id,value,provenance,correlation_id
  ) values(
    new.organization_id,new.actor_id,'enerlectra_workspace',new.event_type,new.occurred_at,
    work_item.customer_id,work_item.site_id,work_item.asset_id,evidence,provenance_value,correlation_uuid
  ) returning id into observation_id;

  insert into public.events(
    organization_id,actor_id,event_type,occurred_at,source,customer_id,site_id,asset_id,
    source_observation_id,payload,provenance,correlation_id
  ) values(
    new.organization_id,new.actor_id,new.event_type,new.occurred_at,'enerlectra_workspace',
    work_item.customer_id,work_item.site_id,work_item.asset_id,observation_id,evidence,
    provenance_value||jsonb_build_object('observation_id',observation_id),correlation_uuid
  ) returning id into event_id;

  perform public.enqueue_native_work_event_awareness(
    new.organization_id,event_id,observation_id,new.id,work_item.id,new.event_type,correlation_uuid
  );
  return new;
end;
$$;

drop trigger if exists work_item_history_project_native_event on public.work_item_history;
create trigger work_item_history_project_native_event
after insert on public.work_item_history
for each row execute function public.project_native_work_item_history_event();

revoke all on function public.enqueue_native_work_event_awareness(uuid,uuid,uuid,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.enqueue_native_work_event_awareness(uuid,uuid,uuid,uuid,uuid,text,uuid) to service_role;
revoke all on function public.project_native_work_item_history_event() from public,anon,authenticated;
revoke all on function public.bind_agent_trigger_run_creator() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_run_creator() to service_role;
revoke all on function public.bind_agent_trigger_operating_context() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_operating_context() to service_role;
