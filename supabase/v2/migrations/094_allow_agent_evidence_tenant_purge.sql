-- 094: preserve append-only evidence during normal operation while allowing
-- an explicit organization-aggregate purge to cascade through tenant evidence.
create or replace function public.reject_agent_evidence_mutation()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  if TG_OP = 'DELETE'
     and not exists (
       select 1
         from public.organizations
        where id = OLD.organization_id
     )
  then
    -- The tenant aggregate has already been removed. Permit FK-driven
    -- cascading cleanup; direct evidence deletion while the tenant exists
    -- remains prohibited.
    return OLD;
  end if;

  raise exception 'AGENT_EVIDENCE_IS_APPEND_ONLY';
end;
$$;
