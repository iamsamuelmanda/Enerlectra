import type { SupabaseClient } from '@supabase/supabase-js';
import { getPawapayDeposit, isPawapayEnvironment, type PawapayDepositState, type PawapayEnvironment } from './pawapayMobileMoneyAdapter.js';

export const PAWAPAY_PROVIDER_KEY = 'PAWAPAY_MOBILE_MONEY';
export const PAWAPAY_COLLECTION_COLUMNS = 'reference,amount,currency,phone,operator,status,provider_reference,failure_reason,initiated_at,completed_at,last_reconciled_at';
import type { FetchLike } from './pawapayMobileMoneyAdapter.js';

export type PawapayConnectionRow = {
  id: string;
  organization_id: string;
  connector_key: string;
  provider_key: string;
  status: string;
  credential_ciphertext: string | null;
  access_scopes: Record<string, unknown> | null;
  configuration: Record<string, unknown> | null;
};

export function pawapayEnvironmentOf(connection: Pick<PawapayConnectionRow, 'configuration'>): PawapayEnvironment | null {
  const value = connection.configuration?.environment;
  return isPawapayEnvironment(value) ? value : null;
}

/** Production pawaPay moves real money. It stays off unless the deployment opts in explicitly. */
export function pawapayEnvironmentAllowed(environment: PawapayEnvironment, env: NodeJS.ProcessEnv = process.env): boolean {
  // Live (production) accounts work for any company whose account pawaPay confirmed,
  // unless the platform's emergency stop for live payments is on.
  return environment === 'sandbox' || env.PAWAPAY_LIVE_STOP !== 'true';
}

export type ReconcileOutcome = {
  collection: Record<string, unknown> | null;
  changed: boolean;
  /** Set when pawaPay reported something that does not match the local request. */
  mismatch: string | null;
  state: PawapayDepositState;
};

/**
 * Reads the deposit from pawaPay with the operator's own token and applies it
 * to the local collection. Callback bodies are never trusted for status: the
 * callback only tells us which deposit to look up.
 *
 * Final states are final. A row that is already successful or failed is not
 * rewritten, and a COMPLETED report whose amount, currency or network differs
 * from what this operator requested is held as pending for review instead of
 * being recorded as paid.
 */
export async function reconcilePawapayCollection(serviceDb: SupabaseClient, input: {
  organizationId: string; connectionId: string; depositId: string;
  token: string; environment: PawapayEnvironment; fetchImpl?: FetchLike;
}): Promise<ReconcileOutcome> {
  const { data: local, error } = await serviceDb.from('integration_mobile_money_collections')
    .select(PAWAPAY_COLLECTION_COLUMNS)
    .eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.depositId).maybeSingle();
  if (error) throw new Error('MOBILE_MONEY_COLLECTION_LOOKUP_FAILED');
  const state = await getPawapayDeposit({ token: input.token, environment: input.environment, depositId: input.depositId, fetchImpl: input.fetchImpl });
  if (!local) return { collection: null, changed: false, mismatch: null, state };
  const now = new Date().toISOString();
  let mismatch: string | null = null;
  if (state.found && state.localStatus === 'successful') {
    if (state.currency !== 'ZMW' || state.amount === null || Number(state.amount) !== Number(local.amount)) mismatch = 'PAWAPAY_AMOUNT_MISMATCH';
    else if (state.operator !== null && state.operator !== local.operator) mismatch = 'PAWAPAY_OPERATOR_MISMATCH';
  }
  const nextStatus = mismatch ? 'pending' : state.localStatus;
  if (local.status !== 'pending' || nextStatus === 'pending') {
    // A callback can finish between the earlier lookup and this read-only poll.
    // A pending response must not overwrite the terminal callback's evidence.
    const { data: touched, error: touchError } = await serviceDb.from('integration_mobile_money_collections').update({
      last_reconciled_at: now,
      ...(local.status === 'pending' ? { failure_reason: mismatch, provider_payload: state.found ? state.payload : {} } : {}),
      ...(local.status === 'pending' && state.providerTransactionId ? { provider_reference: state.providerTransactionId } : {}),
    }).eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.depositId)
      .eq('status', local.status).select(PAWAPAY_COLLECTION_COLUMNS).maybeSingle();
    if (touchError) throw new Error('MOBILE_MONEY_COLLECTION_UPDATE_FAILED');
    if (touched) return { collection: touched, changed: false, mismatch, state };
    const { data: current, error: readError } = await serviceDb.from('integration_mobile_money_collections').select(PAWAPAY_COLLECTION_COLUMNS)
      .eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.depositId).maybeSingle();
    if (readError) throw new Error('MOBILE_MONEY_COLLECTION_LOOKUP_FAILED');
    return { collection: current ?? local, changed: false, mismatch, state };
  }
  const { data: updated, error: updateError } = await serviceDb.from('integration_mobile_money_collections').update({
    status: nextStatus,
    provider_reference: state.providerTransactionId,
    failure_reason: nextStatus === 'failed' ? (state.failureCode ?? 'PAWAPAY_DEPOSIT_FAILED') : null,
    provider_payload: state.payload,
    completed_at: state.completedAt ?? now,
    last_reconciled_at: now,
    updated_at: now,
  }).eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.depositId)
    .eq('status', 'pending').select(PAWAPAY_COLLECTION_COLUMNS).maybeSingle();
  if (updateError) throw new Error('MOBILE_MONEY_COLLECTION_UPDATE_FAILED');
  if (!updated) {
    // Another reconcile or callback finished it first. Read what it recorded.
    const { data: current } = await serviceDb.from('integration_mobile_money_collections').select(PAWAPAY_COLLECTION_COLUMNS)
      .eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.depositId).maybeSingle();
    return { collection: current ?? local, changed: false, mismatch, state };
  }
  return { collection: updated, changed: true, mismatch, state };
}
