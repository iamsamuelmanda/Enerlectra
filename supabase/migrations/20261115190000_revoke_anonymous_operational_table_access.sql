-- Remove anonymous API privileges from tenant-owned operational records.
-- RLS remains the row-level boundary for authenticated application workflows;
-- service_role backend operations are unaffected.
do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'assets',
    'customer_import_records',
    'customers',
    'events',
    'observations',
    'sites',
    'situation_event_links',
    'situation_history',
    'situations',
    'work_item_evidence'
  ] loop
    if to_regclass(format('public.%I', v_table)) is not null then
      execute format('revoke all privileges on table public.%I from anon', v_table);
    end if;
  end loop;
end
$$;
