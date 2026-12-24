-- 169: index tenant-scoped Ellie initiative foreign keys.
create index if not exists ellie_initiatives_assignee_fk_idx
  on public.ellie_initiatives (organization_id, assigned_actor_id)
  where assigned_actor_id is not null;
create index if not exists ellie_initiatives_created_run_fk_idx
  on public.ellie_initiatives (organization_id, created_by_agent_run_id)
  where created_by_agent_run_id is not null;
create index if not exists ellie_initiatives_last_run_fk_idx
  on public.ellie_initiatives (organization_id, last_detected_by_agent_run_id)
  where last_detected_by_agent_run_id is not null;
