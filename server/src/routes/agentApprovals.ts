import { VISIT_PROBLEMS } from '../services/ellieVisitBooking.js';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { createRequestScopedSupabaseClient } from '../platform/supabase/request-client.js';
import { parseSupportEvidenceReviewTarget } from '../services/nativeEvidenceOperations.js';
import { decideAgentApproval } from '../services/agentRuntimeStore.js';
import { canApproveEllieRequest } from '../services/agentApprovalAvailability.js';
import { getCapabilityInvocationForAction, hasCapabilityInvocationBinding, validateCapabilityInvocationTarget } from '../services/capabilityInvocationRegistry.js';

type RouteRequest = Request & { requestId?: string };

function accessToken(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function handleError(error: unknown, res: Response) {
  if (error instanceof TenantContextError) {
    return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
      .json({ error: error.message, code: error.code });
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('MISSING_PERMISSION:')) {
    return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'action.authorize' });
  }
  if (message.includes('AGENT_APPROVAL_TARGET_CHANGED')) return res.status(409).json({ error: 'The details changed. Refresh and review them again.', code: 'AGENT_APPROVAL_TARGET_CHANGED' });
  if (['AGENT_APPROVAL_TARGET_REVIEW_REQUIRED', 'AGENT_APPROVAL_ACTION_CONTRACT_INVALID', 'AGENT_APPROVAL_INVALID_TARGET', 'AGENT_APPROVAL_INVALID_REASON'].some(code => message.includes(code))) {
    return res.status(422).json({ error: 'Review the current request details before approving.', code: 'AGENT_APPROVAL_REVIEW_REQUIRED' });
  }
  if (message.includes('AGENT_APPROVAL_CAPABILITY_NOT_ENABLED')) return res.status(409).json({ error: 'That work area is no longer turned on. Ask an administrator to review the business settings.', code: 'AGENT_APPROVAL_CAPABILITY_NOT_ENABLED' });
  const visitProblem = Object.keys(VISIT_PROBLEMS).find(key => message.includes(key));
  if (visitProblem) return res.status(409).json({ error: VISIT_PROBLEMS[visitProblem], code: visitProblem });
  if (message === 'AGENT_APPROVAL_BUSY') return res.status(503).json({ error: 'Your decision was not saved because the system is busy. Try again in a moment.', code: 'AGENT_APPROVAL_BUSY' });
  if (message === 'EVIDENCE_REFERENCE_INVALID') return res.status(400).json({ code: message });
  const known = [
    'ACTIVE_ACTOR_REQUIRED', 'ACTIVE_ORG_MEMBERSHIP_REQUIRED', 'NATIVE_CUSTOMER_PERMISSION_REQUIRED', 'NATIVE_CUSTOMER_ACTOR_NOT_ACTIVE_MEMBER',
    'ACTION_AUTHORIZE_PERMISSION_REQUIRED', 'AGENT_APPROVAL_SEPARATION_OF_DUTIES_REQUIRED',
    'AGENT_RUN_NOT_WAITING_FOR_APPROVAL', 'AGENT_APPROVAL_ACTION_NOT_FOUND',
    'ACTION_NOT_AUTHORIZABLE', 'INVALID_AGENT_APPROVAL_DECISION',
  ];
  const code = known.find(value => message.includes(value));
  if (code) return res.status(403).json({ error: 'Forbidden', code });
  return res.status(500).json({ error: 'Agent approval decision failed', code: 'AGENT_APPROVAL_DECISION_FAILED' });
}

export function createAgentApprovalsRouter(authDb: SupabaseClient, serviceDb: SupabaseClient = authDb): Router {
  const router = Router();
  const resolver = createTenantContextResolver(authDb);

  router.get('/', async (req: RouteRequest, res: Response) => {
    try {
      const token = accessToken(req);
      const tenant = await resolver.resolve({
        accessToken: token,
        organizationId: typeof req.headers['x-organization-id'] === 'string'
          ? req.headers['x-organization-id'] : undefined,
        correlationId: crypto.randomUUID(),
        requestId: req.requestId ?? crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('action.authorize')) {
        throw new Error('MISSING_PERMISSION:action.authorize');
      }
      const signal = req.query?.view === 'signal';
      const { data, error } = await serviceDb.from('agent_approval_requests')
        .select('id,agent_run_id,action_id,consequence_class,status,reason,expires_at,created_at,requested_by_actor_id,agent_step_id')
        .eq('organization_id', tenant.organizationId)
        .eq('status', 'PENDING')
        .order('created_at', { ascending: true })
        .limit(100);
      if (error) {
        return res.status(500).json({ error: 'Approval queue could not be loaded', code: 'APPROVAL_QUEUE_FAILED' });
      }
      const rows = data ?? [];
      const runIds = [...new Set(rows.map((row: any) => row.agent_run_id).filter(Boolean))];
      const actionIds = [...new Set(rows.map((row: any) => row.action_id).filter(Boolean))];
      const stepIds = signal ? [...new Set(rows.map((row: any) => row.agent_step_id).filter(Boolean))] : [];
      const [runsResult, actionsResult, stepsResult] = await Promise.all([
        runIds.length ? serviceDb.from('agent_runs').select('id,objective,agent_key,status,requested_by_actor_id').eq('organization_id', tenant.organizationId).in('id', runIds) : Promise.resolve({ data: [], error: null }),
        actionIds.length ? serviceDb.from('actions').select('id,action_type,status,target,metadata,scope_type,scope_key,work_item_id,requested_by_actor_id,consequence_class').eq('organization_id', tenant.organizationId).in('id', actionIds) : Promise.resolve({ data: [], error: null }),
        stepIds.length ? serviceDb.from('agent_steps').select('id,agent_run_id,status').eq('organization_id', tenant.organizationId).in('id', stepIds) : Promise.resolve({ data: [], error: null }),
      ]);
      if (runsResult.error || actionsResult.error || stepsResult.error) {
        return res.status(500).json({ error: 'Approval context could not be loaded', code: 'APPROVAL_CONTEXT_FAILED' });
      }
      const customerEnabled = tenant.operatingContext.capabilities.includes('CUSTOMER_MANAGEMENT');
      const runById = new Map((runsResult.data ?? []).map((row: any) => [row.id, row]));
      const canReviewEvidence = tenant.permissions.includes('customer.read') && tenant.permissions.includes('communication.read');
      const actionById = new Map((actionsResult.data ?? []).map((row: any) => [row.id, row]));
      const approvals = rows.map((row: any) => {
          const run = runById.get(row.agent_run_id) as any;
          const action = actionById.get(row.action_id) as any;
          const definition = action ? getCapabilityInvocationForAction(action.action_type) : null;
          const nativeCustomer = action?.action_type === 'CREATE_CUSTOMER' || action?.metadata?.capabilityInvocation?.capabilityKey === 'enerlectra.customers';
          const draftOrder = action?.action_type === 'CREATE_PURCHASE_ORDER_DRAFT' || action?.metadata?.capabilityInvocation?.capabilityKey === 'enerlectra.purchasing';
          const siteVisit = action?.action_type === 'BOOK_SITE_VISIT' || action?.metadata?.capabilityInvocation?.capabilityKey === 'enerlectra.field_service';
          let orderDetails: Record<string, unknown> | undefined;
          let visitDetails: Record<string, unknown> | undefined;
          const ownRequest = [row.requested_by_actor_id, run?.requested_by_actor_id, action?.requested_by_actor_id].includes(tenant.actorId);
          const expired = !!row.expires_at && Date.parse(row.expires_at) <= Date.now();
          const decisionReady = !!run && run.status === 'WAITING_APPROVAL' && !ownRequest && !expired;
          let blockedReason = ownRequest ? 'Another authorised colleague must review this request.' : expired ? 'This request has expired.' : !decisionReady ? 'This request is no longer awaiting a decision.' : null;
          let customerDetails: Record<string, unknown> | undefined;
          let supportDetails: ReturnType<typeof parseSupportEvidenceReviewTarget> | undefined;
          let expectedActionTarget: Record<string, unknown> | undefined;
          let canApprove = decisionReady && (action ? action.status === 'PROPOSED' : !row.action_id);
          if (nativeCustomer) {
            const canRead = !!definition?.approvalReadPermissions?.every(permission => tenant.permissions.includes(permission));
            const contractValid = definition?.approvalTargetRequired && hasCapabilityInvocationBinding(action.metadata, definition) &&
              action.scope_type === definition.actionScope && action.scope_key === definition.organizationScopeKey &&
              action.work_item_id === null && action.consequence_class === definition.consequenceClass;
            if (canRead && contractValid) {
              try {
                customerDetails = validateCapabilityInvocationTarget(definition!, action.target);
                expectedActionTarget = action.target;
              } catch { blockedReason ??= 'The customer details need to be corrected by the requester.'; }
            }
            if (!canRead) blockedReason ??= 'Customer access is required to review these details. You can decline the request or ask an administrator for access.';
            else if (!contractValid) blockedReason ??= 'This request needs to be corrected by the requester.';
            else if (!customerEnabled) blockedReason ??= 'Customer management is no longer enabled.';
            canApprove = canApprove && !!customerDetails && customerEnabled;
          }
          if (draftOrder) {
            const canRead = !!definition?.approvalReadPermissions?.every(permission => tenant.permissions.includes(permission));
            const stockEnabled = tenant.operatingContext.capabilities.includes('STOCK');
            if (canRead && definition?.approvalTargetRequired && hasCapabilityInvocationBinding(action.metadata, definition) &&
                action.scope_type === definition.actionScope && action.scope_key === definition.organizationScopeKey &&
                action.work_item_id === null && action.consequence_class === definition.consequenceClass) {
              try {
                orderDetails = validateCapabilityInvocationTarget(definition, action.target);
                expectedActionTarget = action.target;
              } catch { /* An invalid order stays unavailable for approval. */ }
            }
            blockedReason ??= !canRead ? 'Purchasing access is required to review this order.' : !orderDetails ? 'This request needs to be corrected by the requester.' : !stockEnabled ? 'Stock is no longer turned on.' : null;
            canApprove = canApprove && !!orderDetails && stockEnabled;
          }
          if (siteVisit) {
            const canRead = !!definition?.approvalReadPermissions?.every(permission => tenant.permissions.includes(permission));
            const visitsEnabled = tenant.operatingContext.capabilities.includes('FIELD_SERVICE');
            if (canRead && definition?.approvalTargetRequired && hasCapabilityInvocationBinding(action.metadata, definition) &&
                action.scope_type === definition.actionScope && action.scope_key === definition.organizationScopeKey &&
                action.work_item_id === null && action.consequence_class === definition.consequenceClass) {
              try {
                visitDetails = validateCapabilityInvocationTarget(definition, action.target);
                expectedActionTarget = action.target;
              } catch { /* An invalid visit stays unavailable for approval. */ }
            }
            const passed = Boolean(visitDetails) && Date.parse(String(visitDetails!.scheduledStart)) <= Date.now();
            blockedReason ??= !canRead ? 'Access to customers and sites is required to review this visit.' : !visitDetails ? 'This request needs to be corrected by the requester.' : !visitsEnabled ? 'Service & repair jobs is no longer turned on.' : passed ? VISIT_PROBLEMS.NATIVE_VISIT_TIME_PASSED : null;
            canApprove = canApprove && !!visitDetails && visitsEnabled && !passed;
          }
          const supportEvidence = action?.action_type === 'ATTACH_SUPPORT_EVIDENCE';
          if (supportEvidence) {
            const supportEnabled = tenant.operatingContext.capabilities.includes('CUSTOMER_SUPPORT');
            if (canReviewEvidence && supportEnabled && definition && hasCapabilityInvocationBinding(action.metadata, definition) &&
                action.scope_type === 'ORGANIZATION' && action.work_item_id === null && action.consequence_class === definition.consequenceClass) {
              try {
                const target = parseSupportEvidenceReviewTarget(action.target);
                if (action.scope_key === 'customer-support:' + target.caseId) {
                  supportDetails = target;
                  expectedActionTarget = target;
                }
              } catch { /* Invalid target remains unavailable for approval. */ }
            }
            if (!supportDetails) blockedReason ??= 'The exact support case and evidence must be available before approval.';
            canApprove = canApprove && !!supportDetails;
          }
          return {
            id: row.id, consequenceClass: row.consequence_class, status: row.status,
            reason: nativeCustomer ? 'Review the customer details before allowing Ellie to save this record.' : draftOrder ? 'Check this order before Ellie saves it as a draft. It is not sent to the supplier.' : siteVisit ? 'Check this visit. If you approve it, Ellie books it and sends it to the technician. The customer is not messaged.' : row.reason,
            expiresAt: row.expires_at, createdAt: row.created_at,
            title: definition?.approvalTitle ?? (supportEvidence ? 'Attach Support evidence' : action?.action_type === 'CREATE_FOLLOW_UP_WORK_ITEM' ? 'Create follow-up work' : 'Ellie request'),
            canApprove, canReject: decisionReady, blockedReason,
            ...(customerDetails ? { customerDetails } : {}),
            ...(orderDetails ? { orderDetails } : {}),
            ...(visitDetails ? { visitDetails } : {}),
            ...(supportDetails ? { supportDetails } : {}),
            ...(expectedActionTarget ? { expectedActionTarget } : {}),
            run: run ? { id: run.id, objective: nativeCustomer ? 'Save a customer record' : run.objective, agent_key: run.agent_key, status: run.status } : null,
            action: action ? { id: action.id, action_type: action.action_type, status: action.status } : null,
          };
      });
      if (signal) {
        const stepById = new Map((stepsResult.data ?? []).map((row: any) => [row.id, row]));
        return res.json({
          organizationId: tenant.organizationId,
          approvals: rows.flatMap((row: any, index: number) =>
            approvals[index].canApprove && canApproveEllieRequest(
              tenant.actorId, row, runById.get(row.agent_run_id), stepById.get(row.agent_step_id), actionById.get(row.action_id),
            ) ? [{ status: row.status, expiresAt: row.expires_at, canApprove: true }] : [],
          ),
        });
      }
      return res.json({ organizationId: tenant.organizationId, approvals });
    } catch (error) {
      return handleError(error, res);
    }
  });

  router.post('/:approvalId/decision', async (req: RouteRequest, res: Response) => {
    try {
      const token = accessToken(req);
      const tenant = await resolver.resolve({
        accessToken: token,
        organizationId: typeof req.headers['x-organization-id'] === 'string'
          ? req.headers['x-organization-id'] : undefined,
        correlationId: crypto.randomUUID(),
        requestId: req.requestId ?? crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('action.authorize')) {
        throw new Error('MISSING_PERMISSION:action.authorize');
      }
      const decision = req.body?.decision;
      if (decision !== 'APPROVED' && decision !== 'REJECTED') {
        return res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      }
      const suppliedTarget: unknown = req.body?.expectedActionTarget;
      if (suppliedTarget !== undefined && (!suppliedTarget || typeof suppliedTarget !== 'object' || Array.isArray(suppliedTarget))) {
        return res.status(400).json({ code: 'AGENT_APPROVAL_INVALID_TARGET' });
      }
      let expectedActionTarget = suppliedTarget as Record<string, unknown> | undefined;
      if (expectedActionTarget !== undefined && decision !== 'APPROVED') {
        return res.status(400).json({ code: 'AGENT_APPROVAL_INVALID_TARGET' });
      }
      if (expectedActionTarget && typeof expectedActionTarget === 'object' &&
          'capabilityKey' in expectedActionTarget && expectedActionTarget.capabilityKey === 'CUSTOMER_SUPPORT') {
        if (!tenant.permissions.includes('customer.read') || !tenant.permissions.includes('communication.read')) {
          return res.status(403).json({ code: 'AGENT_APPROVAL_TARGET_REVIEW_FORBIDDEN' });
        }
        expectedActionTarget = parseSupportEvidenceReviewTarget(expectedActionTarget);
      }
      const result = await decideAgentApproval(createRequestScopedSupabaseClient(token), {
        approvalId: req.params.approvalId,
        organizationId: tenant.organizationId,
        decision,
        reason: req.body?.reason,
        expectedActionTarget,
      });
      if (result.status === 'NOT_FOUND') return res.status(404).json({ error: 'This request could not be found.', code: 'AGENT_APPROVAL_NOT_FOUND' });
      if (result.status !== decision) return res.status(409).json({ error: 'This request has already changed. Refresh to see its current state.', code: 'AGENT_APPROVAL_STATE_CHANGED' });
      return res.json({ success: true, approval: result, actorId: tenant.actorId, organizationId: tenant.organizationId });
    } catch (error) {
      return handleError(error, res);
    }
  });
  return router;
}
