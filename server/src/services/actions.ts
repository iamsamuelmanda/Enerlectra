import { isDeepStrictEqual } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getCapabilityInvocationForAction } from './capabilityInvocationRegistry.js';
import type { TenantContext } from '../platform/tenant/context.js';

export type CreateActionInput = {
  workItemId?: string;
  scope?: { type: 'ORGANIZATION'; key: string };
  actionType: string;
  consequenceClass:
    | 'OBSERVATIONAL'
    | 'COMMUNICATION'
    | 'OPERATIONAL'
    | 'FINANCIAL'
    | 'PHYSICAL'
    | 'EXTERNAL_SYSTEM';
  target?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  idempotencyKey?: string;
};

export type ActionScope = { type: 'WORK_ITEM'; workItemId: string } | { type: 'ORGANIZATION'; key: string };

/** A scope describes the ledger target, never the caller's organisation or identity. */
export function normalizeActionScope(input: { workItemId?: unknown; scope?: unknown }): ActionScope {
  if (input.scope !== undefined) {
    if (!input.scope || typeof input.scope !== 'object' || Array.isArray(input.scope)) throw new Error('ACTION_SCOPE_TARGET_INVALID');
    const scope = input.scope as Record<string, unknown>;
    if (scope.type !== 'ORGANIZATION' || typeof scope.key !== 'string' || input.workItemId !== undefined ||
        Object.keys(scope).some(key => key !== 'type' && key !== 'key')) throw new Error('ACTION_SCOPE_TARGET_INVALID');
    const key = scope.key.trim();
    if (!key || key.length > 120) throw new Error('ACTION_SCOPE_TARGET_INVALID');
    return { type: 'ORGANIZATION', key };
  }
  if (typeof input.workItemId !== 'string' || !input.workItemId.trim()) throw new Error('ACTION_SCOPE_TARGET_INVALID');
  return { type: 'WORK_ITEM', workItemId: input.workItemId.trim() };
}

const ACTION_TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED']);
const ACTION_TRANSITIONS: Record<string, readonly string[]> = {
  PROPOSED: ['AUTHORIZED', 'CANCELLED'],
  AUTHORIZED: ['EXECUTING', 'CANCELLED'],
  EXECUTING: ['SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN', 'CANCELLED'],
  EXECUTION_UNKNOWN: ['EXECUTING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
};

const ATTEMPT_TRANSITIONS: Record<string, readonly string[]> = {
  CREATED: ['EXECUTING', 'CANCELLED'],
  EXECUTING: ['SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN', 'CANCELLED'],
  EXECUTION_UNKNOWN: ['EXECUTING', 'SUCCEEDED', 'FAILED', 'CANCELLED'],
};

async function loadTenantWorkItem(db: SupabaseClient, tenant: TenantContext, workItemId: string) {
  const { data, error } = await db
    .from('work_items')
    .select('id,organization_id,status,assigned_actor_id')
    .eq('id', workItemId)
    .eq('organization_id', tenant.organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('WORK_ITEM_NOT_FOUND');
  if (['COMPLETED', 'CANCELLED'].includes(data.status)) {
    throw new Error('WORK_ITEM_TERMINAL');
  }
  if (data.assigned_actor_id && data.assigned_actor_id !== tenant.actorId) {
    throw new Error('WORK_ITEM_RESPONSIBILITY_SCOPE_REQUIRED');
  }
  return data;
}

async function loadTenantAction(db: SupabaseClient, tenant: TenantContext, actionId: string) {
  const { data, error } = await db
    .from('actions')
    .select('id,organization_id,work_item_id,scope_type,scope_key,status,requested_by_actor_id,authorized_by_actor_id,consequence_class,action_type')
    .eq('id', actionId)
    .eq('organization_id', tenant.organizationId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('ACTION_NOT_FOUND');
  return data;
}

export async function createAction(
  db: SupabaseClient,
  tenant: TenantContext,
  input: CreateActionInput,
) {
  const scope = normalizeActionScope(input);
  const key = input.idempotencyKey == null ? null : input.idempotencyKey;
  if (key !== null && (typeof key !== 'string' || !key.trim() || key.length > 200)) throw new Error('ACTION_IDEMPOTENCY_KEY_INVALID');
  const target = input.target ?? {};
  const metadata = input.metadata ?? {};
  const actionType = input.actionType.trim();
  const projection = 'id,status,organization_id,work_item_id,scope_type,scope_key,requested_by_actor_id,created_at';
  const existingAction = async () => {
    if (!key) return null;
    const existing = await db.from('actions')
      .select('id,status,organization_id,work_item_id,scope_type,scope_key,requested_by_actor_id,created_at,action_type,consequence_class,target,metadata')
      .eq('organization_id', tenant.organizationId).eq('idempotency_key', key).maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    const row = existing.data;
    if (!row) return null;
    if (row.requested_by_actor_id !== tenant.actorId || row.action_type !== actionType ||
        row.consequence_class !== input.consequenceClass || row.scope_type !== scope.type ||
        (row.work_item_id ?? null) !== (scope.type === 'WORK_ITEM' ? scope.workItemId : null) ||
        (row.scope_key ?? null) !== (scope.type === 'ORGANIZATION' ? scope.key : null) ||
        !isDeepStrictEqual(row.target, target) ||
        !isDeepStrictEqual(row.metadata ?? {}, metadata)) throw new Error('ACTION_IDEMPOTENCY_CONFLICT');
    const { action_type, consequence_class, target: savedTarget, metadata: savedMetadata, ...result } = row;
    return result;
  };
  // A receipt may be recovered after its Work has finished. New actions still
  // require current responsibility; neither path executes or replays an effect.
  const recovered = await existingAction();
  if (recovered) return recovered;
  if (scope.type === 'WORK_ITEM') await loadTenantWorkItem(db, tenant, scope.workItemId);

  const { data, error } = await db.from('actions').insert({
    organization_id: tenant.organizationId,
    work_item_id: scope.type === 'WORK_ITEM' ? scope.workItemId : null,
    scope_type: scope.type,
    scope_key: scope.type === 'ORGANIZATION' ? scope.key : null,
    action_type: actionType,
    consequence_class: input.consequenceClass,
    requested_by_actor_id: tenant.actorId,
    target,
    metadata,
    idempotency_key: key,
  }).select(projection).single();
  if (error) {
    if (error.code === '23505' && key) {
      const raced = await existingAction();
      if (raced) return raced;
      // An unreadable conflicting row still means this key cannot be reused.
      throw new Error('ACTION_IDEMPOTENCY_CONFLICT');
    }
    throw new Error(error.message);
  }
  return data;
}

export async function authorizeAction(db: SupabaseClient, tenant: TenantContext, actionId: string) {
  const action = await loadTenantAction(db, tenant, actionId);
  if (action.status !== 'PROPOSED') throw new Error('ACTION_NOT_AUTHORIZABLE');
  const definition = getCapabilityInvocationForAction(action.action_type);
  if (definition?.approvalTargetRequired || definition?.internalAdmissionOnly) {
    // Do not bypass the independent, exact-target approval path for native operations.
    throw new Error(action.action_type === 'CREATE_CUSTOMER' ? 'NATIVE_CUSTOMER_REVIEW_REQUIRED' : 'NATIVE_ACTION_REVIEW_REQUIRED');
  }

  const { data, error } = await db
    .from('actions')
    .update({
      status: 'AUTHORIZED',
      authorized_by_actor_id: tenant.actorId,
    })
    .eq('id', actionId)
    .eq('organization_id', tenant.organizationId)
    .eq('status', 'PROPOSED')
    .select('id,status,authorized_by_actor_id,authorized_at')
    .single();

  if (error) throw new Error(error.message);
  return data;
}

export async function transitionAction(
  db: SupabaseClient,
  tenant: TenantContext,
  actionId: string,
  status: 'EXECUTING' | 'SUCCEEDED' | 'FAILED' | 'EXECUTION_UNKNOWN' | 'CANCELLED',
) {
  const action = await loadTenantAction(db, tenant, actionId);
  const ownOrganisationProposal = action.scope_type === 'ORGANIZATION' && action.status === 'PROPOSED' &&
    status === 'CANCELLED' && action.requested_by_actor_id === tenant.actorId;
  const permission = ownOrganisationProposal ? 'action.create' : 'work.execute';
  if (!tenant.permissions.includes(permission)) throw new Error('MISSING_PERMISSION:' + permission);
  if (ACTION_TERMINAL.has(action.status)) throw new Error('ACTION_TERMINAL_IMMUTABLE');
  if (!ACTION_TRANSITIONS[action.status]?.includes(status)) {
    throw new Error('INVALID_ACTION_TRANSITION');
  }

  const { data, error } = await db
    .from('actions')
    .update({ status })
    .eq('id', actionId)
    .eq('organization_id', tenant.organizationId)
    .eq('status', action.status)
    .select('id,status,started_at,completed_at')
    .single();

  if (error) throw new Error(error.message);
  return data;
}

export type CreateAttemptInput = {
  actionId: string;
  attemptNumber: number;
  executionIdempotencyKey: string;
  metadata?: Record<string, unknown>;
};

export async function createHumanAttempt(
  db: SupabaseClient,
  tenant: TenantContext,
  input: CreateAttemptInput,
) {
  const action = await loadTenantAction(db, tenant, input.actionId);
  if (!['AUTHORIZED', 'EXECUTING', 'EXECUTION_UNKNOWN'].includes(action.status)) {
    throw new Error('ACTION_NOT_EXECUTABLE');
  }

  const { data, error } = await db
    .from('action_attempts')
    .insert({
      organization_id: tenant.organizationId,
      action_id: input.actionId,
      attempt_number: input.attemptNumber,
      status: 'CREATED',
      executor_type: 'HUMAN',
      executor_actor_id: tenant.actorId,
      execution_idempotency_key: input.executionIdempotencyKey,
      metadata: input.metadata ?? {},
    })
    .select('id,status,attempt_number,executor_type,executor_actor_id,created_at')
    .single();

  if (error) {
    if (error.code === '23505') {
      const existing = await db
        .from('action_attempts')
        .select('id,status,attempt_number,executor_type,executor_actor_id,created_at')
        .eq('organization_id', tenant.organizationId)
        .eq('action_id', input.actionId)
        .eq('execution_idempotency_key', input.executionIdempotencyKey)
        .maybeSingle();
      if (existing.error || !existing.data) throw new Error(error.message);
      return existing.data;
    }
    throw new Error(error.message);
  }
  return data;
}

export async function transitionAttempt(
  db: SupabaseClient,
  tenant: TenantContext,
  attemptId: string,
  status: 'EXECUTING' | 'SUCCEEDED' | 'FAILED' | 'EXECUTION_UNKNOWN' | 'CANCELLED',
  result?: {
    resultCode?: string;
    resultSummary?: string;
    errorCode?: string;
    errorSummary?: string;
  },
) {
  const { data: attempt, error: loadError } = await db
    .from('action_attempts')
    .select('id,organization_id,action_id,status,executor_actor_id')
    .eq('id', attemptId)
    .eq('organization_id', tenant.organizationId)
    .maybeSingle();
  if (loadError) throw new Error(loadError.message);
  if (!attempt) throw new Error('ATTEMPT_NOT_FOUND');
  if (attempt.executor_actor_id && attempt.executor_actor_id !== tenant.actorId) {
    throw new Error('HUMAN_EXECUTOR_MUST_BE_CURRENT_ACTOR');
  }
  if (!ATTEMPT_TRANSITIONS[attempt.status]?.includes(status)) {
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(attempt.status)) {
      throw new Error('ATTEMPT_TERMINAL_IMMUTABLE');
    }
    throw new Error('INVALID_ATTEMPT_TRANSITION');
  }

  const { data, error } = await db
    .from('action_attempts')
    .update({
      status,
      ...(result?.resultCode !== undefined ? { result_code: result.resultCode } : {}),
      ...(result?.resultSummary !== undefined ? { result_summary: result.resultSummary } : {}),
      ...(result?.errorCode !== undefined ? { error_code: result.errorCode } : {}),
      ...(result?.errorSummary !== undefined ? { error_summary: result.errorSummary } : {}),
    })
    .eq('id', attemptId)
    .eq('organization_id', tenant.organizationId)
    .eq('status', attempt.status)
    .select('id,status,attempt_number,started_at,finished_at')
    .single();

  if (error) throw new Error(error.message);
  return data;
}
