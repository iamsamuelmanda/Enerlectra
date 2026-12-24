-- 235: Let a business disconnect a connected tool.
--
-- Disconnecting sets status and sync_status to REVOKED, but sync_status only
-- allowed PENDING, PENDING_AUTH, CONNECTED, SYNCING, HEALTHY, DEGRADED, ERROR and
-- RECOVERING, so every disconnect failed with INTEGRATION_CONNECTION_UPDATE_FAILED
-- (found 14 Dec 2026 when revoking two TEST connections in production).

alter table public.integration_connections
 drop constraint if exists integration_connections_sync_status_check,
 add constraint integration_connections_sync_status_check
  check (sync_status = any (array['PENDING','PENDING_AUTH','CONNECTED','SYNCING','HEALTHY','DEGRADED','ERROR','RECOVERING','REVOKED']));
