-- 150: preserve the transaction-local tenant purge marker after the trigger returns.
-- This trigger function resolves no unqualified objects, so it does not need a
-- function-level search_path setting (which would restore configuration state
-- on function exit and discard the marker before FK cascades run).
create or replace function private.mark_tenant_aggregate_purge()
returns trigger
language plpgsql
security definer
as $function$
begin
  perform pg_catalog.set_config('app.tenant_aggregate_purge_id',old.id::text,true);
  return old;
end;
$function$;
