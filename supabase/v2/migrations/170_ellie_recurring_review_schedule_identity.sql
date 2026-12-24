-- 170: enforce one canonical recurring Ellie review schedule per organisation.
-- This gives the authenticated monitoring endpoint a stable idempotent identity.
create unique index if not exists agent_schedule_ellie_continuous_review_org_uidx
  on public.agent_schedule_trigger_rules (organization_id, agent_key)
  where objective = 'Ellie continuous organisational operations review';
