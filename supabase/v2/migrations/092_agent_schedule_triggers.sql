-- 092: bounded, durable interval schedules for preconfigured Ellie plans.
-- A scheduler invocation materializes at most one due occurrence per rule. It is
-- safe to run concurrently: row locks and the unique occurrence key prevent duplicates.

create table public.agent_schedule_trigger_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_key text not null default 'ellie' check (agent_key = 'ellie'),
  objective text not null check (length(btrim(objective)) between 1 and 2000),
  interval_seconds integer not null check (interval_seconds between 60 and 2592000),
  starts_at timestamptz not null,
  next_run_at timestamptz not null,
  ends_at timestamptz,
  max_occurrences integer not null default 100 check (max_occurrences between 1 and 10000),
  occurrence_count integer not null default 0 check (occurrence_count between 0 and max_occurrences),
  plan jsonb not null check (jsonb_typeof(plan) = 'array' and jsonb_array_length(plan) between 1 and 10),
  enabled boolean not null default true,
  created_by_actor_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (ends_at is null or ends_at > starts_at),
  check (next_run_at >= starts_at)
);

create index agent_schedule_trigger_due_idx
  on public.agent_schedule_trigger_rules(next_run_at, id)
  where enabled;

create table public.agent_schedule_occurrences (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  schedule_rule_id uuid not null,
  occurrence_number integer not null check (occurrence_number > 0),
  scheduled_for timestamptz not null,
  agent_run_id uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (schedule_rule_id, occurrence_number),
  unique (agent_run_id),
  foreign key (organization_id, schedule_rule_id)
    references public.agent_schedule_trigger_rules(organization_id, id) on delete cascade,
  foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade
);

alter table public.agent_schedule_trigger_rules enable row level security;
alter table public.agent_schedule_trigger_rules force row level security;
create policy agent_schedule_trigger_rules_service_only
  on public.agent_schedule_trigger_rules for all to service_role
  using (true) with check (true);
revoke all on public.agent_schedule_trigger_rules from public, anon, authenticated;
grant all on public.agent_schedule_trigger_rules to service_role;

alter table public.agent_schedule_occurrences enable row level security;
alter table public.agent_schedule_occurrences force row level security;
create policy agent_schedule_occurrences_service_only
  on public.agent_schedule_occurrences for all to service_role
  using (true) with check (true);
revoke all on public.agent_schedule_occurrences from public, anon, authenticated;
grant all on public.agent_schedule_occurrences to service_role;

-- Occurrence history is evidence: it may be inserted by the materializer but never rewritten or truncated.
create trigger agent_schedule_occurrences_append_only
  before update or delete on public.agent_schedule_occurrences
  for each row execute function public.reject_agent_evidence_mutation();
revoke truncate on public.agent_schedule_occurrences from service_role;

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
  materialized integer := 0;
  now_at timestamptz := clock_timestamp();
  wake_key text;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'AGENT_SCHEDULE_INVALID_BATCH_LIMIT';
  end if;

  for rule in
    select *
      from public.agent_schedule_trigger_rules
     where enabled
       and next_run_at <= now_at
       and (ends_at is null or next_run_at <= ends_at)
       and occurrence_count < max_occurrences
     order by next_run_at, id
     for update skip locked
     limit p_limit
  loop
    occurrence_no := rule.occurrence_count + 1;

    insert into public.agent_runs (
      organization_id, agent_key, objective, status, idempotency_key,
      input, max_attempts
    ) values (
      rule.organization_id, 'ellie', rule.objective, 'QUEUED',
      'schedule:' || rule.id::text || ':' || occurrence_no::text,
      jsonb_build_object(
        'source', 'schedule_trigger',
        'scheduleRuleId', rule.id,
        'occurrenceNumber', occurrence_no,
        'scheduledFor', rule.next_run_at
      ),
      8
    ) returning id into run_id;

    step_index := 0;
    for step in select value from jsonb_array_elements(rule.plan)
    loop
      if jsonb_typeof(step) <> 'object'
         or coalesce(step->>'step_key','') !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$'
         or coalesce(step->>'step_type','') <> 'REQUEST_APPROVAL'
         or jsonb_typeof(coalesce(step->'input','{}'::jsonb)) <> 'object'
         or coalesce((step->>'sequence_number')::integer, -1) <> step_index
         or coalesce((step->>'max_attempts')::integer, 3) not between 1 and 5
      then
        raise exception 'AGENT_SCHEDULE_PLAN_INVALID';
      end if;

      insert into public.agent_steps (
        organization_id, agent_run_id, step_key, sequence_number,
        step_type, input, max_attempts
      ) values (
        rule.organization_id, run_id, step->>'step_key',
        step_index, 'REQUEST_APPROVAL',
        coalesce(step->'input','{}'::jsonb),
        coalesce((step->>'max_attempts')::integer, 3)
      );
      step_index := step_index + 1;
    end loop;

    insert into public.agent_schedule_occurrences (
      organization_id, schedule_rule_id, occurrence_number, scheduled_for, agent_run_id
    ) values (
      rule.organization_id, rule.id, occurrence_no, rule.next_run_at, run_id
    );

    wake_key := 'schedule:' || rule.id::text || ':' || occurrence_no::text;
    insert into public.agent_wakeups (
      organization_id, agent_run_id, wakeup_type, deduplication_key, payload
    ) values (
      rule.organization_id, run_id, 'RUN_READY', wake_key,
      jsonb_build_object('scheduleRuleId', rule.id, 'occurrenceNumber', occurrence_no)
    );

    update public.agent_schedule_trigger_rules
       set occurrence_count = occurrence_no,
           next_run_at = next_run_at + make_interval(secs => interval_seconds),
           enabled = (occurrence_no < max_occurrences)
             and (ends_at is null or next_run_at + make_interval(secs => interval_seconds) <= ends_at),
           updated_at = now_at
     where id = rule.id;

    materialized := materialized + 1;
  end loop;

  return materialized;
end;
$$;

revoke all on function public.materialize_due_agent_schedules(integer) from public, anon, authenticated;
grant execute on function public.materialize_due_agent_schedules(integer) to service_role;
