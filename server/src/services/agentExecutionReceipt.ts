import type {SupabaseClient} from '@supabase/supabase-js';
import type {AgentStepOutcome} from './agentRuntimeWorker.js';

/** Shared canonical receipt proof for recovery and human review. A ledger label
 * alone never confirms a business effect or grants permission to repeat it. */
export async function recoverCommittedActionResult(
  serviceDb: SupabaseClient, organizationId: string, runId: string, stepId: string,
  actionId: string, executionIdempotencyKey: string, attemptId?: string,
): Promise<AgentStepOutcome | null> {
  const { data: action, error: actionError } = await serviceDb.from('actions')
    .select('id,organization_id,status').eq('organization_id', organizationId).eq('id', actionId).maybeSingle();
  if (actionError || !action || !['SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN'].includes(action.status)) return null;
  const { data: attempt, error: attemptError } = await serviceDb.from('action_attempts')
    .select('id,status,result_code,error_code,executor_type,metadata')
    .eq('organization_id', organizationId).eq('action_id', actionId)
    .eq('execution_idempotency_key', executionIdempotencyKey).eq('executor_type', 'SYSTEM').maybeSingle();
  if (attemptError || !attempt || attempt.status !== action.status || attempt.executor_type !== 'SYSTEM' ||
      (attemptId !== undefined && attempt.id !== attemptId) ||
      attempt.metadata?.agent_run_id !== runId || attempt.metadata?.agent_step_id !== stepId) return null;
  const { data: receipt, error: receiptError } = await serviceDb.from('agent_execution_receipts')
    .select('id,receipt_type,evidence').eq('organization_id', organizationId)
    .eq('agent_run_id', runId).eq('agent_step_id', stepId).eq('action_id', actionId)
    .eq('action_attempt_id', attempt.id).eq('receipt_type', `SYSTEM_ACTION_${attempt.status}`).maybeSingle();
  if (receiptError || !receipt || receipt.receipt_type !== `SYSTEM_ACTION_${attempt.status}` ||
      receipt.evidence?.status !== attempt.status) return null;
  const output = { actionId, attemptId: attempt.id, receiptId: receipt.id,
    resultCode: attempt.result_code ?? null, actionStatus: attempt.status, recovered: true };
  return attempt.status === 'SUCCEEDED' ? { status: 'SUCCEEDED', output } : {
    status: 'FAILED', output,
    errorCode: attempt.status === 'EXECUTION_UNKNOWN' ? 'AGENT_ACTION_EXECUTION_UNKNOWN'
      : attempt.error_code ?? 'AGENT_ACTION_EXECUTION_FAILED',
  };
}

