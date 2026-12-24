-- 089: index the cancellation actor tenant foreign key.
create index if not exists agent_runs_cancellation_actor_tenant_idx
  on public.agent_runs (organization_id, cancellation_requested_by_actor_id)
  where cancellation_requested_by_actor_id is not null;
