-- 117: administrator-visible lifecycle metadata for trusted external connections.
-- Credentials remain digest-only and the table remains inaccessible to client roles.
alter table public.integration_connections
  add column if not exists display_name text not null default 'External system',
  add column if not exists data_categories text[] not null default '{}',
  add column if not exists field_mappings jsonb not null default '{}'::jsonb,
  add column if not exists access_scopes jsonb not null default '{"read":false,"proposed_write":false,"execute":false}'::jsonb,
  add column if not exists sync_status text not null default 'PENDING',
  add column if not exists last_sync_at timestamptz,
  add column if not exists last_event_at timestamptz,
  add column if not exists last_error_code text;

alter table public.integration_connections
  drop constraint if exists integration_connections_sync_status_check;
alter table public.integration_connections
  add constraint integration_connections_sync_status_check
    check (sync_status in ('PENDING','CONNECTED','SYNCING','HEALTHY','DEGRADED','ERROR','RECOVERING'));

alter table public.integration_connections
  drop constraint if exists integration_connections_display_name_length;
alter table public.integration_connections
  add constraint integration_connections_display_name_length
    check (length(btrim(display_name)) between 1 and 120);

alter table public.integration_connections
  drop constraint if exists integration_connections_access_scopes_object;
alter table public.integration_connections
  add constraint integration_connections_access_scopes_object
    check (
      jsonb_typeof(access_scopes) = 'object'
      and access_scopes->>'execute' is distinct from 'true'
      and coalesce((access_scopes->>'read')::boolean, false) in (true, false)
      and coalesce((access_scopes->>'proposed_write')::boolean, false) in (true, false)
    );

alter table public.integration_connections
  drop constraint if exists integration_connections_field_mappings_object;
alter table public.integration_connections
  add constraint integration_connections_field_mappings_object
    check (jsonb_typeof(field_mappings) = 'object');

comment on column public.integration_connections.access_scopes is
  'Connection data scopes only. This configuration never grants actor permissions or authorizes external execution.';
comment on column public.integration_connections.credential_digest is
  'SHA-256 digest of a high-entropy connector credential. Plaintext is returned only at creation/rotation.';
comment on column public.integration_connections.sync_status is
  'Provider synchronisation lifecycle. Webhook receipt is tracked separately by last_event_at and is not a successful sync.';
