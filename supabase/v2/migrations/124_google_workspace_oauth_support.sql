-- Extend connection auth modes for OAuth-backed providers.
alter table public.integration_connections
  drop constraint if exists integration_connections_auth_method_check;
alter table public.integration_connections
  add constraint integration_connections_auth_method_check
    check (auth_method in ('BEARER_SHA256', 'MANUAL_IMPORT', 'OAUTH2'));
