-- 119: durable BYOT synchronisation, source observations, identity links and reconciliation.
-- All records are tenant-bound to the trusted connection. Service-role only; user access is through
-- authenticated, permission-checked application APIs. No external execution authority is implied.

create table if not exists public.integration_sync_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null,
  run_kind text not null check (run_kind in ('INITIAL','INCREMENTAL','IMPORT','WEBHOOK_REPLAY','RECONCILIATION')),
  status text not null default 'QUEUED' check (status in ('QUEUED','RUNNING','SUCCEEDED','PARTIAL','FAILED','CANCELLED')),
  started_at timestamptz,
  completed_at timestamptz,
  records_seen integer not null default 0 check (records_seen >= 0),
  records_created integer not null default 0 check (records_created >= 0),
  records_updated integer not null default 0 check (records_updated >= 0),
  records_unchanged integer not null default 0 check (records_unchanged >= 0),
  records_conflicted integer not null default 0 check (records_conflicted >= 0),
  error_code text,
  retry_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, connection_id)
    references public.integration_connections(organization_id, id) on delete cascade,
  unique (organization_id, id)
);
create index if not exists integration_sync_runs_connection_created_idx
  on public.integration_sync_runs (organization_id, connection_id, created_at desc);

create table if not exists public.integration_sync_cursors (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  resource_key text not null check (length(btrim(resource_key)) between 1 and 120),
  cursor_value text,
  watermark_at timestamptz,
  last_successful_run_id uuid,
  updated_at timestamptz not null default now(),
  foreign key (organization_id, connection_id)
    references public.integration_connections(organization_id, id) on delete cascade,
  foreign key (organization_id, last_successful_run_id)
    references public.integration_sync_runs(organization_id, id),
  unique (organization_id, connection_id, resource_key)
);

create table if not exists public.integration_source_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  resource_key text not null check (length(btrim(resource_key)) between 1 and 120),
  external_record_id text not null check (length(btrim(external_record_id)) between 1 and 300),
  entity_type text not null check (entity_type in ('CUSTOMER','SITE','ASSET','INSTALLATION','TRANSACTION','ACTIVITY','UNKNOWN')),
  source_uri text,
  source_created_at timestamptz,
  source_updated_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  current_payload_hash text not null check (current_payload_hash ~ '^[a-f0-9]{64}$'),
  current_normalized jsonb not null default '{}'::jsonb check (jsonb_typeof(current_normalized) = 'object'),
  adapter_key text not null,
  adapter_version text not null,
  transformation_version text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, connection_id)
    references public.integration_connections(organization_id, id) on delete cascade,
  unique (organization_id, id),
  unique (organization_id, connection_id, resource_key, external_record_id)
);
create index if not exists integration_source_records_org_entity_idx
  on public.integration_source_records (organization_id, entity_type, last_seen_at desc);

create table if not exists public.integration_record_observations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  source_record_id uuid not null,
  sync_run_id uuid,
  observed_at timestamptz not null default now(),
  source_updated_at timestamptz,
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  raw_payload jsonb not null check (jsonb_typeof(raw_payload) = 'object'),
  normalized_payload jsonb not null check (jsonb_typeof(normalized_payload) = 'object'),
  field_provenance jsonb not null default '{}'::jsonb check (jsonb_typeof(field_provenance) = 'object'),
  adapter_version text not null,
  transformation_version text not null,
  foreign key (organization_id, source_record_id)
    references public.integration_source_records(organization_id, id) on delete cascade,
  foreign key (organization_id, sync_run_id)
    references public.integration_sync_runs(organization_id, id)
);
create index if not exists integration_record_observations_record_time_idx
  on public.integration_record_observations (organization_id, source_record_id, observed_at desc);

create table if not exists public.integration_identity_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  source_record_id uuid not null,
  canonical_entity_type text not null check (canonical_entity_type in ('CUSTOMER','SITE','ASSET','INSTALLATION','TRANSACTION','ACTIVITY')),
  canonical_entity_id uuid not null,
  match_method text not null check (match_method in ('EXTERNAL_ID','VERIFIED_EMAIL','VERIFIED_PHONE','COMPOSITE','MANUAL')),
  confidence numeric(5,4) not null check (confidence >= 0 and confidence <= 1),
  status text not null default 'REVIEW' check (status in ('PROPOSED','REVIEW','CONFIRMED','REJECTED','SUPERSEDED')),
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  decided_by_actor_id uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, source_record_id)
    references public.integration_source_records(organization_id, id) on delete cascade,
  unique (organization_id, source_record_id, canonical_entity_type, canonical_entity_id)
);
create index if not exists integration_identity_links_canonical_idx
  on public.integration_identity_links (organization_id, canonical_entity_type, canonical_entity_id, status);

create table if not exists public.integration_reconciliation_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_record_id uuid not null,
  canonical_entity_type text,
  canonical_entity_id uuid,
  conflict_key text not null check (length(btrim(conflict_key)) between 1 and 160),
  conflict_kind text not null check (conflict_kind in ('IDENTITY_AMBIGUITY','FIELD_VALUE_MISMATCH','STALE_SOURCE','INVALID_RELATIONSHIP','MAPPING_REQUIRED')),
  source_value jsonb,
  canonical_value jsonb,
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  status text not null default 'OPEN' check (status in ('OPEN','IN_REVIEW','RESOLVED','DISMISSED')),
  resolution jsonb,
  resolved_by_actor_id uuid,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, source_record_id)
    references public.integration_source_records(organization_id, id) on delete cascade,
  unique (organization_id, id)
);
create index if not exists integration_reconciliation_open_idx
  on public.integration_reconciliation_cases (organization_id, status, created_at desc);
create unique index if not exists integration_reconciliation_open_source_key_uidx
  on public.integration_reconciliation_cases (organization_id, source_record_id, conflict_key)
  where status in ('OPEN','IN_REVIEW');

-- These tables contain imported business data and are never directly exposed to anon/authenticated.
do $$
declare t text;
begin
  foreach t in array array[
    'integration_sync_runs','integration_sync_cursors','integration_source_records',
    'integration_record_observations','integration_identity_links','integration_reconciliation_cases'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_only', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_only', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

comment on table public.integration_source_records is
  'Stable external record identity and latest normalized projection. Never use this as a canonical customer/site/asset without an identity link.';
comment on table public.integration_record_observations is
  'Append-only snapshots preserving source payload, normalized payload, field provenance, and adapter/transformation versions.';
comment on table public.integration_identity_links is
  'Tenant-scoped proposed or confirmed link from one external source record to a canonical Enerlectra entity. Ambiguous matches require review.';
comment on table public.integration_reconciliation_cases is
  'Durable human-review queue for identity ambiguity, field conflicts, stale data, invalid relationships, and mapping exceptions.';
