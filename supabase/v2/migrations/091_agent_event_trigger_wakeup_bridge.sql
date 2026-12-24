-- 091: atomically fan out trusted integration events into preconfigured durable agent runs.
-- Trigger rules are provisioned by trusted operators only; external payloads never define plans or tools.

create table public.agent_event_trigger_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connector_key text check (connector_key is null or length(btrim(connector_key)) between 1 and 100),
  event_type text not null check (length(btrim(event_type)) between 1 and 150),
  agent_key text not null check (length(btrim(agent_key)) between 1 and 100),
  objective text not null check (length(btrim(objective)) between 1 and 2000),
  plan jsonb not null check (
    jsonb_typeof(plan) = 'array'
    and jsonb_array_length(plan) between 1 and 30
  ),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);

create index agent_event_trigger_rules_match_idx
  on public.agent_event_trigger_rules (organization_id, event_type, connector_key)
  where enabled;

alter table public.agent_event_trigger_rules enable row level security;
alter table public.agent_event_trigger_rules force row level security;
create policy agent_event_trigger_rules_service_only
  on public.agent_event_trigger_rules for all to service_role
  using (true) with check (true);
revoke all on public.agent_event_trigger_rules from public, anon, authenticated;
grant all on public.agent_event_trigger_rules to service_role;

create or replace function public.project_integration_event(
  p_event_id uuid,
  p_lease_token uuid
)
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
  select *
    into inbox
    from public.integration_event_inbox
   where id = p_event_id
     and status = 'PROCESSING'
     and lease_token = p_lease_token
     and lease_expires_at > now()
   for update;

  if not found then
    return;
  end if;

  insert into public.observations (
    organization_id, source, observation_type, observed_at,
    value, provenance, correlation_id
  ) values (
    inbox.organization_id, inbox.connector_key, inbox.event_type,
    inbox.occurred_at, inbox.payload,
    inbox.provenance || jsonb_build_object(
      'connector_key', inbox.connector_key,
      'source_event_id', inbox.source_event_id,
      'inbox_event_id', inbox.id
    ),
    inbox.correlation_id
  )
  returning id into new_observation_id;

  insert into public.events (
    organization_id, event_type, occurred_at, source,
    source_observation_id, payload, provenance, correlation_id
  ) values (
    inbox.organization_id, inbox.event_type, inbox.occurred_at,
    inbox.connector_key, new_observation_id, inbox.payload,
    inbox.provenance || jsonb_build_object(
      'connector_key', inbox.connector_key,
      'source_event_id', inbox.source_event_id,
      'inbox_event_id', inbox.id
    ),
    inbox.correlation_id
  )
  returning id into new_event_id;

  run_input := jsonb_build_object(
    'source', 'integration_event',
    'inboxEventId', inbox.id,
    'eventId', new_event_id,
    'observationId', new_observation_id,
    'eventType', inbox.event_type,
    'connectorKey', inbox.connector_key,
    'sourceEventId', inbox.source_event_id,
    'payload', inbox.payload,
    'provenance', inbox.provenance
  );

  for trigger_rule in
    select rule.*
      from public.agent_event_trigger_rules as rule
     where rule.organization_id = inbox.organization_id
       and rule.enabled
       and rule.event_type = inbox.event_type
       and (rule.connector_key is null or rule.connector_key = inbox.connector_key)
     order by rule.id
  loop
    insert into public.agent_runs (
      organization_id, agent_key, objective, status, idempotency_key,
      correlation_id, causation_id, input
    ) values (
      inbox.organization_id,
      trigger_rule.agent_key,
      trigger_rule.objective,
      'QUEUED',
      'integration-event:' || inbox.id::text || ':' || trigger_rule.id::text,
      inbox.correlation_id,
      new_event_id,
      run_input
    )
    returning id into new_run_id;

    step_index := 0;
    for plan_step in select value from jsonb_array_elements(trigger_rule.plan)
    loop
      if jsonb_typeof(plan_step) <> 'object'
         or coalesce(plan_step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
         or coalesce(plan_step->>'step_type','') not in ('REQUEST_APPROVAL','EXECUTE_ACTION')
         or jsonb_typeof(coalesce(plan_step->'input','{}'::jsonb)) <> 'object'
         or coalesce((plan_step->>'sequence_number')::integer, -1) <> step_index
         or coalesce((plan_step->>'max_attempts')::integer, 5) not between 1 and 20
      then
        raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID';
      end if;

      insert into public.agent_steps (
        organization_id, agent_run_id, step_key, sequence_number,
        step_type, input, max_attempts
      ) values (
        inbox.organization_id, new_run_id, plan_step->>'step_key',
        step_index, plan_step->>'step_type',
        coalesce(plan_step->'input','{}'::jsonb),
        coalesce((plan_step->>'max_attempts')::integer, 5)
      );
      step_index := step_index + 1;
    end loop;

    dedupe_key := 'event-trigger:' || inbox.id::text || ':' || trigger_rule.id::text;
    insert into public.agent_wakeups (
      organization_id, agent_run_id, wakeup_type, deduplication_key, payload
    ) values (
      inbox.organization_id, new_run_id, 'RUN_READY', dedupe_key,
      jsonb_build_object(
        'inboxEventId', inbox.id,
        'eventId', new_event_id,
        'observationId', new_observation_id,
        'triggerRuleId', trigger_rule.id
      )
    );
  end loop;

  update public.integration_event_inbox
     set status = 'PROCESSED',
         processed_at = now(),
         lease_token = null,
         lease_expires_at = null,
         next_attempt_at = null,
         last_error_code = null,
         updated_at = now()
   where id = inbox.id;

  return query select new_observation_id, new_event_id;
end;
$$;

revoke all on function public.project_integration_event(uuid, uuid) from public, anon, authenticated;
grant execute on function public.project_integration_event(uuid, uuid) to service_role;
