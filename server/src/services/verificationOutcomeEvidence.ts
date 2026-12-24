import type { SupabaseClient } from '@supabase/supabase-js';

type EvidenceCheck = {
  status?: unknown;
  verificationType?: unknown;
  observationId?: unknown;
  eventId?: unknown;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isPaymentEvidence = (type: unknown) => typeof type === 'string'
  && /^(?:PAYMENT(?:_|$)|COLLECTION_PAYMENT(?:_|$))/.test(type);

/**
 * VERIFIED invokes the existing case-resolution transaction. A verified
 * financial checkpoint is not sufficient evidence for that operation.
 * Native Payment Reconciliation/Collections own receipt and settlement.
 */
export async function validateCaseResolutionEvidence(
  db: SupabaseClient, organizationId: string, request: EvidenceCheck,
): Promise<'PAYMENT_IS_NOT_CASE_OUTCOME' | 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED' | 'VERIFICATION_EVIDENCE_NOT_FOUND' | null> {
  if (request.status !== 'VERIFIED') return null;
  if (request.verificationType === 'PAYMENT_CONFIRMATION') return 'PAYMENT_IS_NOT_CASE_OUTCOME';
  if (!isId(request.observationId) || (request.eventId != null && !isId(request.eventId))) {
    return 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED';
  }
  // Look up the evidence classification in the same tenant. A client can
  // describe the verification, but it cannot relabel the source evidence.
  const [observation, event] = await Promise.all([
    db.from('observations').select('observation_type')
      .eq('organization_id', organizationId).eq('id', request.observationId).maybeSingle(),
    request.eventId
      ? db.from('events').select('event_type')
        .eq('organization_id', organizationId).eq('id', request.eventId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (observation.error || event.error) throw new Error('VERIFICATION_EVIDENCE_CHECK_UNAVAILABLE');
  if (!observation.data || (request.eventId && !event.data)) return 'VERIFICATION_EVIDENCE_NOT_FOUND';
  if (isPaymentEvidence(observation.data.observation_type) || isPaymentEvidence(event.data?.event_type)) {
    return 'PAYMENT_IS_NOT_CASE_OUTCOME';
  }
  // The canonical SQL transaction still validates targets, freshness and evidence.
  return null;
}
