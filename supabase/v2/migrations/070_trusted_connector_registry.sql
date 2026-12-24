-- 070: trusted connector identities bind verified credentials to one tenant.
-- Only a SHA-256 digest of a high-entropy bearer credential is stored; never the credential itself.

create table public.integration_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connector_key text not null check (length(btrim(connector_key)) between 1 and 100),
  provider_key text not null check (length(btrim(provider_key)) between 1 and 100),
  auth_method text not null default 'BEARER_SHA256' check (auth_method = 'BEARER_SHA256'),
  credential_digest text not null unique check (credential_digest ~ '^[a-f0-9]{64}$'),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','SUSPENDED','REVOKED')),
  configuration jsonb not null default '{}'::jsonb check (jsonb_typeof(configuration) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, connector_key),
  unique (organization_id, id)
);

create index integration_connections_org_status_idx
  on public.integration_connections (organization_id, status);
create index integration_connections_provider_idx
  on public.integration_connections (provider_key, status);

alter table public.integration_connections enable row level security;
alter table public.integration_connections force row level security;
create policy integration_connections_service_only
  on public.integration_connections for all to service_role
  using (true) with check (true);

revoke all on public.integration_connections from anon, authenticated;
grant all on public.integration_connections to service_role;
