-- 213: link agreement actions (deliverables) to maintenance service plans.
-- Each link is unique per contract, action and plan so a deliverable can be
-- tied to the recurring service plan that fulfils it. Work-item links for
-- the same actions already exist in contract_action_work_links; this table
-- covers the service-plan side of deliverable tracking.

create table public.contract_action_plan_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  contract_id uuid not null references public.contracts(id) on delete cascade,
  action_id text not null check (length(btrim(action_id)) between 1 and 64),
  plan_id uuid not null references public.maintenance_plans(id) on delete cascade,
  created_by_actor_id uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, contract_id, action_id, plan_id)
);

create index contract_action_plan_links_contract_idx
  on public.contract_action_plan_links (organization_id, contract_id, action_id);

alter table public.contract_action_plan_links enable row level security;
alter table public.contract_action_plan_links force row level security;
revoke all on public.contract_action_plan_links from public, anon, authenticated;
grant select, insert, delete on public.contract_action_plan_links to service_role;
create policy contract_action_plan_links_service_role
  on public.contract_action_plan_links for all to service_role
  using (true) with check (true);

notify pgrst, 'reload schema';
