-- 067: tenant-scoped durable inbox for normalized external business signals.
-- Connector-neutral primitive; it does not encode a particular energy business model.
-- Only trusted server adapters may access the inbox.

create table public.integration_event_inbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connector_key text not null check (length(btrim(connector_key)) between 1 and 100),
  source_event_id text not null check (length(btrim(source_event_id)) between 1 and 200),
  event_type text not null check (length(btrim(event_type)) between 1 and 150),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  correlation_id uuid,
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  provenance jsonb not null default '{}'::jsonb check (jsonb_typeof(provenance) = 'object'),
  status text not null default 'RECEIVED'
    check (status in ('RECEIVED','PROCESSING','PROCESSED','RETRY','DEAD_LETTER')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  processed_at timestamptz,
  last_error_code text check (last_error_code is null or length(last_error_code) <= 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, connector_key, source_event_id),
  unique (organization_id, id),
  check ((status = 'PROCESSING' and lease_token is not null and lease_expires_at is not null)
      or (status <> 'PROCESSING' and lease_token is null and lease_expires_at is null)),
  check ((status = 'PROCESSED' and processed_at is not null)
      or (status <> 'PROCESSED' and processed_at is null))
);

create index integration_event_inbox_ready_idx
  on public.integration_event_inbox (status, next_attempt_at, received_at)
  where status in ('RECEIVED','RETRY');
create index integration_event_inbox_org_time_idx
  on public.integration_event_inbox (organization_id, received_at desc);
create index integration_event_inbox_lease_idx
  on public.integration_event_inbox (lease_expires_at)
  where status = 'PROCESSING';

alter table public.integration_event_inbox enable row level security;
alter table public.integration_event_inbox force row level security;

create policy integration_event_inbox_service_only
  on public.integration_event_inbox
  for all to service_role
  using (true)
  with check (true);

revoke all on public.integration_event_inbox from anon, authenticated;
grant all on public.integration_event_inbox to service_role;
