-- 212: scheduled, in-app delivery of saved portfolio reports.
-- An organisation admin can schedule an ACTIVE saved report to run on an
-- interval. Each due run produces one delivery notification per eligible
-- recipient (members with work.read), deduplicated per run. Delivery is
-- in-app only: external channels need connected providers and are not
-- attempted here.

create table public.portfolio_report_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  report_id uuid not null references public.portfolio_report_definitions(id) on delete cascade,
  created_by_actor_id uuid not null,
  interval_seconds integer not null check (interval_seconds between 60 and 2592000),
  starts_at timestamptz not null,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  ends_at timestamptz,
  max_occurrences integer not null default 100 check (max_occurrences between 1 and 10000),
  occurrence_count integer not null default 0 check (occurrence_count >= 0),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id)
);

create index portfolio_report_schedules_due_idx
  on public.portfolio_report_schedules (organization_id, enabled, next_run_at);

alter table public.portfolio_report_schedules enable row level security;
alter table public.portfolio_report_schedules force row level security;
revoke all on public.portfolio_report_schedules from public, anon, authenticated;
grant select, insert, update on public.portfolio_report_schedules to service_role;
create policy portfolio_report_schedules_service_role
  on public.portfolio_report_schedules for all to service_role
  using (true) with check (true);

create table public.portfolio_report_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  schedule_id uuid not null references public.portfolio_report_schedules(id) on delete cascade,
  report_id uuid not null references public.portfolio_report_definitions(id) on delete cascade,
  recipient_actor_id uuid not null,
  notification_type text not null default 'PORTFOLIO_REPORT_DELIVERED' check (notification_type = 'PORTFOLIO_REPORT_DELIVERED'),
  title text not null check (length(btrim(title)) between 1 and 160),
  body text not null check (length(btrim(body)) between 1 and 1000),
  run_generated_at timestamptz not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (organization_id, id),
  unique (organization_id, schedule_id, recipient_actor_id, run_generated_at),
  foreign key (organization_id, recipient_actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

create index portfolio_report_deliveries_recipient_idx
  on public.portfolio_report_deliveries (organization_id, recipient_actor_id, created_at desc);
create index portfolio_report_deliveries_schedule_idx
  on public.portfolio_report_deliveries (organization_id, schedule_id);

alter table public.portfolio_report_deliveries enable row level security;
alter table public.portfolio_report_deliveries force row level security;
revoke all on public.portfolio_report_deliveries from public, anon, authenticated;
grant select, insert, update on public.portfolio_report_deliveries to service_role;
create policy portfolio_report_deliveries_service_role
  on public.portfolio_report_deliveries for all to service_role
  using (true) with check (true);

alter table public.actor_notification_preferences
  drop constraint actor_notification_preferences_notification_type_check,
  add constraint actor_notification_preferences_notification_type_check check(notification_type in (
    'TRUSTED_EVENT_REVIEW_STARTED','SCHEDULED_OPERATIONAL_REVIEW_STARTED',
    'ELLIE_APPROVAL_REQUIRED','ELLIE_REVIEW_COMPLETED','ELLIE_REVIEW_FAILED',
    'ELLIE_REVIEW_RECOVERY_REQUIRED','VERIFIED_OPERATIONAL_OUTCOME','CONTRACT_ACTION_DUE',
    'WARRANTY_EXPIRY','EQUIPMENT_ALERT','PORTFOLIO_REPORT_DELIVERED'));

create schema if not exists private;
grant usage on schema private to service_role;

-- Due, enabled schedules that still have occurrences left and have not ended.
create or replace function public.due_portfolio_report_schedules(p_limit integer, p_now timestamptz default pg_catalog.now())
returns table(
  id uuid,
  organization_id uuid,
  report_id uuid,
  interval_seconds integer,
  next_run_at timestamptz
)
language sql stable security invoker set search_path='' as $$
  select s.id, s.organization_id, s.report_id, s.interval_seconds, s.next_run_at
  from public.portfolio_report_schedules s
  join public.organizations o on o.id = s.organization_id and o.status = 'ACTIVE'
  join public.organization_capabilities cap on cap.organization_id = s.organization_id
    and cap.capability_key = 'PORTFOLIO_REPORTING' and cap.status = 'ENABLED'
  where s.enabled = true
    and s.next_run_at <= p_now
    and s.occurrence_count < s.max_occurrences
    and (s.ends_at is null or s.ends_at > p_now)
  order by s.next_run_at, s.organization_id, s.id
  limit p_limit;
$$;
revoke all on function public.due_portfolio_report_schedules(integer, timestamptz) from public, anon, authenticated;
grant execute on function public.due_portfolio_report_schedules(integer, timestamptz) to service_role;

-- Eligible delivery recipients for an organisation: active members whose
-- roles grant work.read, with every permission key they hold.
create or replace function private.portfolio_report_recipients(p_organization_id uuid)
returns table(recipient_actor_id uuid, permission_key text)
language sql stable security invoker set search_path='' as $$
  select distinct m.actor_id as recipient_actor_id, permission.key as permission_key
  from public.memberships m
  join public.actors a on a.id = m.actor_id and a.status = 'ACTIVE'
  join public.membership_roles mr on mr.membership_id = m.id
  join public.role_permissions rp on rp.role_id = mr.role_id
  join public.permissions permission on permission.id = rp.permission_id
  where m.organization_id = p_organization_id and m.status = 'ACTIVE'
    and exists (
      select 1 from public.membership_roles mr2
      join public.role_permissions rp2 on rp2.role_id = mr2.role_id
      join public.permissions p2 on p2.id = rp2.permission_id
      where mr2.membership_id = m.id and p2.key = 'work.read'
    );
$$;
revoke all on function private.portfolio_report_recipients(uuid) from public, anon, authenticated;
grant execute on function private.portfolio_report_recipients(uuid) to service_role;

-- Advance a schedule after a run, but only if another worker has not
-- already advanced it (optimistic concurrency on next_run_at).
create or replace function public.complete_portfolio_report_schedule(
  p_organization_id uuid,
  p_schedule_id uuid,
  p_expected_next_run_at timestamptz,
  p_ran_at timestamptz,
  p_interval_seconds integer
)
returns boolean language plpgsql security invoker set search_path='' as $$
declare advanced boolean;
begin
  update public.portfolio_report_schedules s
  set next_run_at = p_expected_next_run_at + (p_interval_seconds || ' seconds')::interval,
      occurrence_count = s.occurrence_count + 1,
      last_run_at = p_ran_at,
      updated_at = p_ran_at
  where s.id = p_schedule_id
    and s.organization_id = p_organization_id
    and s.enabled = true
    and s.next_run_at = p_expected_next_run_at
    and s.occurrence_count < s.max_occurrences
    and (s.ends_at is null or s.ends_at > p_ran_at);
  get diagnostics advanced = row_count;
  return advanced > 0;
end;
$$;
revoke all on function public.complete_portfolio_report_schedule(uuid, uuid, timestamptz, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.complete_portfolio_report_schedule(uuid, uuid, timestamptz, timestamptz, integer) to service_role;

notify pgrst, 'reload schema';
