import { listSupportEvidenceHistory } from './supportEvidenceReviewQueue.js';
import type { TenantContext } from '../platform/tenant/context.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createCommunicationEvidenceAdapter, COMMUNICATION_EVIDENCE_KIND } from './communicationEvidenceAdapter.js';
import { createNativeEvidenceResolver, createSupportEvidenceBinder, createSupportEvidenceOperation, type SupportEvidenceStore } from './nativeEvidenceOperations.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const knownDenials = new Set([
  'SUPPORT_EVIDENCE_FORBIDDEN', 'SUPPORT_CASE_UNAVAILABLE', 'EVIDENCE_SOURCE_UNAVAILABLE',
  'SUPPORT_CASE_CUSTOMER_MISMATCH', 'SUPPORT_CASE_NOT_OPEN', 'SUPPORT_EVIDENCE_BINDING_CHANGED',
]);

function makeSupportEvidenceBinder(readDb: SupabaseClient) {
  const adapter = createCommunicationEvidenceAdapter(readDb);
  const resolve = createNativeEvidenceResolver(new Map([[COMMUNICATION_EVIDENCE_KIND, adapter]]));
  const store: Pick<SupportEvidenceStore, 'loadCaseIdentity'> = {
    async loadCaseIdentity(context, caseId) {
      const { data, error } = await readDb.from('customer_support_cases')
        .select('id,organization_id,customer_id')
        .eq('organization_id', context.organizationId).eq('id', caseId).maybeSingle();
      if (error) throw new Error('SUPPORT_CASE_READ_FAILED');
      return data ? { id: data.id, organizationId: data.organization_id, customerId: data.customer_id } : null;
    },
  };
  return { resolve, store, bind: createSupportEvidenceBinder(resolve,store) };
}

/** This read never grants authority: the same identity binding, tenant opt-in and
 * current actor are still rechecked in the existing atomic write transaction. */
export async function readStaffSupportEvidenceReadiness(
  readDb: SupabaseClient, callerDb: SupabaseClient, tenant: TenantContext, caseId: string, messageId: unknown,
) {
  const { bind } = makeSupportEvidenceBinder(readDb);
  const binding = await bind(tenant,caseId,{kind:COMMUNICATION_EVIDENCE_KIND,id:messageId});
  const org = tenant.organizationId;
  const when = new Date().toISOString();
  const { data: optIn, error: policyError } = await readDb.from('organization_policies')
    .select('id').eq('organization_id',org).eq('policy_key','support_evidence_attachment_enabled')
    .eq('status','ACTIVE').eq('value','true').lte('effective_from',when).or('effective_to.is.null,effective_to.gt.'+when)
    .limit(1).maybeSingle();
  if (policyError) throw new Error('SUPPORT_EVIDENCE_READINESS_UNCONFIRMED');
  if (!optIn) throw new Error('SUPPORT_EVIDENCE_FORBIDDEN');

  const [{ data: target, error: caseError }, { data: message, error: sourceError }] = await Promise.all([
    readDb.from('customer_support_cases').select('id,status').eq('organization_id',org)
      .eq('id',binding.caseId).eq('customer_id',binding.expectedCustomerId).maybeSingle(),
    readDb.from('communication_messages').select('id,connection_id,channel').eq('organization_id',org)
      .eq('id',binding.evidence.id).eq('direction','INBOUND').maybeSingle(),
  ]);
  if (caseError || sourceError) throw new Error('SUPPORT_EVIDENCE_READINESS_UNCONFIRMED');
  if (!target) throw new Error('SUPPORT_CASE_UNAVAILABLE');
  if (['RESOLVED','CLOSED'].includes(target.status)) throw new Error('SUPPORT_CASE_NOT_OPEN');
  const provider = message?.channel === 'WHATSAPP' ? 'WHATSAPP_BUSINESS' : message?.channel === 'EMAIL' ? 'GOOGLE_WORKSPACE' : null;
  if (!message?.connection_id || !provider) throw new Error('EVIDENCE_SOURCE_UNAVAILABLE');
  // Match the transactional source guard without returning stored credentials.
  const { data: connection, error: connectionError } = await readDb.from('integration_connections').select('id')
    .eq('organization_id',org).eq('id',message.connection_id).eq('provider_key',provider)
    .eq('status','ACTIVE').eq('access_scopes->>read','true')
    .not('credential_ciphertext','is',null).not('credential_ciphertext','match','^[[:space:]]*$').maybeSingle();
  if (connectionError) throw new Error('SUPPORT_EVIDENCE_READINESS_UNCONFIRMED');
  if (!connection) throw new Error('EVIDENCE_SOURCE_UNAVAILABLE');
  // The browser must be able to read an independent authoritative attachment
  // receipt in this deployment. Missing/misconfigured history fails closed.
  await listSupportEvidenceHistory(callerDb,tenant,binding.caseId,0);
  return {ready:true as const, organizationId:org, caseId:binding.caseId,
    customerId:binding.expectedCustomerId, messageId:binding.evidence.id};
}

export function createStaffSupportEvidenceOperation(readDb: SupabaseClient, callerDb: SupabaseClient) {
  const {resolve,store:readStore} = makeSupportEvidenceBinder(readDb);
  const store: SupportEvidenceStore = {
    ...readStore,
    async attachVerifiedEvidence(context, binding) {
      // Only the request-scoped token reaches this RPC. The database derives
      // the actor and checks current authority; no actor/grants are parameters.
      const { data, error } = await callerDb.rpc('attach_native_support_evidence', {
        p_organization: context.organizationId,
        p_case: binding.caseId,
        p_expected_customer: binding.expectedCustomerId,
        p_kind: binding.evidence.kind,
        p_source: binding.evidence.id,
      });
      if (error) {
        if (knownDenials.has(error.message)) throw new Error(error.message);
        throw new Error('SUPPORT_EVIDENCE_WRITE_UNCONFIRMED');
      }
      if (!data || typeof data !== 'object' || Array.isArray(data) || data.caseId !== binding.caseId ||
          typeof data.evidenceLinkId !== 'string' || !uuid.test(data.evidenceLinkId) || typeof data.duplicate !== 'boolean') {
        throw new Error('SUPPORT_EVIDENCE_WRITE_UNCONFIRMED');
      }
      return { caseId: data.caseId, evidenceLinkId: data.evidenceLinkId, duplicate: data.duplicate };
    },
  };
  return createSupportEvidenceOperation(resolve, store);
}
