-- 161: tenant-owned, channel-neutral communication projection.
-- Provider inbox/source records remain the immutable ingestion boundary; this
-- projection supplies one governed conversation history across channels.
-- connection_id is nullable so manually recorded interactions survive provider
-- revocation/deletion without inventing a fake external connector.

create table if not exists public.communication_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid,
  channel text not null check (length(btrim(channel)) between 1 and 40),
  external_contact_id text not null check (length(btrim(external_contact_id)) between 1 and 255),
  customer_id uuid,
  display_name text,
  verification_status text not null default 'UNMATCHED'
    check (verification_status in ('UNMATCHED','PENDING','VERIFIED','REJECTED')),
  verified_by_actor_id uuid,
  verified_at timestamptz,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (connection_id,channel,external_contact_id),
  foreign key (organization_id,connection_id)
    references public.integration_connections(organization_id,id) on delete set null (connection_id),
  foreign key (organization_id,customer_id)
    references public.customers(organization_id,id) on delete restrict,
  foreign key (organization_id,verified_by_actor_id)
    references public.memberships(organization_id,actor_id) deferrable initially deferred,
  check (
    (verification_status = 'VERIFIED' and customer_id is not null and verified_by_actor_id is not null and verified_at is not null)
    or verification_status <> 'VERIFIED'
  )
);
create index if not exists communication_contacts_org_customer_idx
  on public.communication_contacts(organization_id,customer_id) where customer_id is not null;
create unique index if not exists communication_contacts_manual_identity_idx
  on public.communication_contacts(organization_id,channel,external_contact_id) where connection_id is null;

create table if not exists public.communication_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid,
  contact_id uuid,
  channel text not null check (length(btrim(channel)) between 1 and 40),
  direction text not null check (direction in ('INBOUND','OUTBOUND')),
  provider_message_id text,
  idempotency_key text,
  message_type text not null check (length(btrim(message_type)) between 1 and 60),
  text_body text,
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object'),
  delivery_status text not null default 'RECEIVED'
    check (delivery_status in ('RECEIVED','QUEUED','SENT','DELIVERED','READ','FAILED','UNKNOWN')),
  occurred_at timestamptz not null,
  correlation_id uuid,
  provenance jsonb not null default '{}'::jsonb check (jsonb_typeof(provenance) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (connection_id,provider_message_id),
  foreign key (organization_id,connection_id)
    references public.integration_connections(organization_id,id) on delete set null (connection_id),
  foreign key (organization_id,contact_id)
    references public.communication_contacts(organization_id,id) on delete set null (contact_id),
  check (idempotency_key is null or length(btrim(idempotency_key)) between 1 and 200)
);
create unique index if not exists communication_messages_org_idempotency_idx
  on public.communication_messages(organization_id,idempotency_key) where idempotency_key is not null;
create index if not exists communication_messages_org_timeline_idx
  on public.communication_messages(organization_id,occurred_at desc,id desc);
create index if not exists communication_messages_contact_timeline_idx
  on public.communication_messages(organization_id,contact_id,occurred_at desc,id desc) where contact_id is not null;
create index if not exists communication_messages_connection_status_idx
  on public.communication_messages(connection_id,delivery_status,occurred_at desc);
create index if not exists communication_messages_org_connection_fk_idx
  on public.communication_messages(organization_id,connection_id);

alter table public.communication_contacts enable row level security;
alter table public.communication_messages enable row level security;
drop policy if exists communication_contacts_service_only on public.communication_contacts;
drop policy if exists communication_messages_service_only on public.communication_messages;
create policy communication_contacts_service_only on public.communication_contacts
  for all to service_role using (true) with check (true);
create policy communication_messages_service_only on public.communication_messages
  for all to service_role using (true) with check (true);
revoke all on public.communication_contacts from anon,public,authenticated;
revoke all on public.communication_messages from anon,public,authenticated;
grant all on public.communication_contacts to service_role;
grant all on public.communication_messages to service_role;
