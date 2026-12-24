-- 128: cover BYOT sync-run foreign keys for indexed tenant-scoped joins and deletes.
create index if not exists integration_record_observations_org_sync_run_idx
  on public.integration_record_observations (organization_id, sync_run_id);

create index if not exists integration_sync_cursors_org_last_successful_run_idx
  on public.integration_sync_cursors (organization_id, last_successful_run_id)
  where last_successful_run_id is not null;
