create or replace function public.enqueue_workspace_event_awareness(
  p_organization_id uuid,p_event_id uuid,p_observation_id uuid,p_source text,
  p_source_record_type text,p_source_record_id uuid,p_work_item_id uuid,
  p_action_id uuid,p_correlation_id uuid,p_signal_key text default null
) returns integer language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  rule public.agent_event_trigger_rules%rowtype;
  event_row public.events%rowtype;
  plan_step jsonb;
  step_index integer;
  run_id uuid;
  dedupe_key text;
  run_input jsonb;
  count_created integer:=0;
  approval_seen boolean:=false;
begin
  select * into event_row from public.events where organization_id=p_organization_id and id=p_event_id;
  if not found or event_row.source_observation_id is distinct from p_observation_id then
    raise exception 'WORKSPACE_EVENT_EVIDENCE_LINK_REQUIRED';
  end if;
  if coalesce(p_source_record_type,'') !~ '^[a-z][a-z0-9_]{1,79}$' or p_source_record_id is null then
    raise exception 'WORKSPACE_EVENT_SOURCE_IDENTITY_REQUIRED';
  end if;
  run_input:=jsonb_build_object('source',p_source,'eventId',p_event_id,'observationId',p_observation_id,
    'sourceRecordType',p_source_record_type,'sourceRecordId',p_source_record_id,
    'workItemId',p_work_item_id,'actionId',p_action_id,'signalKey',p_signal_key,
    'provenance',jsonb_build_object('source',p_source,'source_record_type',p_source_record_type,
      'source_record_id',p_source_record_id,'work_item_id',p_work_item_id,'action_id',p_action_id));
  for rule in
    select r.* from public.agent_event_trigger_rules r
     where r.organization_id=p_organization_id and r.enabled and r.connector_key is null
       and (r.event_type=event_row.event_type or (
         r.event_type='*' and not exists (
           select 1 from public.agent_event_trigger_rules exact_rule
            where exact_rule.organization_id=p_organization_id and exact_rule.enabled
              and exact_rule.connector_key is null and exact_rule.event_type=event_row.event_type
         )
       ))
     order by r.id
  loop
    dedupe_key:='native-event:'||p_source_record_id::text||':'||rule.id::text;
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,correlation_id,causation_id,input)
    values(p_organization_id,rule.agent_key,rule.objective,'QUEUED',dedupe_key,p_correlation_id,p_event_id,run_input)
    returning id into run_id;
    if jsonb_typeof(rule.plan)<>'array' or jsonb_array_length(rule.plan) not between 1 and 30 then
      raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID';
    end if;
    step_index:=0;
    approval_seen:=false;
    for plan_step in select value from jsonb_array_elements(rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in
          ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL','EXECUTE_ACTION')
        or (plan_step->>'step_type'='EXECUTE_ACTION' and not approval_seen)
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;
      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(p_organization_id,run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5));
      if plan_step->>'step_type'='REQUEST_APPROVAL' then approval_seen:=true; end if;
      step_index:=step_index+1;
    end loop;

    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(p_organization_id,run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('eventId',p_event_id,'observationId',p_observation_id,
        'sourceRecordType',p_source_record_type,'sourceRecordId',p_source_record_id,
        'workItemId',p_work_item_id,'actionId',p_action_id,'signalKey',p_signal_key,'triggerRuleId',rule.id));
    count_created:=count_created+1;
  end loop;
  return count_created;
end;
$$;


create or replace function public.materialize_due_operational_signals(p_limit integer default 50)
returns integer language plpgsql security definer set search_path=pg_catalog,public
as $$
declare
  item public.work_items%rowtype;
  occurrence_id uuid; observation_id uuid; event_id uuid;
  signal_key text; correlation_uuid uuid; evidence jsonb; provenance_value jsonb;
  created_count integer:=0; now_value timestamptz:=clock_timestamp();
begin
  if p_limit is null or p_limit<1 or p_limit>500 then raise exception 'OPERATIONAL_SIGNAL_LIMIT_INVALID'; end if;
  for item in
    select w.* from public.work_items w
      join public.organizations o on o.id=w.organization_id and o.status='ACTIVE'
     where w.status in ('OPEN','ASSIGNED','IN_PROGRESS') and w.due_at is not null and w.due_at<=now_value
       and not exists (
         select 1 from public.operational_signal_occurrences occurrence
          where occurrence.organization_id=w.organization_id
            and occurrence.signal_key='work-item-overdue:'||w.id::text||':'||
              to_char(w.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
       )
     order by w.due_at,w.id for update of w skip locked limit p_limit
  loop
    occurrence_id:=gen_random_uuid(); observation_id:=gen_random_uuid(); event_id:=gen_random_uuid();
    signal_key:='work-item-overdue:'||item.id::text||':'||
      to_char(item.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    if coalesce(item.correlation_id,'') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      correlation_uuid:=item.correlation_id::uuid;
    else correlation_uuid:=null; end if;
    evidence:=jsonb_build_object('signalType','WORK_ITEM_DEADLINE_OVERDUE','signalKey',signal_key,
      'workItemId',item.id,'workType',item.work_type,'title',item.title,'status',item.status,
      'priority',item.priority,'assignedActorId',item.assigned_actor_id,'dueAt',item.due_at,
      'detectedAt',now_value,'customerId',item.customer_id,'siteId',item.site_id,'assetId',item.asset_id);
    provenance_value:=jsonb_build_object('kind','derived_operational_signal','source_table','operational_signal_occurrences',
      'source_record_type','operational_signal_occurrences','source_record_id',occurrence_id,
      'signal_key',signal_key,'work_item_id',item.id,'signal_type','WORK_ITEM_DEADLINE_OVERDUE');
    insert into public.observations(id,organization_id,actor_id,source,observation_type,observed_at,
      customer_id,site_id,asset_id,value,provenance,correlation_id)
    values(observation_id,item.organization_id,null,'enerlectra_derived','WORK_ITEM_DEADLINE_OVERDUE',
      now_value,item.customer_id,item.site_id,item.asset_id,evidence,provenance_value,correlation_uuid);
    insert into public.events(id,organization_id,actor_id,event_type,occurred_at,source,
      customer_id,site_id,asset_id,source_observation_id,payload,provenance,correlation_id)
    values(event_id,item.organization_id,null,'WORK_ITEM_DEADLINE_OVERDUE',now_value,'enerlectra_derived',
      item.customer_id,item.site_id,item.asset_id,observation_id,evidence,
      provenance_value||jsonb_build_object('observation_id',observation_id),correlation_uuid);
    insert into public.operational_signal_occurrences(id,organization_id,work_item_id,signal_type,
      signal_key,source_due_at,observed_at,observation_id,event_id)
    values(occurrence_id,item.organization_id,item.id,'WORK_ITEM_DEADLINE_OVERDUE',
      signal_key,item.due_at,now_value,observation_id,event_id);
    perform public.enqueue_workspace_event_awareness(item.organization_id,event_id,observation_id,
      'derived_signal','operational_signal_occurrences',occurrence_id,item.id,null,correlation_uuid,signal_key);
    created_count:=created_count+1;
  end loop;
  return created_count;
end;
$$;

revoke all on function public.enqueue_workspace_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.enqueue_workspace_event_awareness(uuid,uuid,uuid,text,text,uuid,uuid,uuid,uuid,text) to service_role;
revoke all on function public.materialize_due_operational_signals(integer) from public,anon,authenticated;
grant execute on function public.materialize_due_operational_signals(integer) to service_role;
