import type { SupabaseClient } from '@supabase/supabase-js';
import { getCapabilityInvocationForAction } from './capabilityInvocationRegistry.js';
import { sendPhoneAlerts } from './visitAlerts.js';
import type {
  AgentActionAdapter,
  AgentActionAdapterRegistry,
} from './agentRuntimeWorker.js';

/**
 * Only registered native operations can execute. Business parameters come from
 * the immutable approved Action inside each database RPC, never adapter inputs.
 */
export function createEllieActionAdapters(serviceDb: SupabaseClient): AgentActionAdapterRegistry {
  const createFollowUp: AgentActionAdapter = async (context) => {
    try {
      await context.assertActive();
    } catch {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_LEASE_NOT_ACTIVE' };
    }
    if (context.signal.aborted) {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_CANCELLED_BEFORE_EXECUTION' };
    }
    const invocation = getCapabilityInvocationForAction(context.actionType);
    if (!invocation || invocation.adapterKey !== 'CREATE_FOLLOW_UP_WORK_ITEM' ||
        invocation.consequenceClass !== context.consequenceClass) {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_TYPE_NOT_SUPPORTED' };
    }

    const { data, error } = await serviceDb.rpc('execute_ellie_follow_up_work_item', {
      p_organization_id: context.organizationId,
      p_action_id: context.actionId,
      p_agent_run_id: context.runId,
      p_agent_step_id: context.stepId,
      p_run_lease_token: context.runLeaseToken,
      p_step_lease_token: context.stepLeaseToken,
      p_execution_idempotency_key: context.executionIdempotencyKey,
    });

    // An RPC transport error can occur after PostgreSQL committed. Treat it as
    // ambiguous; the action ledger will require reconciliation, never blind replay.
    if (error) {
      return {
        status: 'EXECUTION_UNKNOWN',
        errorCode: 'ELLIE_FOLLOW_UP_OUTCOME_UNKNOWN',
        errorSummary: 'The database action returned an ambiguous transport or execution error; reconcile by action idempotency before retrying.',
        evidence: { actionId: context.actionId, executionIdempotencyKey: context.executionIdempotencyKey },
      };
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'ELLIE_FOLLOW_UP_INVALID_RESULT' };
    }
    const result = data as Record<string, unknown>;
    if (result.status === 'CREATED' || result.status === 'ALREADY_CREATED') {
      if (typeof result.work_item_id !== 'string' || !result.work_item_id) {
        // The database may have committed even though its response is malformed.
        return {
          status: 'EXECUTION_UNKNOWN',
          errorCode: 'ELLIE_FOLLOW_UP_INVALID_RESULT',
          evidence: { actionId: context.actionId, executionIdempotencyKey: context.executionIdempotencyKey },
        };
      }
    } else {
      return {
        status: 'FAILED',
        errorCode: typeof result.status === 'string' ? `ELLIE_FOLLOW_UP_${result.status}` : 'ELLIE_FOLLOW_UP_REJECTED',
        evidence: { actionId: context.actionId, result },
      };
    }

    return {
      status: 'SUCCEEDED',
      resultCode: result.status === 'CREATED' ? 'FOLLOW_UP_WORK_ITEM_CREATED' : 'FOLLOW_UP_WORK_ITEM_ALREADY_CREATED',
      resultSummary: 'Ellie created a tenant-scoped follow-up work item under the approved action.',
      externalSystem: 'enerlectra',
      externalReference: result.work_item_id,
      evidence: {
        actionId: context.actionId,
        workItemId: result.work_item_id,
        situationId: typeof result.situation_id === 'string' ? result.situation_id : null,
        sourceWorkItemId: typeof result.source_work_item_id === 'string' ? result.source_work_item_id : null,
        systemActorId: typeof result.system_actor_id === 'string' ? result.system_actor_id : null,
        idempotentReplay: result.status === 'ALREADY_CREATED',
      },
    };
  };

  const createCustomer: AgentActionAdapter = async (context) => {
    try { await context.assertActive(); } catch {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_LEASE_NOT_ACTIVE' };
    }
    if (context.signal.aborted) return { status: 'FAILED', errorCode: 'ELLIE_ACTION_CANCELLED_BEFORE_EXECUTION' };
    const invocation = getCapabilityInvocationForAction(context.actionType);
    if (!invocation || invocation.adapterKey !== 'CREATE_CUSTOMER' || invocation.consequenceClass !== context.consequenceClass) {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_TYPE_NOT_SUPPORTED' };
    }
    const { data, error } = await serviceDb.rpc('execute_ellie_create_customer', {
      p_organization_id: context.organizationId,
      p_action_id: context.actionId,
      p_agent_run_id: context.runId,
      p_agent_step_id: context.stepId,
      p_run_lease_token: context.runLeaseToken,
      p_step_lease_token: context.stepLeaseToken,
      p_execution_idempotency_key: context.executionIdempotencyKey,
    });
    // A known SQL authorization exception rolls back the whole effect RPC.
    // Transport failures remain uncertain; canonical receipt recovery still
    // precedes every terminal worker result or attempted replay.
    const deniedPrincipal = new Set(['ELLIE_ORGANIZATION_NOT_ACTIVE','ELLIE_SYSTEM_PRINCIPAL_NOT_ACTIVE',
      'ELLIE_SYSTEM_ROLE_NOT_CONFIGURED','ELLIE_SYSTEM_MEMBERSHIP_NOT_ACTIVE','ELLIE_SYSTEM_EXECUTE_PERMISSION_REQUIRED','NATIVE_CUSTOMER_PERMISSION_REQUIRED: customer.read']);
    if(error?.code==='42501'&&deniedPrincipal.has(error.message)){
      return {status:'FAILED',errorCode:error.message,errorSummary:'Current access no longer allows this approved operation.'};
    }
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'ELLIE_CUSTOMER_OUTCOME_UNKNOWN' };
    }
    const result = data as Record<string, unknown>;
    if (result.status !== 'CREATED' || typeof result.customer_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(result.customer_id) ||
        result.action_id !== context.actionId || result.verification_required !== true) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'ELLIE_CUSTOMER_INVALID_RESULT' };
    }
    return {
      status: 'SUCCEEDED', resultCode: 'CUSTOMER_CREATED', resultSummary: 'Customer saved through the approved native operation.',
      externalSystem: 'enerlectra', externalReference: result.customer_id,
      evidence: { customerId: result.customer_id, actionId: context.actionId, verificationRequired: true },
    };
  };
  const draftPurchaseOrder: AgentActionAdapter = async (context) => {
    try { await context.assertActive(); } catch { return { status: 'FAILED', errorCode: 'ELLIE_ACTION_LEASE_NOT_ACTIVE' }; }
    if (context.signal.aborted) return { status: 'FAILED', errorCode: 'ELLIE_ACTION_CANCELLED_BEFORE_EXECUTION' };
    const invocation = getCapabilityInvocationForAction(context.actionType);
    if (!invocation || invocation.adapterKey !== 'CREATE_PURCHASE_ORDER_DRAFT' || invocation.consequenceClass !== context.consequenceClass) {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_TYPE_NOT_SUPPORTED' };
    }
    const { data, error } = await serviceDb.rpc('execute_ellie_draft_purchase_order', {
      p_organization_id: context.organizationId, p_action_id: context.actionId, p_agent_run_id: context.runId,
      p_agent_step_id: context.stepId, p_run_lease_token: context.runLeaseToken,
      p_step_lease_token: context.stepLeaseToken, p_execution_idempotency_key: context.executionIdempotencyKey,
    });
    // These are raised inside the database, which rolls the whole order back, so nothing was saved.
    if (error && (error.code === '42501' || ['NATIVE_PURCHASE_TARGET_CHANGED', 'NATIVE_PURCHASE_TARGET_INVALID', 'NATIVE_PURCHASE_ORDER_RESULT_MISMATCH'].includes(error.message))) {
      return { status: 'FAILED', errorCode: error.message.slice(0, 100), errorSummary: 'The approved order could no longer be saved as it was reviewed.' };
    }
    const result = data as Record<string, unknown> | null;
    if (error || !result || typeof result !== 'object' || result.status !== 'CREATED' || typeof result.purchase_order_id !== 'string' ||
        result.action_id !== context.actionId || result.verification_required !== true) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'ELLIE_PURCHASE_ORDER_OUTCOME_UNKNOWN' };
    }
    return {
      status: 'SUCCEEDED', resultCode: 'PURCHASE_ORDER_DRAFTED', resultSummary: 'Draft purchase order saved through the approved native operation.',
      externalSystem: 'enerlectra', externalReference: result.purchase_order_id,
      evidence: { purchaseOrderId: result.purchase_order_id, actionId: context.actionId, verificationRequired: true },
    };
  };
  const bookSiteVisit: AgentActionAdapter = async (context) => {
    try { await context.assertActive(); } catch { return { status: 'FAILED', errorCode: 'ELLIE_ACTION_LEASE_NOT_ACTIVE' }; }
    if (context.signal.aborted) return { status: 'FAILED', errorCode: 'ELLIE_ACTION_CANCELLED_BEFORE_EXECUTION' };
    const invocation = getCapabilityInvocationForAction(context.actionType);
    if (!invocation || invocation.adapterKey !== 'BOOK_SITE_VISIT' || invocation.consequenceClass !== context.consequenceClass) {
      return { status: 'FAILED', errorCode: 'ELLIE_ACTION_TYPE_NOT_SUPPORTED' };
    }
    const { data, error } = await serviceDb.rpc('execute_ellie_book_site_visit', {
      p_organization_id: context.organizationId, p_action_id: context.actionId, p_agent_run_id: context.runId,
      p_agent_step_id: context.stepId, p_run_lease_token: context.runLeaseToken,
      p_step_lease_token: context.stepLeaseToken, p_execution_idempotency_key: context.executionIdempotencyKey,
    });
    // The database raised this itself and undid everything, so no visit was booked and nobody was told.
    // NATIVE_VISIT_ALREADY_SAVED is not one of these: it means an earlier attempt did book it.
    const refused = error && (error.code === '42501' || error.code === 'P0001') ? /^(?:NATIVE_VISIT|SERVICE_VISIT|WORK_VISIT|NATIVE_CUSTOMER|ELLIE)_[A-Z_]+/.exec(error.message)?.[0] : undefined;
    if (refused && refused !== 'NATIVE_VISIT_ALREADY_SAVED') {
      return { status: 'FAILED', errorCode: refused.slice(0, 100), errorSummary: 'The approved visit could no longer be booked as it was reviewed.' };
    }
    const result = data as Record<string, unknown> | null;
    if (error || !result || typeof result !== 'object' || result.status !== 'CREATED' || typeof result.visit_id !== 'string' ||
        result.action_id !== context.actionId || result.verification_required !== true) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'ELLIE_SITE_VISIT_OUTCOME_UNKNOWN' };
    }
    // The alert is already in the technician's Enerlectra. This only rings a phone, and never undoes the booking.
    await sendPhoneAlerts(serviceDb, context.organizationId).catch(() => 0);
    return {
      status: 'SUCCEEDED', resultCode: 'SITE_VISIT_SENT', resultSummary: 'Site visit booked and sent through the approved native operation.',
      externalSystem: 'enerlectra', externalReference: result.visit_id,
      evidence: { visitId: result.visit_id, actionId: context.actionId, verificationRequired: true },
    };
  };
  const attachSupportEvidence: AgentActionAdapter = async (context) => {
    if (process.env.PLATFORM_ELLIE_NATIVE_OPERATION_PLANNING_ENABLED !== 'true' ||
        context.actionType !== 'ATTACH_SUPPORT_EVIDENCE' || context.consequenceClass !== 'OPERATIONAL') {
      return { status: 'FAILED', errorCode: 'NATIVE_SUPPORT_EVIDENCE_EXECUTION_UNAVAILABLE' };
    }
    await context.assertActive();
    if (context.signal.aborted) return { status: 'FAILED', errorCode: 'ELLIE_ACTION_CANCELLED_BEFORE_EXECUTION' };
    const { data, error } = await serviceDb.rpc('execute_ellie_attach_support_evidence', {
      p_organization_id: context.organizationId, p_action_id: context.actionId, p_agent_run_id: context.runId,
      p_agent_step_id: context.stepId, p_run_lease_token: context.runLeaseToken,
      p_step_lease_token: context.stepLeaseToken, p_execution_idempotency_key: context.executionIdempotencyKey,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data) ||
        data.actionId !== context.actionId || data.caseId !== context.target.caseId ||
        typeof data.evidenceLinkId !== 'string' || typeof data.duplicate !== 'boolean' || data.verificationRequired !== true) {
      return { status: 'EXECUTION_UNKNOWN', errorCode: 'NATIVE_SUPPORT_EVIDENCE_RESULT_UNCONFIRMED' };
    }
    return { status:'SUCCEEDED', resultCode: data.duplicate ? 'SUPPORT_EVIDENCE_ALREADY_LINKED' : 'SUPPORT_EVIDENCE_ATTACHED',
      resultSummary: 'The evidence link exists on the native Support case. No case outcome was changed.',
      externalSystem: 'enerlectra', externalReference: data.evidenceLinkId,
      evidence: { supportCaseId: data.caseId, evidenceLinkId: data.evidenceLinkId, duplicate:data.duplicate, verificationRequired:true },
    };
  };
  return { CREATE_FOLLOW_UP_WORK_ITEM: createFollowUp, CREATE_CUSTOMER: createCustomer, CREATE_PURCHASE_ORDER_DRAFT: draftPurchaseOrder, BOOK_SITE_VISIT: bookSiteVisit, ATTACH_SUPPORT_EVIDENCE: attachSupportEvidence };
}
