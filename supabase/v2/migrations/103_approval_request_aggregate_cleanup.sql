-- 103: approval requests are tenant-owned dependants of their action, run and step.
-- A disposable tenant is removed through its organization aggregate root. All
-- three references must cascade so FK enforcement does not make cleanup order
-- dependent on which sibling cascade PostgreSQL visits first.
ALTER TABLE public.agent_approval_requests
  DROP CONSTRAINT IF EXISTS agent_approvals_action_tenant_fk;
ALTER TABLE public.agent_approval_requests
  ADD CONSTRAINT agent_approvals_action_tenant_fk
  FOREIGN KEY (organization_id, action_id)
  REFERENCES public.actions(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_approval_requests
  DROP CONSTRAINT IF EXISTS agent_approvals_step_tenant_fk;
ALTER TABLE public.agent_approval_requests
  ADD CONSTRAINT agent_approvals_step_tenant_fk
  FOREIGN KEY (organization_id, agent_step_id)
  REFERENCES public.agent_steps(organization_id, id)
  ON DELETE CASCADE;
