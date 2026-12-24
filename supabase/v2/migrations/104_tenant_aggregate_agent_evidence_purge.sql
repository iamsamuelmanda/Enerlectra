-- 104: allow append-only agent evidence to be removed only by tenant aggregate purge.
-- Direct row mutation remains rejected. FK cascades are the supported purge path.
CREATE OR REPLACE FUNCTION public.reject_agent_evidence_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF TG_OP = 'DELETE' AND (
    pg_catalog.pg_trigger_depth() > 1
    OR NOT EXISTS (
      SELECT 1 FROM public.organizations WHERE id = OLD.organization_id
    )
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AGENT_EVIDENCE_IS_APPEND_ONLY';
END;
$function$;

ALTER TABLE public.action_attempts
  DROP CONSTRAINT IF EXISTS action_attempts_action_tenant_fk;
ALTER TABLE public.action_attempts
  ADD CONSTRAINT action_attempts_action_tenant_fk
  FOREIGN KEY (organization_id, action_id)
  REFERENCES public.actions(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipts
  DROP CONSTRAINT IF EXISTS agent_receipts_attempt_tenant_fk;
ALTER TABLE public.agent_execution_receipts
  ADD CONSTRAINT agent_receipts_attempt_tenant_fk
  FOREIGN KEY (organization_id, action_attempt_id)
  REFERENCES public.action_attempts(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipts
  DROP CONSTRAINT IF EXISTS agent_receipts_action_tenant_fk;
ALTER TABLE public.agent_execution_receipts
  ADD CONSTRAINT agent_receipts_action_tenant_fk
  FOREIGN KEY (organization_id, action_id)
  REFERENCES public.actions(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipts
  DROP CONSTRAINT IF EXISTS agent_receipts_run_tenant_fk;
ALTER TABLE public.agent_execution_receipts
  ADD CONSTRAINT agent_receipts_run_tenant_fk
  FOREIGN KEY (organization_id, agent_run_id)
  REFERENCES public.agent_runs(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipts
  DROP CONSTRAINT IF EXISTS agent_receipts_step_tenant_fk;
ALTER TABLE public.agent_execution_receipts
  ADD CONSTRAINT agent_receipts_step_tenant_fk
  FOREIGN KEY (organization_id, agent_step_id)
  REFERENCES public.agent_steps(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipt_verifications
  DROP CONSTRAINT IF EXISTS agent_receipt_verifications_receipt_fk;
ALTER TABLE public.agent_execution_receipt_verifications
  ADD CONSTRAINT agent_receipt_verifications_receipt_fk
  FOREIGN KEY (organization_id, receipt_id)
  REFERENCES public.agent_execution_receipts(organization_id, id)
  ON DELETE CASCADE;

ALTER TABLE public.agent_execution_receipt_verifications
  DROP CONSTRAINT IF EXISTS agent_receipt_verifications_verification_fk;
ALTER TABLE public.agent_execution_receipt_verifications
  ADD CONSTRAINT agent_receipt_verifications_verification_fk
  FOREIGN KEY (organization_id, verification_id)
  REFERENCES public.verifications(organization_id, id)
  ON DELETE CASCADE;
