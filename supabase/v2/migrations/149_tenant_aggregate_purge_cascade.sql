-- 149: permit immutable evidence deletion only as part of an explicit tenant aggregate purge.
-- The organization BEFORE DELETE trigger sets this transaction-local tenant id
-- through private.mark_tenant_aggregate_purge(). A cascade can reach child
-- tables directly, so trigger depth is not a reliable discriminator here.
create or replace function public.reject_agent_evidence_mutation()
returns trigger
language plpgsql
set search_path = 'pg_catalog','public'
as $function$
begin
  if tg_op='DELETE'
     and pg_catalog.current_setting('app.tenant_aggregate_purge_id',true)
         = old.organization_id::text
  then
    return old;
  end if;
  raise exception 'AGENT_EVIDENCE_IS_APPEND_ONLY';
end;
$function$;
