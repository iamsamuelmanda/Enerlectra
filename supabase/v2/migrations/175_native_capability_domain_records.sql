-- Separate tenant-owned records for the thirteen native capabilities other than Collections (migration 174).
create table if not exists public.customer_relationship_operations (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, operation_type text not null, customer_id uuid,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.site_inspections (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, site_id uuid not null, inspection_type text not null,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.installation_orders (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid, site_id uuid,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.commissioning_runs (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, site_id uuid not null, installation_order_id uuid,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.warranty_claims (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid, site_id uuid, asset_id uuid, defect_description text not null,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.maintenance_plans (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, site_id uuid not null, asset_id uuid, maintenance_type text not null, recurrence jsonb not null default '{}'::jsonb,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.field_service_orders (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid, site_id uuid not null, asset_id uuid, assigned_to uuid, scheduled_start timestamptz, scheduled_end timestamptz,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.payment_reconciliation_cases (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, provider_key text, provider_transaction_reference text not null, settlement_reference text, transaction_amount numeric(14,2) not null, settlement_amount numeric(14,2), currency text not null,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.customer_support_cases (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid not null, site_id uuid, asset_id uuid, category text not null, priority text not null default 'NORMAL',
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.remote_service_sessions (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, site_id uuid not null, asset_id uuid not null, session_type text not null, safety_checks jsonb not null default '[]'::jsonb,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'REQUESTED', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.monitoring_alerts (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, site_id uuid, asset_id uuid, source_key text not null, severity text not null, alert_code text not null, observed_at timestamptz not null,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'OPEN', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.contracts (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, customer_id uuid, site_id uuid, contract_reference text, contract_type text not null, effective_from date, effective_to date, obligations jsonb not null default '[]'::jsonb,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'DRAFT', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
create table if not exists public.portfolio_report_definitions (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null, report_key text not null, metrics jsonb not null default '[]'::jsonb, dimensions jsonb not null default '[]'::jsonb, filters jsonb not null default '{}'::jsonb,
 title text not null check(length(btrim(title)) between 1 and 250),
 details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
 status text not null default 'ACTIVE', outcome text, evidence jsonb not null default '[]'::jsonb check(jsonb_typeof(evidence)='array'),
 created_by uuid not null, owner_id uuid, due_at timestamptz, resolved_at timestamptz,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(organization_id,id)
);
do $rls$
declare t text;
begin
  foreach t in array array[
    'customer_relationship_operations','site_inspections','installation_orders','commissioning_runs',
    'warranty_claims','maintenance_plans','field_service_orders','payment_reconciliation_cases',
    'customer_support_cases','remote_service_sessions','monitoring_alerts','contracts','portfolio_report_definitions'
  ] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('alter table public.%I force row level security',t);
    execute format('drop policy if exists service_role_all on public.%I',t);
    execute format('create policy service_role_all on public.%I for all to service_role using (true) with check (true)',t);
    execute format('revoke all on public.%I from anon,authenticated',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
end $rls$;

do $org$
declare t text;
begin
  foreach t in array array[
    'customer_relationship_operations','site_inspections','installation_orders','commissioning_runs',
    'warranty_claims','maintenance_plans','field_service_orders','payment_reconciliation_cases',
    'customer_support_cases','remote_service_sessions','monitoring_alerts','contracts','portfolio_report_definitions'
  ] loop
    if not exists (
      select 1 from pg_constraint
      where conname = t || '_organization_fk'
        and conrelid = format('public.%I',t)::regclass
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (organization_id) references public.organizations(id) on delete cascade',
        t, t || '_organization_fk'
      );
    end if;
  end loop;
end $org$;

-- Enforce tenant-consistent references at the database boundary. The API also
-- validates these references to return actionable client errors.
create unique index if not exists assets_organization_id_id_uidx
  on public.assets(organization_id,id);

do $refs$
declare r record;
begin
  for r in select * from (values
    ('customer_relationship_operations','customer_id','customers','id'),
    ('site_inspections','site_id','sites','id'),
    ('installation_orders','customer_id','customers','id'),
    ('installation_orders','site_id','sites','id'),
    ('commissioning_runs','site_id','sites','id'),
    ('commissioning_runs','installation_order_id','installation_orders','id'),
    ('warranty_claims','customer_id','customers','id'),
    ('warranty_claims','site_id','sites','id'),
    ('warranty_claims','asset_id','assets','id'),
    ('maintenance_plans','site_id','sites','id'),
    ('maintenance_plans','asset_id','assets','id'),
    ('field_service_orders','customer_id','customers','id'),
    ('field_service_orders','site_id','sites','id'),
    ('field_service_orders','asset_id','assets','id'),
    ('customer_support_cases','customer_id','customers','id'),
    ('customer_support_cases','site_id','sites','id'),
    ('customer_support_cases','asset_id','assets','id'),
    ('remote_service_sessions','site_id','sites','id'),
    ('remote_service_sessions','asset_id','assets','id'),
    ('monitoring_alerts','site_id','sites','id'),
    ('monitoring_alerts','asset_id','assets','id'),
    ('contracts','customer_id','customers','id'),
    ('contracts','site_id','sites','id'),
    ('customer_relationship_operations','created_by','memberships','actor_id'),
    ('site_inspections','created_by','memberships','actor_id'),
    ('installation_orders','created_by','memberships','actor_id'),
    ('commissioning_runs','created_by','memberships','actor_id'),
    ('warranty_claims','created_by','memberships','actor_id'),
    ('maintenance_plans','created_by','memberships','actor_id'),
    ('field_service_orders','created_by','memberships','actor_id'),
    ('payment_reconciliation_cases','created_by','memberships','actor_id'),
    ('customer_support_cases','created_by','memberships','actor_id'),
    ('remote_service_sessions','created_by','memberships','actor_id'),
    ('monitoring_alerts','created_by','memberships','actor_id'),
    ('contracts','created_by','memberships','actor_id'),
    ('portfolio_report_definitions','created_by','memberships','actor_id'),
    ('customer_relationship_operations','owner_id','memberships','actor_id'),
    ('site_inspections','owner_id','memberships','actor_id'),
    ('installation_orders','owner_id','memberships','actor_id'),
    ('commissioning_runs','owner_id','memberships','actor_id'),
    ('warranty_claims','owner_id','memberships','actor_id'),
    ('maintenance_plans','owner_id','memberships','actor_id'),
    ('field_service_orders','owner_id','memberships','actor_id'),
    ('payment_reconciliation_cases','owner_id','memberships','actor_id'),
    ('customer_support_cases','owner_id','memberships','actor_id'),
    ('remote_service_sessions','owner_id','memberships','actor_id'),
    ('monitoring_alerts','owner_id','memberships','actor_id'),
    ('contracts','owner_id','memberships','actor_id'),
    ('portfolio_report_definitions','owner_id','memberships','actor_id'),
    ('field_service_orders','assigned_to','memberships','actor_id')
  ) as x(table_name,column_name,reference_table,reference_column)
  loop
    if not exists (
      select 1 from pg_constraint
      where conname = r.table_name || '_' || r.column_name || '_tenant_fk'
        and conrelid = format('public.%I',r.table_name)::regclass
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (organization_id,%I) references public.%I (organization_id,%I) on delete restrict',
        r.table_name,
        r.table_name || '_' || r.column_name || '_tenant_fk',
        r.column_name,
        r.reference_table,
        r.reference_column
      );
    end if;
  end loop;
end $refs$;
