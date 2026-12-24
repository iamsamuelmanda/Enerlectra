-- Migration 215 guessed the generated name of the original three-column unique
-- constraint. PostgreSQL can truncate it differently. Preserve applied history
-- and drop only the redundant constraint, after verifying the replacement.
begin;
set local lock_timeout = '5s';
do $repair$
declare
  check_table regclass := 'public.remote_service_safety_checks'::regclass;
  base_columns smallint[];
  attempt_column smallint;
  legacy_constraint record;
begin
  select array_agg(a.attnum order by k.ord) into base_columns
    from unnest(array['organization_id','session_id','check_key']) with ordinality as k(name,ord)
    join pg_catalog.pg_attribute a on a.attrelid = check_table and a.attname = k.name and not a.attisdropped;
  select a.attnum into attempt_column
    from pg_catalog.pg_attribute a where a.attrelid = check_table and a.attname = 'attempt_number' and not a.attisdropped;
  if cardinality(base_columns) is distinct from 3 or attempt_column is null
     or not exists (
       select from pg_catalog.pg_index i
       where i.indrelid = check_table and i.indisvalid and i.indisunique
         and i.indpred is null and i.indexprs is null
         and (i.indkey::smallint[])[0:3] = array_append(base_columns,attempt_column)
         and i.indnkeyatts = 4
     ) then
    raise exception 'REMOTE_SERVICE_ATTEMPT_UNIQUENESS_REQUIRED';
  end if;
  for legacy_constraint in
    select c.conname from pg_catalog.pg_constraint c
      where c.conrelid = check_table and c.contype = 'u' and c.conkey = base_columns
  loop
    execute format('alter table public.remote_service_safety_checks drop constraint %I', legacy_constraint.conname);
  end loop;
end;
$repair$;
commit;
