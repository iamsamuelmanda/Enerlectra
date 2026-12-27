-- Preserve an attempt before a connected app can change anything. An uncertain
-- provider response is not a failure that may be retried as a new write.
alter table public.connected_app_tool_runs drop constraint connected_app_tool_runs_status_check;
alter table public.connected_app_tool_runs add constraint connected_app_tool_runs_status_check
  check(status in ('PENDING','SUCCEEDED','FAILED','UNKNOWN'));
alter table public.connected_app_tool_runs add column request_id uuid;
alter table public.connected_app_tool_runs add column input_fingerprint text;
alter table public.connected_app_tool_runs add constraint connected_app_tool_write_identity
  check((request_id is null and input_fingerprint is null and status in ('SUCCEEDED','FAILED')) or
  (request_id is not null and input_fingerprint is not null and input_fingerprint ~ '^[0-9a-f]{64}$' and run_by='PERSON'));
create unique index connected_app_tool_write_request_idx on public.connected_app_tool_runs(organization_id,app_id,request_id) where request_id is not null;
-- Existing grants, RLS, provider transport, and read-only Ellie tool access are unchanged.
