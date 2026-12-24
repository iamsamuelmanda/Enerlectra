-- 096: bind event/schedule-created runs to the trusted creator and inject
-- the server-resolved operating context into planning steps at persistence time.
-- External event payloads and schedule clients cannot supply this authority.

alter table public.agent_event_trigger_rules
  add column if not exists created_by_actor_id uuid,
  add column if not exists operating_context jsonb not null default '{}'::jsonb;

alter table public.agent_event_trigger_rules
  add constraint agent_event_trigger_creator_tenant_fk
  foreign key (organization_id, created_by_actor_id)
  references public.memberships(organization_id, actor_id);

alter table public.agent_event_trigger_rules
  add constraint agent_event_trigger_operating_context_object_ck
  check (jsonb_typeof(operating_context) = 'object');

alter table public.agent_schedule_trigger_rules
  add column if not exists operating_context jsonb not null default '{}'::jsonb;

alter table public.agent_schedule_trigger_rules
  add constraint agent_schedule_trigger_creator_tenant_fk
  foreign key (organization_id, created_by_actor_id)
  references public.memberships(organization_id, actor_id);

alter table public.agent_schedule_trigger_rules
  add constraint agent_schedule_trigger_operating_context_object_ck
  check (jsonb_typeof(operating_context) = 'object');

-- Old rules did not retain a trusted actor or operating-model snapshot. Disable
-- them rather than inventing an identity or silently authorizing service context.
update public.agent_event_trigger_rules
   set enabled = false, updated_at = now()
 where created_by_actor_id is null or operating_context = '{}'::jsonb;

update public.agent_schedule_trigger_rules
   set enabled = false, updated_at = now()
 where created_by_actor_id is null or operating_context = '{}'::jsonb;

alter table public.agent_event_trigger_rules
  add constraint agent_event_trigger_enabled_creator_ck
  check (not enabled or created_by_actor_id is not null),
  add constraint agent_event_trigger_enabled_context_ck
  check (not enabled or operating_context <> '{}'::jsonb);

alter table public.agent_schedule_trigger_rules
  add constraint agent_schedule_trigger_enabled_creator_ck
  check (not enabled or created_by_actor_id is not null),
  add constraint agent_schedule_trigger_enabled_context_ck
  check (not enabled or operating_context <> '{}'::jsonb);

create or replace function public.bind_agent_trigger_run_creator()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  rule_id uuid;
  creator uuid;
begin
  if new.idempotency_key like 'integration-event:%:%' then
    rule_id := split_part(new.idempotency_key, ':', 3)::uuid;
    select created_by_actor_id into creator
      from public.agent_event_trigger_rules
     where id = rule_id and organization_id = new.organization_id;
  elsif new.idempotency_key like 'schedule:%:%' then
    rule_id := split_part(new.idempotency_key, ':', 2)::uuid;
    select created_by_actor_id into creator
      from public.agent_schedule_trigger_rules
     where id = rule_id and organization_id = new.organization_id;
  else
    return new;
  end if;

  if creator is null then
    raise exception 'AGENT_TRIGGER_CREATOR_REQUIRED';
  end if;
  if new.requested_by_actor_id is not null and new.requested_by_actor_id <> creator then
    raise exception 'AGENT_TRIGGER_CREATOR_MISMATCH';
  end if;
  new.requested_by_actor_id := creator;
  return new;
end;
$$;

drop trigger if exists agent_trigger_run_creator on public.agent_runs;
create trigger agent_trigger_run_creator
before insert on public.agent_runs
for each row execute function public.bind_agent_trigger_run_creator();

create or replace function public.bind_agent_trigger_operating_context()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  run_key text;
  rule_id uuid;
  context_snapshot jsonb;
begin
  if new.step_type <> 'PLAN_OPERATIONAL_RESPONSE' then
    return new;
  end if;

  select idempotency_key into run_key
    from public.agent_runs
   where id = new.agent_run_id
     and organization_id = new.organization_id;

  if run_key like 'integration-event:%:%' then
    rule_id := split_part(run_key, ':', 3)::uuid;
    select operating_context into context_snapshot
      from public.agent_event_trigger_rules
     where id = rule_id and organization_id = new.organization_id and enabled;
  elsif run_key like 'schedule:%:%' then
    rule_id := split_part(run_key, ':', 2)::uuid;
    select operating_context into context_snapshot
      from public.agent_schedule_trigger_rules
     where id = rule_id and organization_id = new.organization_id and enabled;
  end if;

  if context_snapshot is null or context_snapshot = '{}'::jsonb then
    raise exception 'AGENT_TRIGGER_OPERATING_CONTEXT_REQUIRED';
  end if;

  new.input := jsonb_set(coalesce(new.input, '{}'::jsonb), '{operatingContext}', context_snapshot, true);
  return new;
end;
$$;

drop trigger if exists agent_trigger_step_operating_context on public.agent_steps;
create trigger agent_trigger_step_operating_context
before insert on public.agent_steps
for each row execute function public.bind_agent_trigger_operating_context();

-- Extend only the fixed server-side materializers' step allowlists. They still
-- validate sequence, key, object input and bounded retry count before inserting.
create or replace function public.project_integration_event(p_event_id uuid, p_lease_token uuid)
returns table(observation_id uuid, event_id uuid)
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  inbox public.integration_event_inbox%rowtype;
  trigger_rule public.agent_event_trigger_rules%rowtype;
  plan_step jsonb;
  step_index integer;
  new_observation_id uuid;
  new_event_id uuid;
  new_run_id uuid;
  run_input jsonb;
  dedupe_key text;
begin
  select * into inbox from public.integration_event_inbox
   where id=p_event_id and status='PROCESSING' and lease_token=p_lease_token and lease_expires_at>now()
   for update;
  if not found then return; end if;

  insert into public.observations(organization_id,source,observation_type,observed_at,value,provenance,correlation_id)
  values(inbox.organization_id,inbox.connector_key,inbox.event_type,inbox.occurred_at,inbox.payload,
    inbox.provenance||jsonb_build_object('connector_key',inbox.connector_key,'source_event_id',inbox.source_event_id,'inbox_event_id',inbox.id),
    inbox.correlation_id) returning id into new_observation_id;

  insert into public.events(organization_id,event_type,occurred_at,source,source_observation_id,payload,provenance,correlation_id)
  values(inbox.organization_id,inbox.event_type,inbox.occurred_at,inbox.connector_key,new_observation_id,inbox.payload,
    inbox.provenance||jsonb_build_object('connector_key',inbox.connector_key,'source_event_id',inbox.source_event_id,'inbox_event_id',inbox.id),
    inbox.correlation_id) returning id into new_event_id;

  run_input:=jsonb_build_object('source','integration_event','inboxEventId',inbox.id,'eventId',new_event_id,
    'observationId',new_observation_id,'eventType',inbox.event_type,'connectorKey',inbox.connector_key,
    'sourceEventId',inbox.source_event_id,'payload',inbox.payload,'provenance',inbox.provenance);

  for trigger_rule in
    select rule.* from public.agent_event_trigger_rules rule
     where rule.organization_id=inbox.organization_id and rule.enabled
       and rule.event_type=inbox.event_type
       and (rule.connector_key is null or rule.connector_key=inbox.connector_key)
     order by rule.id
  loop
    insert into public.agent_runs(organization_id,agent_key,objective,status,idempotency_key,correlation_id,causation_id,input)
    values(inbox.organization_id,trigger_rule.agent_key,trigger_rule.objective,'QUEUED',
      'integration-event:'||inbox.id::text||':'||trigger_rule.id::text,inbox.correlation_id,new_event_id,run_input)
    returning id into new_run_id;

    step_index:=0;
    for plan_step in select value from jsonb_array_elements(trigger_rule.plan)
    loop
      if jsonb_typeof(plan_step)<>'object'
        or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
        or coalesce(plan_step->>'step_type','') not in ('OBSERVE_OPERATIONAL_STATE','ANALYZE_OPERATIONAL_STATE','PLAN_OPERATIONAL_RESPONSE','REQUEST_APPROVAL')
        or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb))<>'object'
        or coalesce((plan_step->>'sequence_number')::integer,-1)<>step_index
        or coalesce((plan_step->>'max_attempts')::integer,5) not between 1 and 20
      then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

      insert into public.agent_steps(organization_id,agent_run_id,step_key,sequence_number,step_type,input,max_attempts)
      values(inbox.organization_id,new_run_id,plan_step->>'step_key',step_index,plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),coalesce((plan_step->>'max_attempts')::integer,5));
      step_index:=step_index+1;
    end loop;
    if step_index <> 4 then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'; end if;

    dedupe_key:='event-trigger:'||inbox.id::text||':'||trigger_rule.id::text;
    insert into public.agent_wakeups(organization_id,agent_run_id,wakeup_type,deduplication_key,payload)
    values(inbox.organization_id,new_run_id,'RUN_READY',dedupe_key,
      jsonb_build_object('inboxEventId',inbox.id,'eventId',new_event_id,'observationId',new_observation_id,'triggerRuleId',trigger_rule.id));
  end loop;

  update public.integration_event_inbox set status='PROCESSED',processed_at=now(),lease_token=null,
    lease_expires_at=null,next_attempt_at=null,last_error_code=null,updated_at=now()
   where id=inbox.id;
  return query select new_observation_id,new_event_id;
end;
$$;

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

revoke all on function public.bind_agent_trigger_run_creator() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_run_creator() to service_role;
revoke all on function public.bind_agent_trigger_operating_context() from public,anon,authenticated;
grant execute on function public.bind_agent_trigger_operating_context() to service_role;
revoke all on function public.project_integration_event(uuid,uuid) from public,anon,authenticated;
grant execute on function public.project_integration_event(uuid,uuid) to service_role;
revoke all on function public.materialize_due_agent_schedules(integer) from public,anon,authenticated;
grant execute on function public.materialize_due_agent_schedules(integer) to service_role;

