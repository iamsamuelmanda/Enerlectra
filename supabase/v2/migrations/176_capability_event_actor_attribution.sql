-- Preserve the actual actor for every state change, including service-role API writes.
do $$
declare t text;
begin
 foreach t in array array[
  'customer_relationship_operations','site_inspections','installation_orders','commissioning_runs',
  'warranty_claims','maintenance_plans','field_service_orders','payment_reconciliation_cases',
  'customer_support_cases','remote_service_sessions','monitoring_alerts','contracts',
  'portfolio_report_definitions'
 ] loop
  execute format('alter table public.%I add column if not exists last_actor_id uuid',t);
 end loop;
end $$;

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
