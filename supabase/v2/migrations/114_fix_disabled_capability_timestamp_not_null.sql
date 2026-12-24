-- 114: keep enabled_at non-null when a capability is disabled.
-- The live organization_capabilities.enabled_at column is NOT NULL. Migration
-- 106 attempted to write NULL for DISABLED capabilities, causing SQLSTATE 23502
-- and rolling back the entire operating-context transaction.
do $migration$
declare
  v_definition text;
  v_old text := 'case when x.item->>''status'' = ''DISABLED'' then null else v_now end';
  v_occurrences integer;
begin
  select pg_catalog.pg_get_functiondef(
    'public.server_update_organization_context(uuid,uuid,text,jsonb,jsonb,jsonb,text)'::regprocedure
  ) into v_definition;

  v_occurrences := (
    pg_catalog.length(v_definition) -
    pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.length(v_old);

  if v_occurrences <> 1 then
    raise exception 'ORGANIZATION_CONTEXT_DISABLED_TIMESTAMP_PATCH_ANCHOR_MISMATCH: %', v_occurrences;
  end if;

  v_definition := pg_catalog.replace(v_definition, v_old, 'v_now');
  execute v_definition;
end;
$migration$;

notify pgrst, 'reload schema';
