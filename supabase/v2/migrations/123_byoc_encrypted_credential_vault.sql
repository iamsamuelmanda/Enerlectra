-- 121: encrypted provider credentials are isolated from display/configuration metadata.
alter table public.integration_connections
  add column if not exists credential_ciphertext text;

comment on column public.integration_connections.credential_ciphertext is
  'AES-256-GCM envelope encrypted with BYOC_CREDENTIAL_ENCRYPTION_KEY. Never returned to clients or logged.';
