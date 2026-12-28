import { cancelledByDatabase } from '../platform/supabase/cancelled-by-database.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isDeepStrictEqual } from 'node:util';

export type CreateAgentRunInput = {
  organizationId: string;
  requestedByActorId?: string;
  agentKey: string;
  objective: string;
  idempotencyKey?: string;
  correlationId?: string;
  causationId?: string;
  input?: Record<string, unknown>;
  maxAttempts?: number;
  availableAt?: string;
};

export type AgentRunRecord = {
  id: string;
  organization_id: string;
  agent_key: string;
  objective: string;
  status: 'QUEUED' | 'RUNNING' | 'WAITING_APPROVAL' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'RECOVERY_REQUIRED';
  lease_token?: string | null;
  lease_expires_at?: string | null;
  attempt_count: number;
  requested_by_actor_id?: string | null;
  input?: Record<string, unknown>;
  created_at?: string;
};

export type AgentWakeupRecord = {
  id: string;
  organization_id: string;
  agent_run_id: string;
  wakeup_type: string;
  deduplication_key: string;
  payload?: Record<string, unknown>;
  status: 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'RETRY' | 'DEAD_LETTER';
  lease_token?: string | null;
  lease_expires_at?: string | null;
  attempt_count: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatedAgentRunRow(input:CreateAgentRunInput){
  if (!UUID.test(input.organizationId ?? '')) throw new Error('AGENT_RUN_TRUSTED_ORGANIZATION_REQUIRED');
  if (input.requestedByActorId && !UUID.test(input.requestedByActorId)) throw new Error('AGENT_RUN_INVALID_REQUESTER');
  if (!IDENTIFIER.test(input.agentKey ?? '') || input.agentKey.length>100) throw new Error('AGENT_RUN_INVALID_AGENT_KEY');
  if (typeof input.objective !== 'string' || input.objective.trim().length < 1 || input.objective.length > 2000) {
    throw new Error('AGENT_RUN_INVALID_OBJECTIVE');
  }
  if (input.idempotencyKey && !IDENTIFIER.test(input.idempotencyKey)) throw new Error('AGENT_RUN_INVALID_IDEMPOTENCY_KEY');
  if (input.correlationId && !UUID.test(input.correlationId)) throw new Error('AGENT_RUN_INVALID_CORRELATION_ID');
  if (input.causationId && !UUID.test(input.causationId)) throw new Error('AGENT_RUN_INVALID_CAUSATION_ID');
  if (input.input !== undefined && !object(input.input)) throw new Error('AGENT_RUN_INPUT_MUST_BE_OBJECT');
  if (input.availableAt && Number.isNaN(Date.parse(input.availableAt))) throw new Error('AGENT_RUN_INVALID_AVAILABLE_AT');
  if (input.maxAttempts !== undefined && (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 20)) {
    throw new Error('AGENT_RUN_INVALID_MAX_ATTEMPTS');
  }

  return {
    organization_id: input.organizationId,
    requested_by_actor_id: input.requestedByActorId ?? null,
    agent_key: input.agentKey,
    objective: input.objective.trim(),
    idempotency_key: input.idempotencyKey ?? null,
    correlation_id: input.correlationId ?? null,
    causation_id: input.causationId ?? null,
    input: input.input ?? {},
    max_attempts: input.maxAttempts ?? 8,
    ...(input.availableAt ? { available_at: new Date(input.availableAt).toISOString() } : {}),
  };

}

export async function createAgentRun(
  serviceDb: SupabaseClient,
  input: CreateAgentRunInput,
): Promise<{ run: AgentRunRecord; duplicate: boolean }> {
  const row=validatedAgentRunRow(input);

  const inserted = await serviceDb.from('agent_runs')
    .insert(row)
    .select('id,organization_id,agent_key,objective,status,lease_token,lease_expires_at,attempt_count,requested_by_actor_id,input,max_attempts,created_at')
    .maybeSingle();

  if (!inserted.error && inserted.data) return { run: inserted.data as AgentRunRecord, duplicate: false };
  if (inserted.error?.code !== '23505' || !input.idempotencyKey) {
    throw new Error('AGENT_RUN_PERSISTENCE_FAILED');
  }

  const existing = await serviceDb.from('agent_runs')
    .select('id,organization_id,agent_key,objective,status,lease_token,lease_expires_at,attempt_count,requested_by_actor_id,input,max_attempts,created_at')
    .eq('organization_id', input.organizationId)
    .eq('agent_key', input.agentKey)
    .eq('idempotency_key', input.idempotencyKey)
    .maybeSingle();

  if (existing.error || !existing.data) throw new Error('AGENT_RUN_IDEMPOTENCY_LOOKUP_FAILED');
  if (existing.data.organization_id !== row.organization_id || existing.data.agent_key !== row.agent_key ||
      existing.data.objective !== row.objective ||
      (existing.data.requested_by_actor_id ?? null) !== row.requested_by_actor_id ||
      !isDeepStrictEqual(existing.data.input ?? {}, row.input) ||
      (existing.data.max_attempts ?? 8) !== row.max_attempts) {
    throw new Error('AGENT_RUN_IDEMPOTENCY_CONFLICT');
  }
  return { run: existing.data as AgentRunRecord, duplicate: true };
}

/** Atomic admission into the existing run/step tables. Retrying the same
 * immutable request recovers its complete plan without a claimable orphan. */
export async function createAgentRunWithPlan(serviceDb:SupabaseClient,
 input:Omit<CreateAgentRunInput,'availableAt'|'causationId'|'idempotencyKey'>&{idempotencyKey:string;steps:AgentPlanSteps},
):Promise<{run:AgentRunRecord;duplicate:boolean}>{
 const row=validatedAgentRunRow(input);
 if(!input.idempotencyKey)throw new Error('AGENT_RUN_INVALID_IDEMPOTENCY_KEY');
 const steps=normalizedAgentPlanSteps(input.steps);
 const {data,error}=await serviceDb.rpc('create_agent_run_with_plan',{
  p_organization_id:row.organization_id,p_requested_by_actor_id:row.requested_by_actor_id,
  p_agent_key:row.agent_key,p_objective:row.objective,p_idempotency_key:row.idempotency_key,
  p_correlation_id:row.correlation_id,p_input:row.input,p_max_attempts:row.max_attempts,p_steps:steps,
 });
 if(error){
  for(const code of ['AGENT_RUN_IDEMPOTENCY_CONFLICT','AGENT_PLAN_IDEMPOTENCY_CONFLICT']){
   if(typeof error.message==='string'&&error.message.includes(code))throw new Error(code);
  }
  throw new Error('AGENT_RUN_PLAN_PERSISTENCE_FAILED');
 }
 const run=data?.run;
 if(!run||!UUID.test(run.id??'')||typeof data.duplicate!=='boolean'||!run.created_at||Number.isNaN(Date.parse(run.created_at))||
  run.organization_id!==row.organization_id||run.agent_key!==row.agent_key||run.objective!==row.objective||
  (run.requested_by_actor_id??null)!==row.requested_by_actor_id||!isDeepStrictEqual(run.input??{},row.input)||
  run.max_attempts!==row.max_attempts)throw new Error('AGENT_RUN_PLAN_RESPONSE_UNCONFIRMED');
 return {run,duplicate:data.duplicate};
}

export async function enqueueAgentWakeup(
  serviceDb: SupabaseClient,
  input: {
    organizationId: string;
    runId: string;
    wakeupType: string;
    deduplicationKey: string;
    payload?: Record<string, unknown>;
    availableAt?: string;
  },
): Promise<{ wakeup: AgentWakeupRecord; duplicate: boolean }> {
  if (!UUID.test(input.organizationId ?? '') || !UUID.test(input.runId ?? '')) {
    throw new Error('AGENT_WAKEUP_TRUSTED_TENANT_AND_RUN_REQUIRED');
  }
  if (!IDENTIFIER.test(input.wakeupType ?? '') || !IDENTIFIER.test(input.deduplicationKey ?? '')) {
    throw new Error('AGENT_WAKEUP_INVALID_IDENTITY');
  }
  if (input.payload !== undefined && !object(input.payload)) throw new Error('AGENT_WAKEUP_PAYLOAD_MUST_BE_OBJECT');
  if (input.availableAt && Number.isNaN(Date.parse(input.availableAt))) throw new Error('AGENT_WAKEUP_INVALID_AVAILABLE_AT');

  const row = {
    organization_id: input.organizationId,
    agent_run_id: input.runId,
    wakeup_type: input.wakeupType,
    deduplication_key: input.deduplicationKey,
    payload: input.payload ?? {},
    ...(input.availableAt ? { available_at: new Date(input.availableAt).toISOString() } : {}),
  };
  const inserted = await serviceDb.from('agent_wakeups')
    .insert(row)
    .select('id,organization_id,agent_run_id,wakeup_type,deduplication_key,status,lease_token,lease_expires_at,attempt_count')
    .maybeSingle();

  if (!inserted.error && inserted.data) return { wakeup: inserted.data as AgentWakeupRecord, duplicate: false };
  if (inserted.error?.code !== '23505') throw new Error('AGENT_WAKEUP_PERSISTENCE_FAILED');

  const existing = await serviceDb.from('agent_wakeups')
    .select('id,organization_id,agent_run_id,wakeup_type,deduplication_key,status,lease_token,lease_expires_at,attempt_count')
    .eq('organization_id', input.organizationId)
    .eq('deduplication_key', input.deduplicationKey)
    .maybeSingle();
  if (existing.error || !existing.data) throw new Error('AGENT_WAKEUP_IDEMPOTENCY_LOOKUP_FAILED');
  return { wakeup: existing.data as AgentWakeupRecord, duplicate: true };
}

export async function claimAgentRuns(
  serviceDb: SupabaseClient,
  options: { limit?: number; leaseSeconds?: number } = {},
): Promise<AgentRunRecord[]> {
  const { data, error } = await serviceDb.rpc('claim_agent_runs', {
    p_limit: options.limit ?? 5,
    p_lease_seconds: options.leaseSeconds ?? 90,
  });
  if (error) throw new Error('AGENT_RUN_CLAIM_FAILED');
  return (data ?? []) as AgentRunRecord[];
}

export async function releaseAgentRun(
  serviceDb: SupabaseClient,
  runId: string,
  leaseToken: string,
  status: 'QUEUED' | 'WAITING_APPROVAL' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'RECOVERY_REQUIRED',
  options: { availableAt?: string; result?: Record<string, unknown>; errorCode?: string } = {},
): Promise<boolean> {
  if (!UUID.test(runId ?? '') || !UUID.test(leaseToken ?? '')) throw new Error('AGENT_RUN_LEASE_REQUIRED');
  if (options.availableAt && Number.isNaN(Date.parse(options.availableAt))) throw new Error('AGENT_RUN_INVALID_AVAILABLE_AT');
  if (options.result !== undefined && !object(options.result)) throw new Error('AGENT_RUN_RESULT_MUST_BE_OBJECT');
  if (options.errorCode && options.errorCode.length > 120) throw new Error('AGENT_RUN_INVALID_ERROR_CODE');

  const { data, error } = await serviceDb.rpc('release_agent_run', {
    p_run_id: runId,
    p_lease_token: leaseToken,
    p_status: status,
    p_available_at: options.availableAt ?? null,
    p_result: options.result ?? null,
    p_error_code: options.errorCode ?? null,
  });
  if (error) throw new Error('AGENT_RUN_RELEASE_FAILED');
  return data === true;
}

export async function claimAgentWakeups(
  serviceDb: SupabaseClient,
  options: { limit?: number; leaseSeconds?: number; maxAttempts?: number } = {},
): Promise<AgentWakeupRecord[]> {
  const { data, error } = await serviceDb.rpc('claim_agent_wakeups', {
    p_limit: options.limit ?? 20,
    p_lease_seconds: options.leaseSeconds ?? 60,
    p_max_attempts: options.maxAttempts ?? 8,
  });
  if (error) throw new Error('AGENT_WAKEUP_CLAIM_FAILED');
  return (data ?? []) as AgentWakeupRecord[];
}

export async function finishAgentWakeup(
  serviceDb: SupabaseClient,
  wakeupId: string,
  leaseToken: string,
  success: boolean,
  options: { retryAfterSeconds?: number; errorCode?: string; maxAttempts?: number } = {},
): Promise<'DELIVERED' | 'RETRY' | 'DEAD_LETTER' | null> {
  if (!UUID.test(wakeupId ?? '') || !UUID.test(leaseToken ?? '')) throw new Error('AGENT_WAKEUP_LEASE_REQUIRED');
  if (!success && (!options.errorCode || options.errorCode.length > 120)) throw new Error('AGENT_WAKEUP_ERROR_CODE_REQUIRED');

  const { data, error } = await serviceDb.rpc('finish_agent_wakeup', {
    p_wakeup_id: wakeupId,
    p_lease_token: leaseToken,
    p_success: success,
    p_retry_after_seconds: options.retryAfterSeconds ?? 60,
    p_error_code: options.errorCode ?? null,
    p_max_attempts: options.maxAttempts ?? 8,
  });
  if (error) throw new Error('AGENT_WAKEUP_FINISH_FAILED');
  if (data === 'DELIVERED' || data === 'RETRY' || data === 'DEAD_LETTER') return data;
  return null;
}

export type AgentStepRecord = {
  id: string;
  organization_id: string;
  agent_run_id: string;
  step_key: string;
  sequence_number: number;
  step_type: string;
  status: 'PENDING' | 'CLAIMED' | 'RUNNING' | 'WAITING_APPROVAL' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'SKIPPED';
  lease_token?: string | null;
  lease_expires_at?: string | null;
  attempt_count: number;
  input?: Record<string, unknown>;
  output?: Record<string, unknown> | null;
};

export async function claimAgentSteps(
  serviceDb: SupabaseClient,
  runId: string,
  runLeaseToken: string,
  options: { limit?: number; leaseSeconds?: number } = {},
): Promise<AgentStepRecord[]> {
  if (!UUID.test(runId ?? '') || !UUID.test(runLeaseToken ?? '')) throw new Error('AGENT_STEP_RUN_LEASE_REQUIRED');
  const { data, error } = await serviceDb.rpc('claim_agent_steps', {
    p_run_id: runId,
    p_run_lease_token: runLeaseToken,
    p_limit: options.limit ?? 1,
    p_lease_seconds: options.leaseSeconds ?? 60,
  });
  if (error) throw new Error('AGENT_STEP_CLAIM_FAILED');
  return (data ?? []) as AgentStepRecord[];
}

export async function startAgentStep(
  serviceDb: SupabaseClient,
  runId: string,
  runLeaseToken: string,
  stepId: string,
  stepLeaseToken: string,
): Promise<boolean> {
  if (![runId, runLeaseToken, stepId, stepLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_STEP_LEASE_REQUIRED');
  }
  const { data, error } = await serviceDb.rpc('start_agent_step', {
    p_run_id: runId,
    p_run_lease_token: runLeaseToken,
    p_step_id: stepId,
    p_step_lease_token: stepLeaseToken,
  });
  if (error) throw new Error('AGENT_STEP_START_FAILED');
  return data === true;
}

export async function finishAgentStep(
  serviceDb: SupabaseClient,
  input: {
    runId: string;
    runLeaseToken: string;
    stepId: string;
    stepLeaseToken: string;
    status: 'SUCCEEDED' | 'FAILED' | 'WAITING_APPROVAL' | 'PENDING' | 'CANCELLED';
    output?: Record<string, unknown>;
    errorCode?: string;
    retryAfterSeconds?: number;
  },
): Promise<'SUCCEEDED' | 'FAILED' | 'WAITING_APPROVAL' | 'PENDING' | 'CANCELLED' | null> {
  if (![input.runId, input.runLeaseToken, input.stepId, input.stepLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_STEP_LEASE_REQUIRED');
  }
  if (input.output !== undefined && !object(input.output)) throw new Error('AGENT_STEP_OUTPUT_MUST_BE_OBJECT');
  if (input.errorCode && input.errorCode.length > 120) throw new Error('AGENT_STEP_INVALID_ERROR_CODE');
  const { data, error } = await serviceDb.rpc('finish_agent_step', {
    p_run_id: input.runId,
    p_run_lease_token: input.runLeaseToken,
    p_step_id: input.stepId,
    p_step_lease_token: input.stepLeaseToken,
    p_status: input.status,
    p_output: input.output ?? null,
    p_error_code: input.errorCode ?? null,
    p_retry_after_seconds: input.retryAfterSeconds ?? 30,
  });
  if (error) throw new Error('AGENT_STEP_FINISH_FAILED');
  if (data === 'SUCCEEDED' || data === 'FAILED' || data === 'WAITING_APPROVAL' || data === 'PENDING' || data === 'CANCELLED') return data;
  return null;
}


export async function requestAgentRunCancellation(
  serviceDb: SupabaseClient,
  input: { runId: string; organizationId: string; actorId: string; reason: string },
): Promise<'NOT_FOUND' | 'QUEUED' | 'RUNNING' | 'WAITING_APPROVAL' | 'RECOVERY_REQUIRED' | 'CANCELLED' | 'SUCCEEDED' | 'FAILED'> {
  if (![input.runId, input.organizationId, input.actorId].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_CANCELLATION_TRUSTED_IDENTITIES_REQUIRED');
  }
  if (typeof input.reason !== 'string' || input.reason.trim().length < 1 || input.reason.length > 1000) {
    throw new Error('AGENT_CANCELLATION_INVALID_REASON');
  }
  const { data, error } = await serviceDb.rpc('request_agent_run_cancellation', {
    p_run_id: input.runId,
    p_organization_id: input.organizationId,
    p_actor_id: input.actorId,
    p_reason: input.reason.trim(),
  });
  if (error) throw new Error('AGENT_CANCELLATION_REQUEST_FAILED');
  if (data === 'NOT_FOUND' || data === 'QUEUED' || data === 'RUNNING' || data === 'WAITING_APPROVAL'
      || data === 'RECOVERY_REQUIRED' || data === 'CANCELLED' || data === 'SUCCEEDED' || data === 'FAILED') return data;
  throw new Error('AGENT_CANCELLATION_INVALID_RESPONSE');
}

export async function cancelAgentRunIfRequested(
  serviceDb: SupabaseClient,
  runId: string,
  runLeaseToken: string,
): Promise<boolean> {
  if (![runId, runLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_CANCELLATION_RUN_LEASE_REQUIRED');
  }
  const { data, error } = await serviceDb.rpc('cancel_agent_run_if_requested', {
    p_run_id: runId,
    p_lease_token: runLeaseToken,
  });
  if (error) throw new Error('AGENT_CANCELLATION_FINALIZE_FAILED');
  return data === true;
}


export async function decideAgentApproval(
  actorDb: SupabaseClient,
  input: { approvalId: string; organizationId: string; decision: 'APPROVED' | 'REJECTED'; reason?: string; expectedActionTarget?: Record<string, unknown> },
  pause: () => Promise<void> = () => new Promise(resolve => setTimeout(resolve, 1500)),
): Promise<{ status: string; run_status?: string; wakeup_id?: string }> {
  if (!UUID.test(input.approvalId ?? '') || !UUID.test(input.organizationId ?? '')) throw new Error('AGENT_APPROVAL_TRUSTED_IDENTITIES_REQUIRED');
  if (input.reason !== undefined && (typeof input.reason !== 'string' || input.reason.length > 2000)) {
    throw new Error('AGENT_APPROVAL_INVALID_REASON');
  }
  if (input.expectedActionTarget !== undefined && !object(input.expectedActionTarget)) throw new Error('AGENT_APPROVAL_INVALID_TARGET');
  const reviewed = input.expectedActionTarget !== undefined;
  const decide = () => actorDb.rpc(reviewed ? 'decide_agent_approval_with_target' : 'decide_agent_approval', {
    p_approval_id: input.approvalId,
    p_organization_id: input.organizationId,
    p_decision: input.decision,
    p_decision_reason: input.reason?.trim() || null,
    ...(reviewed ? { p_expected_action_target: input.expectedActionTarget } : {}),
  });
  let { data, error } = await decide();
  if (cancelledByDatabase(error)) {
    await pause();
    ({ data, error } = await decide());
    if (cancelledByDatabase(error)) throw new Error('AGENT_APPROVAL_BUSY');
  }
  if (error) throw new Error(error.message);
  if (!object(data) || typeof data.status !== 'string') throw new Error('AGENT_APPROVAL_INVALID_RESPONSE');
  return data as { status: string; run_status?: string; wakeup_id?: string };
}


export async function renewAgentRunLease(
  serviceDb: SupabaseClient,
  runId: string,
  leaseToken: string,
  extendSeconds = 90,
): Promise<string | null> {
  if (![runId, leaseToken].every(value => UUID.test(value ?? ''))) throw new Error('AGENT_RUN_LEASE_REQUIRED');
  if (!Number.isInteger(extendSeconds) || extendSeconds < 10 || extendSeconds > 3600) {
    throw new Error('AGENT_RUN_INVALID_LEASE_EXTENSION');
  }
  const { data, error } = await serviceDb.rpc('renew_agent_run_lease', {
    p_run_id: runId, p_lease_token: leaseToken, p_extend_seconds: extendSeconds,
  });
  if (error) throw new Error('AGENT_RUN_LEASE_RENEWAL_FAILED');
  return typeof data === 'string' ? data : null;
}

export async function renewAgentStepLease(
  serviceDb: SupabaseClient,
  input: { runId: string; runLeaseToken: string; stepId: string; stepLeaseToken: string; extendSeconds?: number },
): Promise<string | null> {
  if (![input.runId, input.runLeaseToken, input.stepId, input.stepLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_STEP_LEASE_REQUIRED');
  }
  const seconds = input.extendSeconds ?? 60;
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 3600) throw new Error('AGENT_STEP_INVALID_LEASE_EXTENSION');
  const { data, error } = await serviceDb.rpc('renew_agent_step_lease', {
    p_run_id: input.runId, p_run_lease_token: input.runLeaseToken,
    p_step_id: input.stepId, p_step_lease_token: input.stepLeaseToken,
    p_extend_seconds: seconds,
  });
  if (error) throw new Error('AGENT_STEP_LEASE_RENEWAL_FAILED');
  return typeof data === 'string' ? data : null;
}


type AgentPlanSteps=Parameters<typeof createAgentPlan>[1]['steps'];
function normalizedAgentPlanSteps(inputSteps:AgentPlanSteps){
  if (!Array.isArray(inputSteps) || inputSteps.length < 1 || inputSteps.length > 30) {
    throw new Error('AGENT_PLAN_INVALID_STEP_COUNT');
  }
  const seenKeys = new Set<string>();
  const seenSequences = new Set<number>();
  return inputSteps.map(step => {
    if (!IDENTIFIER.test(step.stepKey ?? '') || step.stepKey.length > 120) throw new Error('AGENT_PLAN_INVALID_STEP_KEY');
    if (!IDENTIFIER.test(step.stepType ?? '') || step.stepType.length > 100) throw new Error('AGENT_PLAN_INVALID_STEP_TYPE');
    if (!Number.isInteger(step.sequenceNumber) || step.sequenceNumber < 0 || step.sequenceNumber >= inputSteps.length) {
      throw new Error('AGENT_PLAN_INVALID_SEQUENCE');
    }
    if (seenKeys.has(step.stepKey) || seenSequences.has(step.sequenceNumber)) throw new Error('AGENT_PLAN_DUPLICATE_STEP_IDENTITY');
    seenKeys.add(step.stepKey);
    seenSequences.add(step.sequenceNumber);
    if (step.input !== undefined && !object(step.input)) throw new Error('AGENT_PLAN_STEP_INPUT_MUST_BE_OBJECT');
    if (step.maxAttempts !== undefined && (!Number.isInteger(step.maxAttempts) || step.maxAttempts < 1 || step.maxAttempts > 20)) {
      throw new Error('AGENT_PLAN_INVALID_MAX_ATTEMPTS');
    }
    return {
      step_key: step.stepKey,
      sequence_number: step.sequenceNumber,
      step_type: step.stepType,
      input: step.input ?? {},
      max_attempts: step.maxAttempts ?? 5,
    };
  });
}

export async function createAgentPlan(
  serviceDb: SupabaseClient,
  input: {
    runId: string;
    organizationId: string;
    steps: Array<{
      stepKey: string;
      sequenceNumber: number;
      stepType: string;
      input?: Record<string, unknown>;
      maxAttempts?: number;
    }>;
  },
): Promise<number> {
  if (![input.runId, input.organizationId].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_PLAN_TRUSTED_IDENTITIES_REQUIRED');
  }
  const steps=normalizedAgentPlanSteps(input.steps);
  const { data, error } = await serviceDb.rpc('create_agent_plan', {
    p_run_id: input.runId,
    p_organization_id: input.organizationId,
    p_steps: steps,
  });
  if (error) throw new Error('AGENT_PLAN_PERSISTENCE_FAILED');
  if (typeof data !== 'number') throw new Error('AGENT_PLAN_INVALID_RESPONSE');
  return data;
}


export async function createAgentApprovalRequest(
  serviceDb: SupabaseClient,
  input: {
    organizationId: string;
    runId: string;
    stepId: string;
    actionId?: string;
    requestedByActorId?: string;
    consequenceClass: 'OBSERVATIONAL' | 'COMMUNICATION' | 'OPERATIONAL' | 'FINANCIAL' | 'PHYSICAL' | 'EXTERNAL_SYSTEM';
    reason: string;
    expiresAt?: string;
  },
): Promise<{ id: string; status: string }> {
  if (![input.organizationId, input.runId, input.stepId].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_APPROVAL_TRUSTED_IDENTITIES_REQUIRED');
  }
  if (input.actionId && !UUID.test(input.actionId)) throw new Error('AGENT_APPROVAL_INVALID_ACTION_ID');
  if (input.requestedByActorId && !UUID.test(input.requestedByActorId)) throw new Error('AGENT_APPROVAL_INVALID_REQUESTER');
  if (typeof input.reason !== 'string' || input.reason.trim().length < 1 || input.reason.length > 2000) {
    throw new Error('AGENT_APPROVAL_INVALID_REASON');
  }
  if (input.expiresAt && Number.isNaN(Date.parse(input.expiresAt))) throw new Error('AGENT_APPROVAL_INVALID_EXPIRY');
  const row = {
    organization_id: input.organizationId,
    agent_run_id: input.runId,
    agent_step_id: input.stepId,
    action_id: input.actionId ?? null,
    requested_by_actor_id: input.requestedByActorId ?? null,
    consequence_class: input.consequenceClass,
    reason: input.reason.trim(),
    expires_at: input.expiresAt ?? null,
  };
  // Approval rows are durable lifecycle records. Reuse the latest row for
  // this step even after APPROVED/REJECTED/EXPIRED; otherwise a worker resume
  // could silently create a second approval request after the decision.
  const existing = await serviceDb.from('agent_approval_requests')
    .select('id,status')
    .eq('organization_id', input.organizationId)
    .eq('agent_step_id', input.stepId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing.error) throw new Error('AGENT_APPROVAL_REQUEST_LOOKUP_FAILED');
  if (existing.data) return existing.data as { id: string; status: string };

  const { data, error } = await serviceDb.from('agent_approval_requests')
    .insert(row).select('id,status').maybeSingle();
  if (!error && data) return data as { id: string; status: string };
  if (error?.code === '23505') {
    const pending = await serviceDb.from('agent_approval_requests')
      .select('id,status')
      .eq('organization_id', input.organizationId)
      .eq('agent_step_id', input.stepId)
      .eq('status', 'PENDING')
      .maybeSingle();
    if (!pending.error && pending.data) return pending.data as { id: string; status: string };
  }
  throw new Error('AGENT_APPROVAL_REQUEST_PERSISTENCE_FAILED');
}


export type AgentActionClaim = {
  status: 'STARTED' | 'ACTION_NOT_FOUND' | 'ACTION_NOT_AUTHORIZED' | 'RECONCILIATION_REQUIRED';
  action_id?: string;
  action_type?: string;
  consequence_class?: string;
  target?: Record<string, unknown>;
  attempt_id?: string;
  attempt_number?: number;
  execution_idempotency_key?: string;
};

export async function startAgentActionAttempt(
  serviceDb: SupabaseClient,
  input: { organizationId: string; actionId: string; runId: string; stepId: string; runLeaseToken: string; stepLeaseToken: string; idempotencyKey: string; systemPrincipal?: string },
): Promise<AgentActionClaim> {
  if (![input.organizationId, input.actionId, input.runId, input.stepId, input.runLeaseToken, input.stepLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_ACTION_TRUSTED_IDENTITIES_REQUIRED');
  }
  if (!IDENTIFIER.test(input.idempotencyKey ?? '') || input.idempotencyKey.length > 200) {
    throw new Error('AGENT_ACTION_INVALID_IDEMPOTENCY_KEY');
  }
  const { data, error } = await serviceDb.rpc('start_agent_action_attempt', {
    p_organization_id: input.organizationId,
    p_action_id: input.actionId,
    p_agent_run_id: input.runId,
    p_agent_step_id: input.stepId,
    p_run_lease_token: input.runLeaseToken,
    p_step_lease_token: input.stepLeaseToken,
    p_execution_idempotency_key: input.idempotencyKey,
    p_system_principal: input.systemPrincipal ?? 'enerlectra.ellie',
  });
  if (error) throw new Error('AGENT_ACTION_START_FAILED');
  if (!object(data) || !['STARTED','ACTION_NOT_FOUND','ACTION_NOT_AUTHORIZED','RECONCILIATION_REQUIRED'].includes(String(data.status))) {
    throw new Error('AGENT_ACTION_INVALID_START_RESPONSE');
  }
  return data as AgentActionClaim;
}

export async function finishAgentActionAttempt(
  serviceDb: SupabaseClient,
  input: {
    organizationId: string; runId: string; stepId: string; actionId: string; attemptId: string;
    runLeaseToken: string; stepLeaseToken: string;
    status: 'SUCCEEDED' | 'FAILED' | 'EXECUTION_UNKNOWN';
    resultCode?: string; resultSummary?: string; externalSystem?: string; externalReference?: string;
    errorCode?: string; errorSummary?: string; evidence?: Record<string, unknown>;
  },
): Promise<boolean> {
  if (![input.organizationId,input.runId,input.stepId,input.actionId,input.attemptId,input.runLeaseToken,input.stepLeaseToken].every(value => UUID.test(value ?? ''))) {
    throw new Error('AGENT_ACTION_TRUSTED_IDENTITIES_REQUIRED');
  }
  if (input.evidence !== undefined && !object(input.evidence)) throw new Error('AGENT_ACTION_EVIDENCE_MUST_BE_OBJECT');
  const { data, error } = await serviceDb.rpc('finish_agent_action_attempt', {
    p_organization_id: input.organizationId,
    p_agent_run_id: input.runId,
    p_agent_step_id: input.stepId,
    p_action_id: input.actionId,
    p_attempt_id: input.attemptId,
    p_run_lease_token: input.runLeaseToken,
    p_step_lease_token: input.stepLeaseToken,
    p_status: input.status,
    p_result_code: input.resultCode ?? null,
    p_result_summary: input.resultSummary ?? null,
    p_external_system: input.externalSystem ?? null,
    p_external_reference: input.externalReference ?? null,
    p_error_code: input.errorCode ?? null,
    p_error_summary: input.errorSummary ?? null,
    p_evidence: input.evidence ?? {},
  });
  if (error) throw new Error('AGENT_ACTION_FINISH_FAILED');
  return data === true;
}
