-- 115: durable, tenant-scoped Ellie notifications from trusted event and schedule runs.
-- Notifications are generated transactionally by the same database transitions that
-- materialize and advance the durable agent run. External payloads cannot author them.

create table public.organization_notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  notification_type text not null check (notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED',
    'SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED',
    'ELLIE_REVIEW_COMPLETED',
    'ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED'
  )),
  title text not null check (length(btrim(title)) between 1 and 180),
  body text not null check (length(btrim(body)) between 1 and 1000),
  source_event_id uuid,
  agent_run_id uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, agent_run_id, notification_type),
  foreign key (organization_id, source_event_id)
    references public.events(organization_id, id) on delete cascade,
  foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete cascade
);

create index organization_notifications_org_created_idx
  on public.organization_notifications(organization_id, created_at desc, id desc);

create table public.organization_notification_reads (
  organization_id uuid not null,
  notification_id uuid not null,
  actor_id uuid not null,
  read_at timestamptz not null default now(),
  primary key (organization_id, notification_id, actor_id),
  foreign key (organization_id, notification_id)
    references public.organization_notifications(organization_id, id) on delete cascade,
  foreign key (organization_id, actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

alter table public.organization_notifications enable row level security;
alter table public.organization_notifications force row level security;
alter table public.organization_notification_reads enable row level security;
alter table public.organization_notification_reads force row level security;

create policy organization_notifications_service_only
  on public.organization_notifications for all to service_role
  using (true) with check (true);
create policy organization_notification_reads_service_only
  on public.organization_notification_reads for all to service_role
  using (true) with check (true);

revoke all on public.organization_notifications, public.organization_notification_reads from public, anon, authenticated;
grant all on public.organization_notifications, public.organization_notification_reads to service_role;

create or replace function public.create_ellie_run_notification()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  event_row public.events%rowtype;
  schedule_id uuid;
  schedule_row public.agent_schedule_trigger_rules%rowtype;
begin
  if new.idempotency_key like 'integration-event:%:%' then
    if new.causation_id is null then return new; end if;
    select * into event_row
      from public.events
     where organization_id = new.organization_id
       and id = new.causation_id;
    if not found then return new; end if;

    insert into public.organization_notifications (
      organization_id, notification_type, title, body, source_event_id, agent_run_id
    ) values (
      new.organization_id,
      'TRUSTED_EVENT_REVIEW_STARTED',
      'Ellie received a trusted operational event',
      left('A trusted ' || event_row.event_type || ' event from ' || event_row.source ||
        ' was recorded. Ellie started the configured review: ' || new.objective, 1000),
      event_row.id,
      new.id
    )
    on conflict (organization_id, agent_run_id, notification_type) do nothing;
    return new;
  end if;

  if new.idempotency_key like 'schedule:%:%' then
    if split_part(new.idempotency_key, ':', 2) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      return new;
    end if;
    schedule_id := split_part(new.idempotency_key, ':', 2)::uuid;
    select * into schedule_row
      from public.agent_schedule_trigger_rules
     where organization_id = new.organization_id
       and id = schedule_id;
    if not found then return new; end if;

    insert into public.organization_notifications (
      organization_id, notification_type, title, body, agent_run_id
    ) values (
      new.organization_id,
      'SCHEDULED_OPERATIONAL_REVIEW_STARTED',
      'Ellie started a scheduled operational review',
      left('The scheduled review is running: ' || new.objective, 1000),
      new.id
    )
    on conflict (organization_id, agent_run_id, notification_type) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists agent_run_ellie_notification on public.agent_runs;
create trigger agent_run_ellie_notification
after insert on public.agent_runs
for each row execute function public.create_ellie_run_notification();

revoke all on function public.create_ellie_run_notification() from public, anon, authenticated;
grant execute on function public.create_ellie_run_notification() to service_role;

-- A separate notification records meaningful run outcomes without overwriting
-- the immutable "started" fact or presenting a plan as an execution receipt.
create or replace function public.create_ellie_run_state_notification()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  event_row public.events%rowtype;
  schedule_id uuid;
  schedule_row public.agent_schedule_trigger_rules%rowtype;
  source_event uuid := null;
  notification_type text;
  notification_title text;
  notification_body text;
begin
  if old.status is not distinct from new.status
     or new.status not in ('WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'RECOVERY_REQUIRED') then
    return new;
  end if;

  if new.idempotency_key like 'integration-event:%:%' then
    if new.causation_id is null then return new; end if;
    select * into event_row
      from public.events
     where organization_id = new.organization_id
       and id = new.causation_id;
    if not found then return new; end if;
    source_event := event_row.id;
  elsif new.idempotency_key like 'schedule:%:%' then
    if split_part(new.idempotency_key, ':', 2) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
      return new;
    end if;
    schedule_id := split_part(new.idempotency_key, ':', 2)::uuid;
    select * into schedule_row
      from public.agent_schedule_trigger_rules
     where organization_id = new.organization_id
       and id = schedule_id;
    if not found then return new; end if;
  else
    return new;
  end if;

  if new.status = 'WAITING_APPROVAL' then
    notification_type := 'ELLIE_APPROVAL_REQUIRED';
    notification_title := 'Ellie needs an approval decision';
    notification_body := 'Ellie completed its review and is waiting for an authorized decision: ' || new.objective;
  elsif new.status = 'SUCCEEDED' then
    notification_type := 'ELLIE_REVIEW_COMPLETED';
    notification_title := 'Ellie completed an operational review';
    notification_body := 'The configured review finished. Check the run record and supporting evidence: ' || new.objective;
  elsif new.status = 'RECOVERY_REQUIRED' then
    notification_type := 'ELLIE_REVIEW_RECOVERY_REQUIRED';
    notification_title := 'Ellie execution needs reconciliation';
    notification_body := 'The run has an uncertain or incomplete execution outcome. Reconcile its action and receipt before retrying: ' || new.objective;
  else
    notification_type := 'ELLIE_REVIEW_FAILED';
    notification_title := 'Ellie could not complete an operational review';
    notification_body := 'The configured review stopped with a recorded failure (' ||
      coalesce(new.error_code, 'UNKNOWN') || '): ' || new.objective;
  end if;

  insert into public.organization_notifications (
    organization_id, notification_type, title, body, source_event_id, agent_run_id
  ) values (
    new.organization_id,
    notification_type,
    notification_title,
    left(notification_body, 1000),
    source_event,
    new.id
  )
  on conflict (organization_id, agent_run_id, notification_type) do nothing;
  return new;
end;
$$;

drop trigger if exists agent_run_ellie_state_notification on public.agent_runs;
create trigger agent_run_ellie_state_notification
after update of status on public.agent_runs
for each row execute function public.create_ellie_run_state_notification();

revoke all on function public.create_ellie_run_state_notification() from public, anon, authenticated;
grant execute on function public.create_ellie_run_state_notification() to service_role;
