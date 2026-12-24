-- 120: allow credential-free, tenant-scoped Excel imports and record their run kind.
-- Existing webhook credentials remain digest-only; NULL is reserved for manual-import connections.
alter table public.integration_connections
  alter column credential_digest drop not null;

alter table public.integration_connections
  drop constraint if exists integration_connections_auth_method_check;
alter table public.integration_connections
  add constraint integration_connections_auth_method_check
    check (auth_method in ('BEARER_SHA256', 'MANUAL_IMPORT'));

alter table public.integration_sync_runs
  drop constraint if exists integration_sync_runs_run_kind_check;
alter table public.integration_sync_runs
  add constraint integration_sync_runs_run_kind_check
    check (run_kind in ('INITIAL','INCREMENTAL','WEBHOOK_REPLAY','RECONCILIATION','IMPORT'));

comment on column public.integration_connections.credential_digest is
  'SHA-256 digest for credential-based connectors; NULL only for credential-free manual-import connectors.';
