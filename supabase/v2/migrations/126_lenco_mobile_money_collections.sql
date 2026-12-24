-- Durable tenant-scoped records for Lenco Zambia mobile-money collections.
create table if not exists public.integration_mobile_money_collections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  connection_id uuid not null,
  reference text not null check (length(btrim(reference)) between 1 and 100),
  provider_reference text,
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'ZMW' check (currency = 'ZMW'),
  phone text not null,
  operator text not null check (operator in ('mtn','airtel','zamtel')),
  status text not null default 'pending' check (status in ('pending','successful','failed','pay-offline')),
  failure_reason text,
  provider_payload jsonb not null default '{}'::jsonb check (jsonb_typeof(provider_payload) = 'object'),
  initiated_at timestamptz not null default now(),
  completed_at timestamptz,
  last_reconciled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, connection_id)
    references public.integration_connections(organization_id, id) on delete cascade,
  unique (organization_id, connection_id, reference)
);
create unique index if not exists integration_mobile_money_provider_ref_idx
  on public.integration_mobile_money_collections(connection_id, provider_reference)
  where provider_reference is not null;
create index if not exists integration_mobile_money_status_idx
  on public.integration_mobile_money_collections(organization_id, status, initiated_at desc);
alter table public.integration_mobile_money_collections enable row level security;
alter table public.integration_mobile_money_collections force row level security;
drop policy if exists integration_mobile_money_collections_service_only on public.integration_mobile_money_collections;
create policy integration_mobile_money_collections_service_only
  on public.integration_mobile_money_collections for all to service_role using (true) with check (true);
revoke all on public.integration_mobile_money_collections from anon, authenticated;
grant all on public.integration_mobile_money_collections to service_role;

alter table public.integration_connections
  drop constraint if exists integration_connections_auth_method_check;
alter table public.integration_connections
  add constraint integration_connections_auth_method_check
    check (auth_method in ('BEARER_SHA256', 'MANUAL_IMPORT', 'OAUTH2', 'API_KEY'));
