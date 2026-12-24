-- 097: defer agent-to-membership tenant foreign keys until the tenant aggregate is purged.
-- Organization deletion cascades through memberships and agent runtime rows.
-- These references must remain restrictive for standalone membership deletion,
-- but be checked at transaction end so the complete tenant cascade can finish.

alter table public.agent_runs
  alter constraint agent_runs_requester_tenant_fk
  deferrable initially deferred,
  alter constraint agent_runs_cancellation_actor_tenant_fk
  deferrable initially deferred;

alter table public.agent_approval_requests
  alter constraint agent_approvals_requester_tenant_fk
  deferrable initially deferred,
  alter constraint agent_approvals_decider_tenant_fk
  deferrable initially deferred;

alter table public.agent_event_trigger_rules
  alter constraint agent_event_trigger_creator_tenant_fk
  deferrable initially deferred;

alter table public.agent_schedule_trigger_rules
  alter constraint agent_schedule_trigger_creator_tenant_fk
  deferrable initially deferred;
