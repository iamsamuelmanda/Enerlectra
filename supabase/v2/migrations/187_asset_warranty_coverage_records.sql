-- Reusable, tenant-owned warranty coverage records for registered equipment.
create table public.asset_warranty_coverages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  asset_id uuid not null,
  policy_reference text not null check (length(btrim(policy_reference)) between 1 and 160),
  coverage_type text not null check (length(btrim(coverage_type)) between 1 and 100),
  starts_on date not null,
  ends_on date not null check (ends_on >= starts_on),
  evidence_reference text not null check (length(btrim(evidence_reference)) between 1 and 300),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','VOID')),
  created_by_actor_id uuid not null references public.actors(id) on delete restrict,
  last_actor_id uuid not null references public.actors(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id,id),
  unique (organization_id,asset_id,policy_reference),
  foreign key (organization_id) references public.organizations(id) on delete cascade,
  foreign key (organization_id,asset_id) references public.assets(organization_id,id) on delete cascade
);

create index asset_warranty_coverages_expiry_idx
  on public.asset_warranty_coverages (organization_id,ends_on) where status='ACTIVE';
create index asset_warranty_coverages_asset_idx
  on public.asset_warranty_coverages (organization_id,asset_id,ends_on);
create trigger asset_warranty_coverages_set_updated_at
  before update on public.asset_warranty_coverages
  for each row execute function public.set_updated_at();

alter table public.asset_warranty_coverages enable row level security;
alter table public.asset_warranty_coverages force row level security;
create policy service_role_all on public.asset_warranty_coverages
  for all to service_role using (true) with check (true);
revoke all on public.asset_warranty_coverages from public,anon,authenticated;
grant select,insert,update,delete on public.asset_warranty_coverages to service_role;
