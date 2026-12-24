-- 117: durable in-app notifications derived only from independently verified Ellie execution receipts.
-- Version 117 is the next contiguous migration after the current mainline sequence (001-116).
-- A successful action receipt alone is not enough to notify as a verified outcome.
-- The notification is created atomically when an authorized verifier links the receipt.

create table public.ellie_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  notification_type text not null check (notification_type = 'VERIFIED_OPERATIONAL_OUTCOME'),
  title text not null check (length(btrim(title)) between 1 and 160),
  body text not null check (length(btrim(body)) between 1 and 1000),
  source_event_id text,
  event_id uuid,
  agent_run_id uuid not null,
  receipt_id uuid not null,
  verification_id uuid not null,
  delivery_channel text not null default 'IN_APP' check (delivery_channel = 'IN_APP'),
  delivery_status text not null default 'AVAILABLE' check (delivery_status = 'AVAILABLE'),
  deduplication_key text not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, deduplication_key),
  unique (organization_id, verification_id),
  foreign key (organization_id, agent_run_id)
    references public.agent_runs(organization_id, id) on delete restrict,
  foreign key (organization_id, receipt_id)
    references public.agent_execution_receipts(organization_id, id) on delete restrict,
  foreign key (organization_id, verification_id)
    references public.verifications(organization_id, id) on delete restrict
);

create index ellie_notification_outbox_org_created_idx
  on public.ellie_notification_outbox(organization_id, created_at desc);

create table public.ellie_notification_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  notification_id uuid not null,
  actor_id uuid not null,
  read_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, notification_id, actor_id),
  foreign key (organization_id, notification_id)
    references public.ellie_notification_outbox(organization_id, id) on delete cascade,
  foreign key (organization_id, actor_id)
    references public.memberships(organization_id, actor_id) on delete cascade
);

create index ellie_notification_receipts_actor_idx
  on public.ellie_notification_receipts(organization_id, actor_id, notification_id);

alter table public.ellie_notification_outbox enable row level security;
alter table public.ellie_notification_outbox force row level security;
create policy ellie_notification_outbox_service_only
  on public.ellie_notification_outbox for all to service_role
  using (true) with check (true);
revoke all on public.ellie_notification_outbox from public, anon, authenticated;
grant all on public.ellie_notification_outbox to service_role;

alter table public.ellie_notification_receipts enable row level security;
alter table public.ellie_notification_receipts force row level security;
create policy ellie_notification_receipts_service_only
  on public.ellie_notification_receipts for all to service_role
  using (true) with check (true);
revoke all on public.ellie_notification_receipts from public, anon, authenticated;
grant all on public.ellie_notification_receipts to service_role;

create or replace function public.enqueue_ellie_verified_outcome_notification()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  receipt public.agent_execution_receipts%rowtype;
  verification public.verifications%rowtype;
  run_input jsonb;
  run_agent_key text;
  result_summary text;
  event_id_value uuid;
begin
  select * into receipt
    from public.agent_execution_receipts
   where organization_id = new.organization_id
     and id = new.receipt_id;
  if not found or receipt.receipt_type <> 'SYSTEM_ACTION_SUCCEEDED' then
    return new;
  end if;

  select input, agent_key into run_input, run_agent_key
    from public.agent_runs
   where organization_id = new.organization_id
     and id = receipt.agent_run_id;

  if run_input is null or run_agent_key <> 'ellie' then
    return new;
  end if;

  select * into verification
    from public.verifications
   where organization_id = new.organization_id
     and id = new.verification_id;
  if not found or verification.status <> 'VERIFIED'
     or verification.action_id is distinct from receipt.action_id then
    return new;
  end if;

  if coalesce(run_input->>'eventId','') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    event_id_value := (run_input->>'eventId')::uuid;
  end if;

  result_summary := nullif(btrim(receipt.evidence->>'result_summary'), '');
  insert into public.ellie_notification_outbox (
    organization_id, notification_type, title, body, source_event_id,
    event_id, agent_run_id, receipt_id, verification_id, deduplication_key
  ) values (
    new.organization_id,
    'VERIFIED_OPERATIONAL_OUTCOME',
    'Ellie outcome independently verified',
    left(coalesce(result_summary, 'An operational action has a successful execution receipt and independent verification.'), 1000),
    nullif(run_input->>'sourceEventId',''),
    event_id_value,
    receipt.agent_run_id,
    receipt.id,
    verification.id,
    'verified-receipt:' || receipt.id::text
  )
  on conflict (organization_id, deduplication_key) do nothing;

  return new;
end;
$$;

drop trigger if exists ellie_verified_outcome_notification on public.agent_execution_receipt_verifications;
create trigger ellie_verified_outcome_notification
  after insert on public.agent_execution_receipt_verifications
  for each row execute function public.enqueue_ellie_verified_outcome_notification();

revoke all on function public.enqueue_ellie_verified_outcome_notification() from public, anon, authenticated;
grant execute on function public.enqueue_ellie_verified_outcome_notification() to service_role;
