import { VISIT_PROBLEMS } from '../services/ellieVisitBooking.js';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  authorizeAction,
  createAction,
  normalizeActionScope,
  type CreateActionInput,
  createHumanAttempt,
  transitionAction,
  transitionAttempt,
} from '../services/actions.js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { createRequestScopedSupabaseClient } from '../platform/supabase/request-client.js';
import { CapabilityInvocationError, getCapabilityInvocationForAction, resolveCapabilityInvocation, validateCapabilityInvocationTarget } from '../services/capabilityInvocationRegistry.js';

import { reviewedNativeOperationsEnabled } from '../services/nativeOperationRollout.js';

type RouteRequest = Request & { requestId?: string };

const PERMISSIONS = {
  create: 'action.create',
  authorize: 'action.authorize',
  execute: 'work.execute',
} as const;

function accessToken(req: Request): string {
  const value = req.headers.authorization;
  return value?.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

function scopedClient(req: Request) {
  return createRequestScopedSupabaseClient(accessToken(req));
}

function requirePermission(permissions: readonly string[], permission: string) {
  if (!permissions.includes(permission)) {
    const error = new Error(`MISSING_PERMISSION:${permission}`);
    error.name = 'AuthorizationError';
    throw error;
  }
}

function handleError(error: unknown, res: Response, fallback: string) {
  if (error instanceof TenantContextError) {
    const status = error.code === 'UNAUTHENTICATED' ? 401 : 403;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith('MISSING_PERMISSION:')) {
    return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: message.slice(18) });
  }
  if (message === 'ACTION_IDEMPOTENCY_CONFLICT') return res.status(409).json({ error: 'This request key belongs to a different action.', code: message });
  if (message === 'ACTION_SCOPE_TARGET_INVALID' || message === 'ACTION_IDEMPOTENCY_KEY_INVALID') return res.status(422).json({ error: 'The action target or request key is invalid.', code: message });
  if (message.includes('NATIVE_CUSTOMER_CAPABILITY_NOT_ENABLED') || message.includes('NATIVE_PURCHASE_CAPABILITY_NOT_ENABLED')) return res.status(409).json({ error: 'Turn on this business operation before requesting it.', code: 'CAPABILITY_NOT_ENABLED' });
  if (['NATIVE_CUSTOMER_REVIEW_REQUIRED', 'NATIVE_ACTION_REVIEW_REQUIRED'].includes(message)) {
    return res.status(409).json({ error: 'Review and decide this request in Approval requests.', code: message });
  }
  const known = [
    'WORK_ITEM_NOT_FOUND',
    'WORK_ITEM_TERMINAL',
    'WORK_ITEM_RESPONSIBILITY_SCOPE_REQUIRED',
    'ACTION_NOT_FOUND',
    'ACTION_NOT_AUTHORIZABLE',
    'ACTION_CREATE_PERMISSION_REQUIRED',
    'ACTION_AUTHORIZE_PERMISSION_REQUIRED',
    'WORK_EXECUTE_PERMISSION_REQUIRED',
    'ACTIVE_ACTOR_REQUIRED',
    'ACTION_REQUESTER_MUST_BE_CURRENT_ACTOR',
    'AUTHORIZED_BY_MUST_BE_CURRENT_ACTOR',
    'AUTHORIZED_ACTION_FIELDS_IMMUTABLE',
    'ACTION_TERMINAL_IMMUTABLE',
    'INVALID_ACTION_TRANSITION',
    'ACTION_NOT_EXECUTABLE',
    'NATIVE_CUSTOMER_SYSTEM_EXECUTION_REQUIRED', 'NATIVE_PURCHASE_SYSTEM_EXECUTION_REQUIRED',
    'NATIVE_CUSTOMER_PERMISSION_REQUIRED',
    'NATIVE_CUSTOMER_ACTOR_NOT_ACTIVE_MEMBER',
    'NATIVE_CUSTOMER_ACTION_CONTRACT_INVALID', 'NATIVE_PURCHASE_ACTION_CONTRACT_INVALID', 'NATIVE_PURCHASE_TARGET_INVALID', 'NATIVE_PURCHASE_TARGET_CHANGED',
    'ATTEMPT_NOT_FOUND',
    'HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR',
    'ATTEMPT_IDENTITY_IMMUTABLE',
    'ATTEMPT_TERMINAL_IMMUTABLE',
    'INVALID_ATTEMPT_TRANSITION',
    'ATTEMPT_TERMINAL_IMMUTABLE',
  ];
  const code = known.find((value) => message.includes(value));
  if (code) return res.status(403).json({ error: 'Forbidden', code });
  if (message.includes('NATIVE_VISIT_')) {
    const code = Object.keys(VISIT_PROBLEMS).find(key => message.includes(key)) ?? /NATIVE_VISIT_[A-Z_]+/.exec(message)![0];
    if (code === 'NATIVE_VISIT_CAPABILITY_NOT_ENABLED') return res.status(409).json({ error: 'Turn on this business operation in Settings before requesting it.', code });
    // The words in the list are for the person approving. Here the request itself was never accepted.
    return res.status(409).json({ error: 'That visit does not match the current job, place, person or time. Nothing was saved.', code });
  }
  return res.status(500).json({ error: fallback, code: 'ACTION_BOUNDARY_FAILED' });
}

export function createActionsRouter(authDb: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(authDb);

  async function tenant(req: RouteRequest, requiredPermission?: string) {
    return resolver.resolve({
      accessToken: accessToken(req),
      requiredPermission,
      organizationId:
        typeof req.headers['x-organization-id'] === 'string'
          ? req.headers['x-organization-id']
          : undefined,
      correlationId:
        typeof req.headers['x-correlation-id'] === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.headers['x-correlation-id'])
          ? req.headers['x-correlation-id']
          : crypto.randomUUID(),
      requestId: req.requestId ?? crypto.randomUUID(),
      source: 'api',
    });
  }

  router.post('/', async (req: RouteRequest, res: Response) => {
    try {
      const t = await tenant(req);
      requirePermission(t.permissions, PERMISSIONS.create);
      const b = req.body ?? {};
      const hasCapabilityInvocation = b.capabilityKey !== undefined || b.operationKey !== undefined;
      let invocationScope: 'WORK_ITEM' | 'ORGANIZATION' | undefined;
      let invocationScopeKey: string | undefined;
      let actionType = b.actionType;
      let consequenceClass: CreateActionInput['consequenceClass'] | undefined = typeof b.consequenceClass === 'string' ? b.consequenceClass as CreateActionInput['consequenceClass'] : undefined;
      let metadata: Record<string, unknown> = b.metadata && typeof b.metadata === 'object' && !Array.isArray(b.metadata) ? { ...b.metadata } : {};
      if (!hasCapabilityInvocation && typeof actionType === 'string' && getCapabilityInvocationForAction(actionType)) {
        return res.status(422).json({ error: 'Registered executable actions must use the capability invocation contract', code: 'CAPABILITY_INVOCATION_REQUIRED' });
      }
      let target: Record<string, unknown> = b.target && typeof b.target === 'object' && !Array.isArray(b.target) ? { ...b.target } : {};
      if (hasCapabilityInvocation) {
        let definition: ReturnType<typeof resolveCapabilityInvocation>;
        try {
          definition = resolveCapabilityInvocation({ capabilityKey: b.capabilityKey, operationKey: b.operationKey }, t.permissions);
        } catch (error) {
          if (error instanceof CapabilityInvocationError) {
            return res.status(error.code === 'CAPABILITY_PERMISSION_REQUIRED' ? 403 : 422).json({ error: error.code, code: error.code });
          }
          throw error;
        }
        if (definition.approvalTargetRequired && !reviewedNativeOperationsEnabled()) {
          return res.status(409).json({ error: 'This operation is not available in this deployment yet.', code: 'REVIEWED_NATIVE_OPERATION_ROLLOUT_PAUSED' });
        }
        if (actionType !== undefined && actionType !== definition.actionType) {
          return res.status(400).json({ error: 'Action type conflicts with the registered capability operation', code: 'CAPABILITY_ACTION_TYPE_MISMATCH' });
        }
        if (definition.nativeCapabilityKey && t.operatingContext.capabilityStatuses?.[definition.nativeCapabilityKey] !== 'ENABLED') {
          return res.status(409).json({ error: 'Turn on this business operation in Settings before requesting it.', code: 'CAPABILITY_NOT_ENABLED' });
        }
        if (consequenceClass !== undefined && consequenceClass !== definition.consequenceClass) {
          return res.status(400).json({ error: 'Consequence class conflicts with the registered capability operation', code: 'CAPABILITY_CONSEQUENCE_MISMATCH' });
        }
        try {
          target = validateCapabilityInvocationTarget(definition, b.target);
        } catch (error) {
          if (error instanceof CapabilityInvocationError) return res.status(422).json({ error: error.code, code: error.code });
          throw error;
        }
        invocationScope = definition.actionScope ?? 'WORK_ITEM';
        invocationScopeKey = definition.organizationScopeKey;
        actionType = definition.actionType;
        consequenceClass = definition.consequenceClass;
        metadata = { ...metadata, capabilityInvocation: { capabilityKey: definition.capabilityKey, operationKey: definition.operationKey, contractVersion: definition.version } };
      }
      if (typeof actionType !== 'string' || typeof consequenceClass !== 'string') {
        return res.status(400).json({ error: 'Action details and a work item or organisation scope are required.' });
      }
      const scope = normalizeActionScope({ workItemId: b.workItemId, scope: b.scope });
      if (invocationScope && invocationScope !== scope.type) return res.status(422).json({ error: 'This operation requires a different action scope.', code: 'CAPABILITY_ACTION_SCOPE_MISMATCH' });
      if (invocationScopeKey && (scope.type !== 'ORGANIZATION' || scope.key !== invocationScopeKey)) return res.status(422).json({ error: 'This operation requires its registered business area.', code: 'CAPABILITY_ACTION_SCOPE_MISMATCH' });
      const data = await createAction(scopedClient(req), t, {
        workItemId: scope.type === 'WORK_ITEM' ? scope.workItemId : undefined,
        scope: scope.type === 'ORGANIZATION' ? { type: 'ORGANIZATION', key: scope.key } : undefined,
        actionType, consequenceClass, target, metadata, idempotencyKey: b.idempotencyKey,
      });
      return res.status(201).json({
        success: true, action: data, actorId: t.actorId, organizationId: t.organizationId, correlationId: t.correlationId,
        ...(hasCapabilityInvocation ? { capabilityInvocation: metadata.capabilityInvocation } : {}),
      });
    } catch (e) {
      return handleError(e, res, 'Failed to create Action');
    }
  });

  router.post('/:id/authorize', async (req: RouteRequest, res: Response) => {
    try {
      const t = await tenant(req, PERMISSIONS.authorize);
      requirePermission(t.permissions, PERMISSIONS.authorize);
      const data = await authorizeAction(scopedClient(req), t, req.params.id);
      return res.json({ success: true, action: data, actorId: t.actorId, organizationId: t.organizationId });
    } catch (e) {
      return handleError(e, res, 'Failed to authorize Action');
    }
  });

  router.post('/:id/transition', async (req: RouteRequest, res: Response) => {
    try {
      const t = await tenant(req);
      const status = req.body?.status;
      if (!['EXECUTING', 'SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN', 'CANCELLED'].includes(status)) {
        return res.status(400).json({ error: 'Invalid Action transition status' });
      }
      const data = await transitionAction(scopedClient(req), t, req.params.id, status);
      return res.json({ success: true, action: data, actorId: t.actorId, organizationId: t.organizationId });
    } catch (e) {
      return handleError(e, res, 'Failed to transition Action');
    }
  });

  router.post('/:id/attempts', async (req: RouteRequest, res: Response) => {
    try {
      const t = await tenant(req);
      requirePermission(t.permissions, PERMISSIONS.execute);
      const b = req.body ?? {};
      if (!Number.isInteger(b.attemptNumber) || b.attemptNumber < 1 || typeof b.executionIdempotencyKey !== 'string') {
        return res.status(400).json({ error: 'attemptNumber and executionIdempotencyKey are required' });
      }
      const data = await createHumanAttempt(scopedClient(req), t, {
        actionId: req.params.id,
        attemptNumber: b.attemptNumber,
        executionIdempotencyKey: b.executionIdempotencyKey,
        metadata: b.metadata,
      });
      return res.status(201).json({ success: true, attempt: data, actorId: t.actorId, organizationId: t.organizationId });
    } catch (e) {
      return handleError(e, res, 'Failed to create Action attempt');
    }
  });

  router.post('/:id/attempts/:attemptId/transition', async (req: RouteRequest, res: Response) => {
    try {
      const t = await tenant(req);
      requirePermission(t.permissions, PERMISSIONS.execute);
      const status = req.body?.status;
      if (!['EXECUTING', 'SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN', 'CANCELLED'].includes(status)) {
        return res.status(400).json({ error: 'Invalid Attempt transition status' });
      }
      const data = await transitionAttempt(scopedClient(req), t, req.params.attemptId, status, req.body?.result);
      return res.json({ success: true, attempt: data, actorId: t.actorId, organizationId: t.organizationId });
    } catch (e) {
      return handleError(e, res, 'Failed to transition Action attempt');
    }
  });

  return router;
}
