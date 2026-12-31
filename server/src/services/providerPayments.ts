import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptConnectorCredentials } from './integrationCredentialVault.js';
import { initiatePawapayDeposit, normalizeZambianMsisdn, pawapayDepositIdFor, type FetchLike, type PawapayEnvironment, type ZambiaOperator } from './pawapayMobileMoneyAdapter.js';
import { PAWAPAY_PROVIDER_KEY, pawapayEnvironmentAllowed, pawapayEnvironmentOf, reconcilePawapayCollection, type PawapayConnectionRow } from './pawapayCollections.js';

/**
 * One path for every provider: a request against an amount owed, the provider's own confirmation, one payment
 * check, then the settlement. A provider adapter only sends a request and reads a status; everything after that
 * is shared. The money goes from the customer to the business's own provider account and never to Enerlectra.
 */
type Row = Record<string, any>;
export type PaymentProviderOptions = { fetchImpl?: FetchLike; env?: NodeJS.ProcessEnv };
export class PaymentRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
const OPERATORS: readonly string[] = ['mtn', 'airtel', 'zamtel'];
const CONNECTION_COLUMNS = 'id,organization_id,connector_key,provider_key,display_name,status,credential_ciphertext,access_scopes,configuration';

/** Sandbox money is not real. It may reduce a balance only in the one workspace set aside for testing. */
export function testMoneyMayReduceBalance(organizationId: string, env: NodeJS.ProcessEnv = process.env) {
  return Boolean(env.PAYMENT_TEST_ORGANIZATION_ID) && env.PAYMENT_TEST_ORGANIZATION_ID === organizationId;
}

/** Turns a provider's final answer into the business's own records, once. Safe to call again. */
export async function postProviderCollection(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; reference: string; environment: 'sandbox' | 'production' | null; env?: NodeJS.ProcessEnv;
}) {
  const { data, error } = await db.rpc('post_provider_collection', {
    p_org: input.organizationId, p_connection: input.connectionId, p_reference: input.reference, p_environment: input.environment,
    p_test_balance: testMoneyMayReduceBalance(input.organizationId, input.env),
  });
  // Before the database change arrives there is nothing to post to; the provider's answer is still kept.
  if (error?.code === 'PGRST202') return null;
  if (error) throw new Error('PROVIDER_PAYMENT_POST_FAILED');
  return data as { outcome: 'WAITING' | 'POSTED' | 'REVIEW' | 'FAILED'; idempotent?: boolean; paymentCheckId?: string | null; note?: string | null };
}

function usable(connection: Row, env: NodeJS.ProcessEnv) {
  const environment = pawapayEnvironmentOf(connection as PawapayConnectionRow);
  if (env.PAWAPAY_STOP === 'true' || env.PAWAPAY_COLLECTION_STOP === 'true') return null;
  if (!environment || !pawapayEnvironmentAllowed(environment, env) || !connection.credential_ciphertext) return null;
  if (connection.configuration?.account_verified !== true || connection.access_scopes?.read !== true || connection.access_scopes?.proposed_write !== true) return null;
  const operators = (Array.isArray(connection.configuration?.enabled_operators) ? connection.configuration.enabled_operators : [])
    .filter((item: unknown) => OPERATORS.includes(String(item))) as ZambiaOperator[];
  return operators.length ? { environment, operators } : null;
}

/** The business's own accounts that can ask a customer for money right now. */
export async function paymentRequestOptions(db: SupabaseClient, organizationId: string, options: PaymentProviderOptions = {}) {
  const ready = await db.from('integration_mobile_money_collections').select('environment').eq('organization_id', organizationId).limit(1);
  if (ready.error) return [];
  const { data, error } = await db.from('integration_connections').select(CONNECTION_COLUMNS)
    .eq('organization_id', organizationId).eq('status', 'ACTIVE').in('provider_key', [PAWAPAY_PROVIDER_KEY]);
  if (error) throw error;
  return (data ?? []).flatMap((row: Row) => {
    const account = usable(row, options.env ?? process.env);
    return account ? [{ connectionId: String(row.id), name: String(row.display_name), operators: account.operators, testMoney: account.environment === 'sandbox' }] : [];
  });
}

/** Everything the "ask for payment" screen needs, for the amounts owed on one page. Amounts that are not this business's are left out. */
export const PAYMENT_VIEWS_AT_ONCE = 20;
export async function paymentRequestViews(db: SupabaseClient, organizationId: string, obligationIds: string[], showPhone: boolean, options: PaymentProviderOptions = {}) {
  const { data, error } = await db.from('collection_obligations').select('id,customer_id,amount_due,amount_allocated,currency,status')
    .eq('organization_id', organizationId).in('id', obligationIds);
  if (error) throw error;
  const owed = (data ?? []) as Row[];
  if (!owed.length) return {};
  const ids = owed.map(row => row.id);
  const [accounts, attempts, customers, reversed] = await Promise.all([
    paymentRequestOptions(db, organizationId, options),
    db.from('collection_attempts').select('id,obligation_id,connection_id,provider_reference,amount_requested,currency,status,failure_code,created_at')
      .eq('organization_id', organizationId).in('obligation_id', ids).not('connection_id', 'is', null).order('created_at', { ascending: false }),
    showPhone ? db.from('customers').select('id,phone').eq('organization_id', organizationId).in('id', [...new Set(owed.map(row => row.customer_id))]) : Promise.resolve({ data: [], error: null }),
    db.from('collection_allocations').select('attempt_id').eq('organization_id', organizationId).in('obligation_id', ids).not('reversed_at', 'is', null),
  ]);
  if (attempts.error) throw attempts.error;
  if (reversed.error) throw reversed.error;
  const recent = new Map(ids.map(id => [id, ((attempts.data ?? []) as Row[]).filter(row => row.obligation_id === id).slice(0, 10)]));
  const references = [...recent.values()].flat().map(row => row.provider_reference).filter(Boolean);
  const sent = references.length ? await db.from('integration_mobile_money_collections').select('connection_id,reference,operator,phone,environment,status,failure_reason')
    .eq('organization_id', organizationId).in('reference', references) : { data: [], error: null };
  // Before the database change there are no requests to show.
  const collections = sent.error ? [] : (sent.data ?? []) as Row[];
  return Object.fromEntries(owed.map(row => [String(row.id), {
    options: row.currency === 'ZMW' && ['OPEN', 'PARTIALLY_PAID'].includes(row.status) ? accounts : [],
    amountLeft: Math.max(0, Math.round((Number(row.amount_due) - Number(row.amount_allocated)) * 100) / 100), currency: row.currency,
    phone: ((customers.data ?? []) as Row[]).find(customer => customer.id === row.customer_id)?.phone ?? null,
    requests: (recent.get(row.id) ?? []).flatMap(attempt => {
      const item = collections.find(value => value.reference === attempt.provider_reference && value.connection_id === attempt.connection_id);
      return item ? [{ attemptId: attempt.id, amount: Number(attempt.amount_requested), currency: attempt.currency, status: attempt.status, failureReason: attempt.failure_code ?? item.failure_reason,
        operator: item.operator, phoneEnding: String(item.phone ?? '').slice(-3), testMoney: item.environment === 'sandbox', reversed: (reversed.data ?? []).some((value: Row) => value.attempt_id === attempt.id), createdAt: attempt.created_at }] : [];
    }),
  }]));
}

async function loadConnection(db: SupabaseClient, organizationId: string, connectionId: string) {
  const { data, error } = await db.from('integration_connections').select(CONNECTION_COLUMNS)
    .eq('organization_id', organizationId).eq('id', connectionId).eq('status', 'ACTIVE').maybeSingle();
  if (error) throw error;
  return data as Row | null;
}
function tokenOf(connection: Row): string {
  try {
    const credentials = decryptConnectorCredentials(connection.credential_ciphertext);
    if (typeof credentials.api_token === 'string') return credentials.api_token;
  } catch { /* handled below */ }
  throw new PaymentRequestError(503, 'PAYMENT_ACCOUNT_KEY_UNAVAILABLE', 'The key for this payment account couldn’t be read. Ask the owner to save it again.');
}

/** Sends a reserved request. The reservation is made first, so an unclear answer is checked later and never sent twice. */
export async function sendReservedPawapayRequest(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; reference: string; token: string; environment: PawapayEnvironment;
  amountZmw: number; phone: string; operator: ZambiaOperator; fetchImpl?: FetchLike;
}): Promise<{ status: 'pending' | 'failed'; failureReason: string | null; unknown: boolean }> {
  const save = (values: Row) => db.from('integration_mobile_money_collections').update({ ...values, updated_at: new Date().toISOString() })
    .eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.reference).eq('status', 'pending').select('id').maybeSingle();
  try {
    const sent = await initiatePawapayDeposit({ token: input.token, environment: input.environment, depositId: input.reference,
      amountZmw: input.amountZmw, phone: input.phone, operator: input.operator, fetchImpl: input.fetchImpl });
    const failed = sent.localStatus === 'failed';
    const failureReason = failed ? (sent.failureCode ?? 'PAWAPAY_DEPOSIT_REJECTED') : null;
    const { data, error } = await save({ status: failed ? 'failed' : 'pending', failure_reason: failureReason, provider_payload: sent.payload, completed_at: failed ? new Date().toISOString() : null });
    if (error || !data) return { status: 'pending', failureReason: null, unknown: true };
    return { status: failed ? 'failed' : 'pending', failureReason, unknown: sent.initiationStatus === 'UNKNOWN' };
  } catch {
    // The provider may have accepted it even though its answer never arrived. Keep the reservation and check it.
    return { status: 'pending', failureReason: null, unknown: true };
  }
}

/** Asks the customer to pay an amount owed, on their own phone. */
export async function requestPayment(db: SupabaseClient, input: {
  organizationId: string; actorId: string; obligationId: string; connectionId: string; requestKey: string; amount: number; phone: string; operator: string;
}, options: PaymentProviderOptions = {}) {
  const env = options.env ?? process.env;
  const connection = await loadConnection(db, input.organizationId, input.connectionId);
  const account = connection?.provider_key === PAWAPAY_PROVIDER_KEY ? usable(connection, env) : null;
  if (!connection || !account) throw new PaymentRequestError(409, 'PAYMENT_ACCOUNT_NOT_READY', 'This payment account isn’t ready to ask for payments. Check it in Settings.');
  if (!account.operators.includes(input.operator as ZambiaOperator)) throw new PaymentRequestError(422, 'PAYMENT_NETWORK_NOT_ENABLED', 'That network isn’t switched on for your payment account.');
  let phone: string;
  try { phone = normalizeZambianMsisdn(input.phone.replace(/[\s-]/g, '').replace(/^0/, '260')); }
  catch { throw new PaymentRequestError(422, 'INVALID_ZAMBIAN_MOBILE_NUMBER', 'Enter a Zambian mobile number, such as 097 345 6789.'); }
  const token = tokenOf(connection);
  const reference = pawapayDepositIdFor(input.organizationId, input.connectionId, input.requestKey);
  const { data, error } = await db.rpc('reserve_payment_request', {
    p_org: input.organizationId, p_obligation: input.obligationId, p_actor: input.actorId, p_connection: input.connectionId, p_reference: reference,
    p_amount: input.amount, p_phone: phone, p_operator: input.operator, p_environment: account.environment,
  });
  if (error) {
    const message = String(error.message ?? '');
    const known: Array<[string, number, string]> = [
      ['PAYMENT_REQUEST_ALREADY_WAITING', 409, 'A payment request is already waiting on the customer’s phone. Wait for it to finish before sending another.'],
      ['PAYMENT_REQUEST_CONFLICT', 409, 'This request was already sent with different details. Start a new one.'],
      ['COLLECTION_ATTEMPT_EXCEEDS_BALANCE', 409, 'That is more than the customer still owes.'],
      ['COLLECTION_OBLIGATION_NOT_COLLECTABLE', 409, 'This amount is already paid, cancelled or in dispute.'],
      ['COLLECTION_CURRENCY_MISMATCH', 409, 'Mobile money can only collect Kwacha.'],
      ['COLLECTION_OBLIGATION_NOT_FOUND', 404, 'This amount owed was not found.'],
    ];
    const match = known.find(([code]) => message.includes(code));
    if (match) throw new PaymentRequestError(match[1], match[0], match[2]);
    if (error.code === 'PGRST202') throw new PaymentRequestError(409, 'PAYMENT_REQUESTS_NOT_AVAILABLE', 'Asking for payment isn’t available yet.');
    throw error;
  }
  const reserved = data as { created: boolean; attemptId: string; status: string; failureReason: string | null };
  if (!reserved.created) return { attemptId: reserved.attemptId, status: reserved.status, failureReason: reserved.failureReason, testMoney: account.environment === 'sandbox' };
  const sent = await sendReservedPawapayRequest(db, { organizationId: input.organizationId, connectionId: input.connectionId, reference, token,
    environment: account.environment, amountZmw: input.amount, phone, operator: input.operator as ZambiaOperator, fetchImpl: options.fetchImpl });
  if (sent.status === 'failed') await postProviderCollection(db, { organizationId: input.organizationId, connectionId: input.connectionId, reference, environment: account.environment, env });
  return { attemptId: reserved.attemptId, status: sent.status, failureReason: sent.failureReason, testMoney: account.environment === 'sandbox' };
}

/** Reads the provider's current answer and records it. Used by the screen and by the background check. */
export async function checkProviderPayment(db: SupabaseClient, input: { organizationId: string; connectionId: string; reference: string }, options: PaymentProviderOptions = {}) {
  const env = options.env ?? process.env;
  const connection = await loadConnection(db, input.organizationId, input.connectionId);
  const environment = connection ? pawapayEnvironmentOf(connection as PawapayConnectionRow) : null;
  if (!connection || connection.provider_key !== PAWAPAY_PROVIDER_KEY || !environment || !connection.credential_ciphertext || connection.access_scopes?.read !== true || env.PAWAPAY_STOP === 'true' || !pawapayEnvironmentAllowed(environment, env)) {
    throw new PaymentRequestError(409, 'PAYMENT_ACCOUNT_NOT_READY', 'This payment account can’t be checked right now. Check it in Settings.');
  }
  const outcome = await reconcilePawapayCollection(db, { ...input, depositId: input.reference, token: tokenOf(connection), environment, fetchImpl: options.fetchImpl });
  const posted = outcome.collection && outcome.collection.status !== 'pending'
    ? await postProviderCollection(db, { ...input, environment, env }) : null;
  const waitedMs = Date.now() - Date.parse(String(outcome.collection?.initiated_at ?? ''));
  return { status: String(outcome.collection?.status ?? 'pending'), failureReason: (outcome.collection?.failure_reason as string | null) ?? outcome.mismatch, posted,
    // The provider has no record of it. That is not proof of failure (the account may have been changed), so a person decides.
    canStopWaiting: outcome.collection?.status === 'pending' && !outcome.state.found && waitedMs > 15 * 60_000 };
}

/** Lets a new request be sent. If the old one is paid after all, it opens a payment to review and is never lost. */
export async function stopWaitingForPayment(db: SupabaseClient, input: { organizationId: string; actorId: string; attemptId: string; obligationId: string; connectionId: string; reference: string }, options: PaymentProviderOptions = {}) {
  const current = await checkProviderPayment(db, input, options);
  if (!current.canStopWaiting) throw new PaymentRequestError(409, 'PAYMENT_STILL_WAITING', current.status === 'pending' ? 'Your provider still has this request open. Wait for its answer.' : 'This request already has an answer.');
  const now = new Date().toISOString();
  const { data, error } = await db.from('collection_attempts').update({ status: 'CANCELLED', failure_code: 'PAYMENT_REQUEST_NOT_FOUND', updated_at: now })
    .eq('organization_id', input.organizationId).eq('id', input.attemptId).eq('status', 'PENDING').select('id').maybeSingle();
  if (error) throw error;
  if (data) {
    const event = await db.from('collection_events').insert({ organization_id: input.organizationId, obligation_id: input.obligationId, attempt_id: input.attemptId, event_type: 'ATTEMPT_STATUS_CHANGED',
      actor_id: input.actorId, source: 'USER', idempotency_key: 'attempt-stopped:' + input.attemptId, payload: { status: 'CANCELLED', reason: 'PAYMENT_REQUEST_NOT_FOUND' } });
    if (event.error) throw event.error;
  }
  return { status: 'cancelled' };
}

/**
 * A provider's notification can be lost. Every few minutes, ask about requests that are still waiting and finish
 * recording any answer that was received but not yet put on the business's records.
 */
export async function runPaymentWatch(db: SupabaseClient, options: PaymentProviderOptions & { limit?: number; now?: number } = {}) {
  const now = options.now ?? Date.now();
  const before = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const { data, error } = await db.from('integration_mobile_money_collections')
    .select('organization_id,connection_id,reference,status,environment,connection:integration_connections!inner(provider_key,status,configuration)')
    .is('posted_at', null).lt('initiated_at', before(2)).gt('initiated_at', before(7 * 24 * 60))
    .or('last_reconciled_at.is.null,last_reconciled_at.lt.' + before(5)).eq('connection.status', 'ACTIVE')
    .order('last_reconciled_at', { ascending: true, nullsFirst: true }).limit(options.limit ?? 20);
  if (error?.code === '42703') return { checked: 0, failed: 0 }; // The database change is not here yet.
  if (error) throw new Error('PAYMENT_WATCH_FAILED');
  let checked = 0, failed = 0;
  for (const row of (data ?? []) as Row[]) {
    const input = { organizationId: row.organization_id, connectionId: row.connection_id, reference: row.reference };
    try {
      if (row.status === 'pending') {
        if (row.connection.provider_key !== PAWAPAY_PROVIDER_KEY) continue;
        await checkProviderPayment(db, input, options);
      } else {
        // A request sent before the label existed takes it from the account, so test money is never read as real.
        const environment = row.environment ?? (row.connection.provider_key === PAWAPAY_PROVIDER_KEY ? pawapayEnvironmentOf(row.connection as PawapayConnectionRow) ?? 'sandbox' : null);
        await postProviderCollection(db, { ...input, environment, env: options.env });
      }
      checked++;
    } catch {
      failed++;
      // One account with a problem must not hold up the others.
      await db.from('integration_mobile_money_collections').update({ last_reconciled_at: new Date(now).toISOString() })
        .eq('organization_id', input.organizationId).eq('connection_id', input.connectionId).eq('reference', input.reference);
    }
  }
  return { checked, failed };
}
export function startPaymentWatch(db: SupabaseClient, onError: (error: unknown) => void) {
  if (process.env.PAYMENT_WATCH_DISABLE_POLLING === 'true') return () => undefined;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    const run = process.env.PAYMENT_WATCH_DURABLE_ENABLED === 'true'
      ? import('./paymentWatch.js').then(({runDurablePaymentWatch}) => runDurablePaymentWatch(db, { onError }))
      : runPaymentWatch(db);
    void run.catch(onError).finally(() => { running = false; });
  };
  const first = setTimeout(tick, 60_000), every = setInterval(tick, 3 * 60_000);
  first.unref?.(); every.unref?.();
  return () => { clearTimeout(first); clearInterval(every); };
}
