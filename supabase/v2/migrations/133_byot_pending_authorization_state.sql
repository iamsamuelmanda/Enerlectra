-- BYOT OAuth authorization must be represented separately from a connected provider.
-- A connection row can exist before consent, but no provider capability is usable
-- until the callback validates the state, exchanges the code and stores credentials.
alter table public.integration_connections
  drop constraint if exists integration_connections_sync_status_check;

alter table public.integration_connections
  add constraint integration_connections_sync_status_check
    check (sync_status in (
      'PENDING',
      'PENDING_AUTH',
      'CONNECTED',
      'SYNCING',
      'HEALTHY',
      'DEGRADED',
      'ERROR',
      'RECOVERING'
    ));

comment on column public.integration_connections.sync_status is
  'Provider authorization and synchronization lifecycle. PENDING_AUTH means provider consent is outstanding; it is not a usable connection. Webhook receipt is tracked separately by last_event_at.';
