-- 105: scope append-only evidence deletion to an actual organization-root purge.
-- A generic nested FK cascade (for example, deleting one Action) must not be
-- sufficient to erase a receipt. Only the organization BEFORE DELETE trigger
-- establishes the transaction-local tenant purge marker.
CREATE OR REPLACE FUNCTION private.mark_tenant_aggregate_purge()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  PERFORM pg_catalog.set_config('app.tenant_aggregate_purge_id', OLD.id::text, true);
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS organizations_mark_tenant_aggregate_purge ON public.organizations;
CREATE TRIGGER organizations_mark_tenant_aggregate_purge
BEFORE DELETE ON public.organizations
FOR EACH ROW
EXECUTE FUNCTION private.mark_tenant_aggregate_purge();

CREATE OR REPLACE FUNCTION public.reject_agent_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE'
     AND pg_catalog.pg_trigger_depth() > 1
     AND pg_catalog.current_setting('app.tenant_aggregate_purge_id', true)
         = OLD.organization_id::text
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AGENT_EVIDENCE_IS_APPEND_ONLY';
END;
$function$;
