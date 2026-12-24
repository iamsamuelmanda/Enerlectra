-- 162: align existing communication projection schemas with manual entries and retained history.
alter table public.communication_contacts alter column connection_id drop not null;
alter table public.communication_contacts drop constraint if exists communication_contacts_organization_id_connection_id_fkey;
alter table public.communication_contacts
  add constraint communication_contacts_organization_id_connection_id_fkey
  foreign key (organization_id,connection_id)
  references public.integration_connections(organization_id,id)
  on delete set null (connection_id);

alter table public.communication_messages alter column connection_id drop not null;
alter table public.communication_messages add column if not exists idempotency_key text;
alter table public.communication_messages drop constraint if exists communication_messages_organization_id_connection_id_fkey;
alter table public.communication_messages
  add constraint communication_messages_organization_id_connection_id_fkey
  foreign key (organization_id,connection_id)
  references public.integration_connections(organization_id,id)
  on delete set null (connection_id);

create unique index if not exists communication_contacts_manual_identity_idx
  on public.communication_contacts(organization_id,channel,external_contact_id)
  where connection_id is null;
create unique index if not exists communication_messages_org_idempotency_idx
  on public.communication_messages(organization_id,idempotency_key)
  where idempotency_key is not null;
create index if not exists communication_messages_org_timeline_idx
  on public.communication_messages(organization_id,occurred_at desc,id desc);
create index if not exists communication_messages_contact_timeline_idx
  on public.communication_messages(organization_id,contact_id,occurred_at desc,id desc)
  where contact_id is not null;
