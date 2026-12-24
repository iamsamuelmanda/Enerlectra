import type { SupabaseClient } from '@supabase/supabase-js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const reviewable = ['OPEN', 'UNMATCHED', 'PARTIALLY_MATCHED', 'DISPUTED'];
const providerKey = 'LENCO_MOBILE_MONEY';

function minorUnits(value: unknown): number | null {
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) return null;
  const text = String(value);
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return amount > 0 ? amount : null;
}

/** Finds only a review candidate for a durable Lenco status-change event. A
 * candidate is not a payment match, assignment, approval or executed action. */
export async function loadPaymentReconciliationCandidate(
  db: SupabaseClient,
  input: { organizationId: string; connectionId: string; collectionId: string; eventId: string },
  loadOwnerPermissions: (actorId: string) => Promise<ReadonlySet<string> | null>,
) {
  const { organizationId, connectionId, collectionId, eventId } = input;
  const [capability, connection, collection] = await Promise.all([
    db.from('organization_capabilities').select('capability_key').eq('organization_id', organizationId)
      .eq('capability_key', 'PAYMENT_RECONCILIATION').eq('status', 'ENABLED').maybeSingle(),
    db.from('integration_connections').select('id').eq('organization_id', organizationId).eq('id', connectionId)
      .eq('provider_key', providerKey).eq('status', 'ACTIVE')
      .contains('configuration', { merchant_verified: true }).contains('access_scopes', { read: true }).maybeSingle(),
    db.from('integration_mobile_money_collections').select('id,provider_reference,amount,currency,status')
      .eq('organization_id', organizationId).eq('connection_id', connectionId).eq('id', collectionId).maybeSingle(),
  ]);
  if (capability.error || connection.error || collection.error) return null;
  const saved = collection.data;
  if (!capability.data || !connection.data || !saved || saved.status !== 'successful' || saved.currency !== 'ZMW' ||
      typeof saved.provider_reference !== 'string' || !/^[A-Za-z0-9._:-]{1,160}$/.test(saved.provider_reference)) return null;
  const amount = minorUnits(saved.amount);
  if (amount === null) return null;

  // Existing case schema does not include a connection ID. Fail closed if this
  // provider reference could identify more than one collection in this tenant.
  const [collections, cases] = await Promise.all([
    db.from('integration_mobile_money_collections').select('id').eq('organization_id', organizationId)
      .eq('provider_reference', saved.provider_reference).limit(2),
    db.from('payment_reconciliation_cases').select('id,owner_id,transaction_amount,currency,status,updated_at')
      .eq('organization_id', organizationId).eq('provider_key', providerKey)
      .eq('provider_transaction_reference', saved.provider_reference).limit(2),
  ]);
  if (collections.error || cases.error || collections.data?.length !== 1 ||
      collections.data[0].id !== collectionId || cases.data?.length !== 1) return null;
  const candidate = cases.data[0];
  if (!reviewable.includes(candidate.status) || candidate.currency !== saved.currency ||
      minorUnits(candidate.transaction_amount) !== amount ||
      typeof candidate.owner_id !== 'string' || !uuid.test(candidate.owner_id) ||
      typeof candidate.updated_at !== 'string' || !Number.isFinite(Date.parse(candidate.updated_at))) return null;
  const owner = await loadOwnerPermissions(candidate.owner_id);
  if (!owner?.has('organization.manage')) return null;

  return {
    kind: 'NATIVE_PAYMENT_REVIEW_CANDIDATE', caseId: candidate.id, ownerActorId: candidate.owner_id,
    observedCaseVersion: candidate.updated_at, eventId, connectionId, collectionId,
    nextStep: 'Compare the provider collection and settlement evidence on the existing payment check.',
  } as const;
}

type CueViewer = { organizationId: string; actorId: string; permissions: readonly string[] };
type FocusedCase = { id: string; owner_id: unknown; updated_at: unknown; status: string };

/** A convenience on the existing native page, not an inbox or notification.
 * Require a recent completed worker observation and recheck the live record,
 * provider binding, and the signed-in owner's authority before showing it. */
export async function hasCurrentPaymentReviewCue(db: SupabaseClient, viewer: CueViewer, paymentCase: FocusedCase) {
  if (!viewer.permissions.includes('organization.manage') || !viewer.permissions.includes('organization.read') ||
      !viewer.permissions.includes('event.read') || paymentCase.owner_id !== viewer.actorId ||
      !reviewable.includes(paymentCase.status) || typeof paymentCase.updated_at !== 'string') return false;
  const observed = {
    kind: 'NATIVE_PAYMENT_REVIEW_CANDIDATE', caseId: paymentCase.id, ownerActorId: viewer.actorId,
    observedCaseVersion: paymentCase.updated_at,
  };
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const {data,error} = await db.from('agent_steps').select('candidate:output->triggeringEvent->sourceActivity->paymentReviewCandidate')
    .eq('organization_id', viewer.organizationId).eq('step_type', 'OBSERVE_OPERATIONAL_STATE').eq('status', 'SUCCEEDED')
    .gte('finished_at', cutoff).contains('output', {triggeringEvent:{sourceActivity:{paymentReviewCandidate:observed}}})
    .order('finished_at', {ascending:false}).limit(1);
  if (error || !data?.length) return false;
  const projected = data[0].candidate as unknown;
  if (!projected || typeof projected !== 'object') return false;
  const candidate = projected as Record<string,unknown>;
  if (Object.entries(observed).some(([key,value])=>candidate[key]!==value)) return false;
  const identifiers = [candidate.connectionId,candidate.collectionId,candidate.eventId];
  if (!identifiers.every((value): value is string => typeof value === 'string' && uuid.test(value))) return false;
  const [connectionId,collectionId,eventId] = identifiers;
  const current = await loadPaymentReconciliationCandidate(db,{
    organizationId:viewer.organizationId,connectionId,collectionId,eventId,
  },async ownerId=>ownerId===viewer.actorId ? new Set(viewer.permissions) : null);
  return current?.caseId === paymentCase.id && current.observedCaseVersion === paymentCase.updated_at;
}
