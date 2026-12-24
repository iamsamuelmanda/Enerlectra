-- 072: cover tenant-scoped foreign keys introduced by the durable agent runtime.
create index agent_runs_requester_tenant_idx
  on public.agent_runs (organization_id, requested_by_actor_id)
  where requested_by_actor_id is not null;

create index agent_wakeups_run_tenant_idx
  on public.agent_wakeups (organization_id, agent_run_id);

create index agent_approval_requests_run_tenant_idx
  on public.agent_approval_requests (organization_id, agent_run_id);
create index agent_approval_requests_step_tenant_idx
  on public.agent_approval_requests (organization_id, agent_step_id)
  where agent_step_id is not null;
create index agent_approval_requests_action_tenant_idx
  on public.agent_approval_requests (organization_id, action_id)
  where action_id is not null;
create index agent_approval_requests_requester_tenant_idx
  on public.agent_approval_requests (organization_id, requested_by_actor_id)
  where requested_by_actor_id is not null;
create index agent_approval_requests_decider_tenant_idx
  on public.agent_approval_requests (organization_id, decision_actor_id)
  where decision_actor_id is not null;

create index agent_execution_receipts_step_tenant_idx
  on public.agent_execution_receipts (organization_id, agent_step_id)
  where agent_step_id is not null;
create index agent_execution_receipts_action_tenant_idx
  on public.agent_execution_receipts (organization_id, action_id);
