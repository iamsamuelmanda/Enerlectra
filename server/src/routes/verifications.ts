import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';
import { validateCaseResolutionEvidence } from '../services/verificationOutcomeEvidence.js';

const VERIFICATION_TYPES = [
  'OPERATOR_CONFIRMATION',
  'TECHNICIAN_CONFIRMATION',
  'CUSTOMER_CONFIRMATION',
  'TELEMETRY',
  'METER_READING',
  'PAYMENT_CONFIRMATION',
  'SYSTEM_STATE',
] as const;
const STATUSES = ['VERIFIED', 'PARTIAL', 'FAILED', 'REOPENED'] as const;

function bearer(req: Request): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

export function createVerificationsRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.post('/', async (req: any, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
        sourceIp: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });

      if (!tenant.permissions.includes('verification.write')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'verification.write' });
      }

      const b = req.body ?? {};
      if (!VERIFICATION_TYPES.includes(b.verificationType)) {
        return res.status(400).json({ error: 'Invalid verificationType' });
      }
      if (!STATUSES.includes(b.status)) {
        return res.status(400).json({ error: 'Invalid verification status' });
      }
      if (!b.situationId && !b.workItemId && !b.actionId) {
        return res.status(400).json({ error: 'situationId, workItemId or actionId is required' });
      }

      if (b.agentExecutionReceiptId !== undefined && (
        typeof b.agentExecutionReceiptId !== 'string' || b.status !== 'VERIFIED' || !b.actionId
        || !b.observationId
      )) {
        return res.status(400).json({ error: 'Receipt linkage requires a successful action verification with canonical observation or event evidence' });
      }

      const evidenceBlock = await validateCaseResolutionEvidence(db, tenant.organizationId, b);
      if (evidenceBlock) {
        return res.status(422).json({
          code: evidenceBlock,
          error: evidenceBlock === 'PAYMENT_IS_NOT_CASE_OUTCOME'
            ? 'Record the payment in Payment Reconciliation or Collections. To close this case, use evidence of the actual outcome.'
            : 'A valid outcome observation and any cited event must be available in this organisation.',
        });
      }

      const { data, error } = await db.rpc('record_operational_verification', {
        p_organization_id: tenant.organizationId,
        p_actor_id: tenant.actorId,
        p_situation_id: b.situationId ?? null,
        p_work_item_id: b.workItemId ?? null,
        p_action_id: b.actionId ?? null,
        p_verification_type: b.verificationType,
        p_status: b.status,
        p_result: typeof b.result === 'object' && b.result !== null ? b.result : { summary: String(b.result ?? '') },
        p_observation_id: b.observationId ?? null,
        p_event_id: b.eventId ?? null,
      });

      if (error) {
        const code = error.message.match(/(ORGANIZATION_AND_ACTOR_REQUIRED|ACTOR_NOT_ACTIVE_MEMBER|VERIFICATION_WRITE_PERMISSION_REQUIRED|VERIFICATION_TARGET_REQUIRED|SITUATION_NOT_FOUND|WORK_ITEM_NOT_FOUND|ACTION_NOT_FOUND|WORK_SITUATION_TARGET_MISMATCH|ACTION_WORK_TARGET_MISMATCH|ACTION_SITUATION_TARGET_MISMATCH|INVALID_VERIFICATION_TYPE|INVALID_VERIFICATION_STATUS|VERIFICATION_OUTCOME_EVIDENCE_REQUIRED|VERIFICATION_EVIDENCE_NOT_FOUND|VERIFICATION_SITUATION_REQUIRED|VERIFICATION_EVENT_NOT_FOUND|VERIFICATION_ACTION_NOT_SUCCESSFUL|VERIFICATION_WORK_NOT_COMPLETED|VERIFICATION_RESULT_INVALID|VERIFICATION_EXECUTION_RECEIPT_REQUIRED|VERIFICATION_VERIFIER_NOT_INDEPENDENT)/)?.[1];
        const clientErrorCodes = new Set([
          'VERIFICATION_TARGET_REQUIRED', 'SITUATION_NOT_FOUND', 'WORK_ITEM_NOT_FOUND',
          'ACTION_NOT_FOUND', 'WORK_SITUATION_TARGET_MISMATCH', 'ACTION_WORK_TARGET_MISMATCH',
          'ACTION_SITUATION_TARGET_MISMATCH', 'INVALID_VERIFICATION_TYPE', 'INVALID_VERIFICATION_STATUS',
          'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED', 'VERIFICATION_EVIDENCE_NOT_FOUND',
          'VERIFICATION_SITUATION_REQUIRED', 'VERIFICATION_EVENT_NOT_FOUND',
          'VERIFICATION_ACTION_NOT_SUCCESSFUL', 'VERIFICATION_WORK_NOT_COMPLETED',
          'VERIFICATION_RESULT_INVALID', 'VERIFICATION_EXECUTION_RECEIPT_REQUIRED',
        ]);
        const status = code && clientErrorCodes.has(code) ? 422
          : code === 'ACTOR_NOT_ACTIVE_MEMBER' || code === 'VERIFICATION_WRITE_PERMISSION_REQUIRED' || code === 'VERIFICATION_VERIFIER_NOT_INDEPENDENT' ? 403
          : 500;
        return res.status(status).json({
          error: status === 403 ? 'Forbidden' : status === 422 ? 'Verification target or evidence is invalid' : 'Verification failed',
          code: code ?? 'VERIFICATION_FAILED',
        });
      }

      const verification = Array.isArray(data) ? data[0] : data;
      let receiptVerificationLink: { status: 'LINKED' | 'ALREADY_LINKED' | 'PENDING'; code?: string } | null = null;
      if (b.agentExecutionReceiptId !== undefined) {
        if (typeof verification?.verification_id !== 'string') {
          receiptVerificationLink = { status: 'PENDING', code: 'VERIFICATION_ID_UNAVAILABLE' };
        } else {
          const linked = await db.rpc('link_agent_execution_receipt_verification', {
            p_organization_id: tenant.organizationId,
            p_receipt_id: b.agentExecutionReceiptId,
            p_verification_id: verification.verification_id,
            p_verified_by_actor_id: tenant.actorId,
          });
          receiptVerificationLink = linked.error
            ? { status: 'PENDING', code: 'RECEIPT_VERIFICATION_LINK_FAILED' }
            : { status: linked.data === 'ALREADY_LINKED' ? 'ALREADY_LINKED' : 'LINKED' };
        }
      }
      await recordAudit(db, {
        organizationId: tenant.organizationId,
        actorId: tenant.actorId,
        action: 'OPERATIONAL_VERIFICATION_RECORDED',
        resourceType: verification?.situation_id ? 'SITUATION' : 'VERIFICATION',
        resourceId: verification?.situation_id ?? verification?.verification_id ?? null,
        outcome: 'SUCCESS',
        correlationId: tenant.correlationId,
        requestId: tenant.requestId,
        source: tenant.source,
        sourceIp: tenant.sourceIp,
        userAgent: tenant.userAgent,
        metadata: { verificationId: verification?.verification_id, status: verification?.verification_status, verificationType: b.verificationType, receiptVerificationLink },
      });

      return res.status(201).json({
        success: true,
        verification,
        receiptVerificationLink,
        actorId: tenant.actorId,
        organizationId: tenant.organizationId,
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to record verification' });
    }
  });


  router.post('/:verificationId/agent-receipts/:receiptId', async (req: any, res: Response) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
        sourceIp: req.ip ?? null,
        userAgent: req.get('user-agent') ?? null,
      });
      if (!tenant.permissions.includes('verification.write')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'verification.write' });
      }
      const { data, error } = await db.rpc('link_agent_execution_receipt_verification', {
        p_organization_id: tenant.organizationId,
        p_receipt_id: req.params.receiptId,
        p_verification_id: req.params.verificationId,
        p_verified_by_actor_id: tenant.actorId,
      });
      if (error) {
        const code = error.message.match(/(AGENT_EXECUTION_RECEIPT_NOT_FOUND|AGENT_RECEIPT_NOT_SUCCESSFUL|AGENT_RECEIPT_VERIFICATION_NOT_FOUND|AGENT_RECEIPT_INDEPENDENT_VERIFICATION_REQUIRED|AGENT_RECEIPT_VERIFICATION_EVIDENCE_TENANT_MISMATCH|AGENT_RECEIPT_ACTION_NOT_SUCCESSFUL|AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT|AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED|AGENT_RECEIPT_ALREADY_LINKED_TO_DIFFERENT_VERIFICATION)/)?.[1] ?? 'AGENT_RECEIPT_VERIFICATION_LINK_FAILED';
        return res.status(['AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED','AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT'].includes(code) ? 403 : 422).json({ error: 'Receipt verification link failed', code });
      }
      return res.json({ success: true, receiptVerificationLink: { status: data }, actorId: tenant.actorId, organizationId: tenant.organizationId });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Receipt verification link failed', code: 'AGENT_RECEIPT_VERIFICATION_LINK_FAILED' });
    }
  });

  return router;
}

export default createVerificationsRouter;
