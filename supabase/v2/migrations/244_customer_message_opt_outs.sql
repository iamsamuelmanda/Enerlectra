-- 244: customers who asked not to receive business-initiated messages.
-- Collections and warranty notices check this before every SMS or WhatsApp send.
-- A row means "do not send on this channel" (ALL covers every channel). Removing
-- the opt-out is recorded by setting withdrawn_at, so the history stays auditable.

create table if not exists public.customer_message_opt_outs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null,
  channel text not null check (channel in ('SMS','WHATSAPP','ALL')),
  reason text check (reason is null or length(btrim(reason)) between 1 and 500),
  recorded_by_actor_id uuid not null,
  recorded_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  withdrawn_by_actor_id uuid,
  unique (organization_id,id),
  foreign key (organization_id,customer_id)
    references public.customers(organization_id,id) on delete cascade,
  check ((withdrawn_at is null) = (withdrawn_by_actor_id is null))
);
create unique index if not exists customer_message_opt_outs_active_idx
  on public.customer_message_opt_outs(organization_id,customer_id,channel) where withdrawn_at is null;

alter table public.customer_message_opt_outs enable row level security;
alter table public.customer_message_opt_outs force row level security;
drop policy if exists customer_message_opt_outs_service_only on public.customer_message_opt_outs;
create policy customer_message_opt_outs_service_only on public.customer_message_opt_outs
  for all to service_role using (true) with check (true);
revoke all on public.customer_message_opt_outs from anon,public,authenticated;
grant all on public.customer_message_opt_outs to service_role;

-- A different request key must not bypass an unfinished outbound attempt.
create unique index if not exists communication_messages_unresolved_notice_idx
  on public.communication_messages (
    organization_id, channel, (provenance->>'notice_purpose'), (provenance->>'notice_source_id')
  )
  where direction = 'OUTBOUND' and provenance->>'source' = 'ENERLECTRA_CUSTOMER_NOTICE'
    and delivery_status in ('QUEUED','UNKNOWN');
