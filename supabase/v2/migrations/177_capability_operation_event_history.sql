-- Immutable state history for capability-owned operational records.
create table if not exists public.capability_operation_events (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 capability_key text not null check (capability_key in (
  'CUSTOMER_MANAGEMENT','SITE_MANAGEMENT','INSTALLATION','COMMISSIONING','WARRANTY',
  'MAINTENANCE','FIELD_SERVICE','PAYMENT_RECONCILIATION','CUSTOMER_SUPPORT',
  'REMOTE_SERVICE','MONITORING','CONTRACT_MANAGEMENT','PORTFOLIO_REPORTING'
 )),
 record_id uuid not null,
 event_type text not null check (event_type in ('CREATED','UPDATED')),
 actor_id uuid,
 before_state jsonb,
 after_state jsonb not null,
 occurred_at timestamptz not null default now()
);
create index if not exists capability_operation_events_record_idx
 on public.capability_operation_events (organization_id, capability_key, record_id, occurred_at desc);
alter table public.capability_operation_events enable row level security;
alter table public.capability_operation_events force row level security;
drop policy if exists service_role_all on public.capability_operation_events;
create policy service_role_select on public.capability_operation_events for select to service_role using (true);
revoke all on public.capability_operation_events from anon, authenticated;
revoke update, delete, truncate on public.capability_operation_events from service_role;
grant select on public.capability_operation_events to service_role;

create or replace function public.capture_capability_operation_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
 v_capability text := tg_argv[0];
 v_actor uuid;
begin
 v_actor := nullif(coalesce(to_jsonb(new)->>'last_actor_id',to_jsonb(new)->>'created_by'),'')::uuid;
 if tg_op = 'INSERT' then
  insert into public.capability_operation_events
   (organization_id, capability_key, record_id, event_type, actor_id, after_state)
  values
   ((to_jsonb(new)->>'organization_id')::uuid, v_capability,
    (to_jsonb(new)->>'id')::uuid, 'CREATED', v_actor, to_jsonb(new));
  return new;
 end if;
 insert into public.capability_operation_events
  (organization_id, capability_key, record_id, event_type, actor_id, before_state, after_state)
 values
  ((to_jsonb(new)->>'organization_id')::uuid, v_capability,
   (to_jsonb(new)->>'id')::uuid, 'UPDATED', v_actor, to_jsonb(old), to_jsonb(new));
 return new;
end;
$$;
revoke all on function public.capture_capability_operation_event() from public, anon, authenticated;

create or replace function public.reject_capability_operation_event_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
 raise exception 'capability operation events are append-only' using errcode = '55000';
end;
$$;

do $$
declare r record;
begin
 for r in select * from (values
  ('customer_relationship_operations','CUSTOMER_MANAGEMENT'),
  ('site_inspections','SITE_MANAGEMENT'),
  ('installation_orders','INSTALLATION'),
  ('commissioning_runs','COMMISSIONING'),
  ('warranty_claims','WARRANTY'),
  ('maintenance_plans','MAINTENANCE'),
  ('field_service_orders','FIELD_SERVICE'),
  ('payment_reconciliation_cases','PAYMENT_RECONCILIATION'),
  ('customer_support_cases','CUSTOMER_SUPPORT'),
  ('remote_service_sessions','REMOTE_SERVICE'),
  ('monitoring_alerts','MONITORING'),
  ('contracts','CONTRACT_MANAGEMENT'),
  ('portfolio_report_definitions','PORTFOLIO_REPORTING')
 ) as x(table_name, capability_key)
 loop
  execute format('drop trigger if exists capture_capability_operation_event on public.%I', r.table_name);
  execute format(
   'create trigger capture_capability_operation_event after insert or update on public.%I for each row execute function public.capture_capability_operation_event(%L)',
   r.table_name, r.capability_key
  );
 end loop;
end $$;

drop trigger if exists reject_capability_operation_event_mutation on public.capability_operation_events;
create trigger reject_capability_operation_event_mutation
 before update or delete on public.capability_operation_events
 for each row execute function public.reject_capability_operation_event_mutation();
