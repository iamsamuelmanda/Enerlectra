import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';

const id = /^[a-f0-9]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validId = (value: unknown): value is string => typeof value==='string'&&id.test(value);
const required = ['action.create','customer.read','customer.write','communication.read','event.read'];
const denials = new Set(['NATIVE_QUEUE_CALLER_REQUIRED','NATIVE_QUEUE_NOT_ENABLED','NATIVE_QUEUE_EVENT_UNAVAILABLE',
  'NATIVE_QUEUE_IDENTITY_MISMATCH','NATIVE_QUEUE_ALREADY_REQUESTED','NATIVE_CUSTOMER_PERMISSION_REQUIRED','NATIVE_CUSTOMER_ACTOR_NOT_ACTIVE_MEMBER']);

export async function requestSupportEvidenceReview(
  callerDb: Pick<SupabaseClient, 'rpc'>, tenant: TenantContext, caseId: unknown, body: unknown,
) {
  if (!tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') ||
      !required.every(permission => tenant.permissions.includes(permission))) {
    throw new Error('NATIVE_QUEUE_NOT_ENABLED');
  }
  if (typeof caseId !== 'string' || !id.test(caseId) || !body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body,'eventId')) {
    throw new Error('NATIVE_QUEUE_REFERENCE_INVALID');
  }
  const eventId = (body as { eventId: unknown }).eventId;
  if (typeof eventId !== 'string' || !id.test(eventId)) throw new Error('NATIVE_QUEUE_REFERENCE_INVALID');
  const { data, error } = await callerDb.rpc('queue_ellie_support_evidence_review', {
    p_organization: tenant.organizationId, p_case: caseId, p_event: eventId,
  });
  if (error) throw new Error(denials.has(error.message) ? error.message : 'NATIVE_QUEUE_UNCONFIRMED');
  if (!data || typeof data.runId !== 'string' || !id.test(data.runId) || typeof data.duplicate !== 'boolean') {
    throw new Error('NATIVE_QUEUE_UNCONFIRMED');
  }
  return { runId: data.runId, duplicate: data.duplicate };
}

export async function listSupportEvidenceCandidates(
  callerDb: Pick<SupabaseClient, 'rpc'>, tenant: TenantContext, caseId: unknown,
) {
  if (!tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') ||
      !required.every(permission => tenant.permissions.includes(permission))) throw new Error('NATIVE_QUEUE_NOT_ENABLED');
  if (typeof caseId !== 'string' || !id.test(caseId)) throw new Error('NATIVE_QUEUE_REFERENCE_INVALID');
  const { data, error } = await callerDb.rpc('list_support_evidence_candidates', {
    p_organization: tenant.organizationId, p_case: caseId,
  });
  if (error) throw new Error(denials.has(error.message) ? error.message : 'NATIVE_QUEUE_UNCONFIRMED');
  if (!Array.isArray(data)) throw new Error('NATIVE_QUEUE_UNCONFIRMED');
  return data;
}


export async function listSupportEvidenceHistory(
  callerDb: Pick<SupabaseClient, 'rpc'>, tenant: TenantContext, caseId: unknown, offset: number,
) {
  if (!tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') ||
      !['customer.read','communication.read'].every(permission => tenant.permissions.includes(permission))) {
    throw new Error('NATIVE_QUEUE_NOT_ENABLED');
  }
  if (typeof caseId !== 'string' || !id.test(caseId) || !Number.isSafeInteger(offset) || offset < 0 || offset > 2147483597) {
    throw new Error('NATIVE_QUEUE_REFERENCE_INVALID');
  }
  const { data, error } = await callerDb.rpc('list_support_evidence_history', {
    p_organization: tenant.organizationId, p_case: caseId, p_offset: offset,
  });
  if (error) {
    if (error.code === '42501') throw new Error('NATIVE_QUEUE_NOT_ENABLED');
    throw new Error('NATIVE_QUEUE_UNCONFIRMED');
  }
  if (!Array.isArray(data)) throw new Error('NATIVE_QUEUE_UNCONFIRMED');
  return { attachments: data.slice(0,50), nextOffset: data.length > 50 ? offset + 50 : null };
}

// The caller-scoped history determines which attachments may be shown. These
// service-only ledger reads can only annotate that page; they never add rows,
// expose receipt identifiers, or treat a successful write as independent proof.
export async function annotateSupportEvidenceVerification<T extends {id:string}>(
  serviceDb: Pick<SupabaseClient,'from'>, tenant: TenantContext, caseId: string, attachments: T[],
): Promise<(T & {independentlyVerified?:true})[]> {
  if (!tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') ||
      !['customer.read','communication.read','verification.read'].every(permission=>tenant.permissions.includes(permission)) ||
      !id.test(caseId) || !attachments.length) return attachments;
  const attachmentIds=attachments.map(row=>row.id).filter(value=>typeof value==='string'&&id.test(value));
  if (!attachmentIds.length) return attachments;
  try {
    const org=tenant.organizationId;
    // Recheck the exact execution lineage because 227 only prevents future
    // self-checks. The action's system requester is not the human requester.
    const receipts=await serviceDb.from('agent_execution_receipts')
      .select('id,organization_id,action_id,action_attempt_id,agent_run_id,agent_step_id,receipt_type,external_reference,evidence')
      .eq('organization_id',org).eq('receipt_type','SYSTEM_ACTION_SUCCEEDED')
      .in('external_reference',attachmentIds).contains('evidence',{supportCaseId:caseId});
    if (receipts.error) return attachments;
    const exact=(receipts.data??[]).filter(r=>r.organization_id===org&&r.receipt_type==='SYSTEM_ACTION_SUCCEEDED'&&
      [r.id,r.action_id,r.action_attempt_id,r.agent_run_id,r.agent_step_id].every(validId)&&
      attachmentIds.includes(r.external_reference)&&r.evidence?.status==='SUCCEEDED'&&
      r.evidence?.supportCaseId===caseId&&r.evidence?.evidenceLinkId===r.external_reference);
    if (!exact.length) return attachments;
    const receiptById=new Map(exact.map(row=>[row.id,row]));
    const links=await serviceDb.from('agent_execution_receipt_verifications').select('organization_id,receipt_id,verification_id')
      .eq('organization_id',org).in('receipt_id',[...receiptById.keys()]);
    if (links.error || !links.data?.length) return attachments;
    const validLinks=links.data.filter(row=>row.organization_id===org&&receiptById.has(row.receipt_id)&&validId(row.verification_id));
    if (!validLinks.length) return attachments;
    const linkedIds=new Set(validLinks.map(row=>row.receipt_id));
    const linked=exact.filter(r=>linkedIds.has(r.id));
    const [checks,actions,attempts,runs]=await Promise.all([
      serviceDb.from('verifications').select('id,organization_id,action_id,status,verified_by_actor_id')
        .eq('organization_id',org).eq('status','VERIFIED').in('id',[...new Set(validLinks.map(row=>row.verification_id))]),
      serviceDb.from('actions').select('id,organization_id,action_type,requested_by_actor_id,authorized_by_actor_id,metadata')
        .eq('organization_id',org).in('id',[...new Set(linked.map(row=>row.action_id))]),
      serviceDb.from('action_attempts').select('id,organization_id,action_id,status,executor_type,metadata')
        .eq('organization_id',org).in('id',[...new Set(linked.map(row=>row.action_attempt_id))]),
      serviceDb.from('agent_runs').select('id,organization_id,requested_by_actor_id')
        .eq('organization_id',org).in('id',[...new Set(linked.map(row=>row.agent_run_id))]),
    ]);
    if ([checks,actions,attempts,runs].some(result=>result.error)) return attachments;
    const verificationById=new Map((checks.data??[]).filter(row=>row.organization_id===org).map(row=>[row.id,row]));
    const actionById=new Map((actions.data??[]).filter(row=>row.organization_id===org).map(row=>[row.id,row]));
    const attemptById=new Map((attempts.data??[]).filter(row=>row.organization_id===org).map(row=>[row.id,row]));
    const runById=new Map((runs.data??[]).filter(row=>row.organization_id===org).map(row=>[row.id,row]));
    const verified=new Set<string>();
    for (const link of validLinks) {
      const receipt=receiptById.get(link.receipt_id);
      if (!receipt) continue;
      const check=verificationById.get(link.verification_id);
      const action=actionById.get(receipt.action_id);
      const attempt=attemptById.get(receipt.action_attempt_id);
      const run=runById.get(receipt.agent_run_id);
      const verifier=check?.verified_by_actor_id;
      if (check?.status!=='VERIFIED'||check.action_id!==receipt.action_id||!validId(verifier)||
          action?.action_type!=='ATTACH_SUPPORT_EVIDENCE'||!validId(action.requested_by_actor_id)||!validId(action.authorized_by_actor_id)||
          !attempt||attempt.action_id!==receipt.action_id||attempt.status!=='SUCCEEDED'||attempt.executor_type!=='SYSTEM'||
          attempt.metadata?.agent_run_id!==receipt.agent_run_id||attempt.metadata?.agent_step_id!==receipt.agent_step_id||
          !run||!validId(run.requested_by_actor_id)||action.metadata?.requesterActorId!==run.requested_by_actor_id||
          [action.requested_by_actor_id,action.authorized_by_actor_id,run.requested_by_actor_id].includes(verifier)) continue;
      verified.add(receipt.external_reference);
    }
    return attachments.map(row=>verified.has(row.id)?{...row,independentlyVerified:true}:row);
  } catch {
    // Do not hide the underlying authorized attachment history when proof
    // cannot be loaded. Unavailable proof is never presented as verified.
    return attachments;
  }
}
