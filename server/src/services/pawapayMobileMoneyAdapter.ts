import { createHash } from 'node:crypto';

/**
 * pawaPay v2 mobile-money collections for Zambia.
 *
 * Each operator connects its OWN pawaPay merchant account. Enerlectra only
 * holds that operator's API token (encrypted in the connector vault) and asks
 * pawaPay to collect into the operator's account. Enerlectra never receives,
 * pools or settles customer funds.
 */
export type ZambiaOperator = 'mtn' | 'airtel' | 'zamtel';
export type PawapayEnvironment = 'sandbox' | 'production';
export type LocalCollectionStatus = 'pending' | 'successful' | 'failed';
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const PAWAPAY_ZAMBIA_PROVIDERS: Readonly<Record<ZambiaOperator, string>> = {
  mtn: 'MTN_MOMO_ZMB',
  airtel: 'AIRTEL_OAPI_ZMB',
  zamtel: 'ZAMTEL_ZMB',
};
const OPERATOR_BY_PROVIDER = Object.fromEntries(
  Object.entries(PAWAPAY_ZAMBIA_PROVIDERS).map(([operator, provider]) => [provider, operator]),
) as Record<string, ZambiaOperator>;

const BASE_URLS: Readonly<Record<PawapayEnvironment, string>> = {
  sandbox: 'https://api.sandbox.pawapay.io',
  production: 'https://api.pawapay.io',
};
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isPawapayEnvironment(value: unknown): value is PawapayEnvironment {
  return value === 'sandbox' || value === 'production';
}
export function isPawapayDepositId(value: unknown): value is string {
  return typeof value === 'string' && UUID_V4.test(value);
}
export function pawapayBaseUrl(environment: PawapayEnvironment): string {
  return BASE_URLS[environment];
}

/**
 * pawaPay requires a UUIDv4 depositId. Derive it from the tenant, connection
 * and the caller's request key so a retried request always maps to the same
 * deposit, and pawaPay answers DUPLICATE_IGNORED instead of charging twice.
 */
export function pawapayDepositIdFor(organizationId: string, connectionId: string, requestKey: string): string {
  const bytes = createHash('sha256')
    .update(JSON.stringify(['pawapay-deposit', organizationId, connectionId, requestKey.toLowerCase()]))
    .digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Maps pawaPay deposit states onto the existing provider-neutral collection states. */
export function mapPawapayDepositStatus(status: unknown): LocalCollectionStatus {
  if (status === 'COMPLETED') return 'successful';
  if (status === 'FAILED' || status === 'REJECTED') return 'failed';
  return 'pending';
}

export function normalizeZambianMsisdn(phone: string): string {
  const msisdn = phone.replace(/[\s-]/g, '').replace(/^\+/, '');
  if (!/^260[0-9]{9}$/.test(msisdn)) throw new Error('INVALID_ZAMBIAN_MOBILE_NUMBER');
  return msisdn;
}

export function formatPawapayAmount(amountZmw: number): string {
  if (!Number.isFinite(amountZmw) || amountZmw <= 0 || amountZmw > 1000000 || Number(amountZmw.toFixed(2)) !== amountZmw) {
    throw new Error('INVALID_MOBILE_MONEY_AMOUNT');
  }
  return amountZmw.toFixed(2);
}

async function request(
  input: { token: string; environment: PawapayEnvironment; fetchImpl?: FetchLike },
  path: string,
  init: RequestInit = {},
): Promise<{ httpStatus: number; body: Record<string, unknown> }> {
  if (!input.token || input.token.length > 10000) throw new Error('PAWAPAY_CREDENTIALS_MISSING');
  if (!isPawapayEnvironment(input.environment)) throw new Error('PAWAPAY_ENVIRONMENT_INVALID');
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(pawapayBaseUrl(input.environment) + path, {
    ...init,
    headers: { authorization: `Bearer ${input.token}`, accept: 'application/json', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  const parsed = await response.json().catch(() => ({}));
  const body = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  if (response.status === 401 || response.status === 403) throw new Error('PAWAPAY_CREDENTIALS_INVALID');
  if (response.status === 429) throw new Error('RATE_LIMITED');
  return { httpStatus: response.status, body };
}

export type PawapayInitiation = {
  depositId: string;
  /** ACCEPTED, DUPLICATE_IGNORED, REJECTED, or UNKNOWN when pawaPay could not say. */
  initiationStatus: 'ACCEPTED' | 'DUPLICATE_IGNORED' | 'REJECTED' | 'UNKNOWN';
  localStatus: LocalCollectionStatus;
  failureCode: string | null;
  payload: Record<string, unknown>;
};

export async function initiatePawapayDeposit(input: {
  token: string; environment: PawapayEnvironment; depositId: string;
  amountZmw: number; phone: string; operator: ZambiaOperator; fetchImpl?: FetchLike;
}): Promise<PawapayInitiation> {
  if (!isPawapayDepositId(input.depositId)) throw new Error('INVALID_PAYMENT_REFERENCE');
  const provider = PAWAPAY_ZAMBIA_PROVIDERS[input.operator];
  if (!provider) throw new Error('INVALID_MOBILE_MONEY_OPERATOR');
  const { httpStatus, body } = await request(input, '/v2/deposits', {
    method: 'POST',
    body: JSON.stringify({
      depositId: input.depositId,
      amount: formatPawapayAmount(input.amountZmw),
      currency: 'ZMW',
      payer: { type: 'MMO', accountDetails: { phoneNumber: normalizeZambianMsisdn(input.phone), provider } },
    }),
  });
  const status = typeof body.status === 'string' ? body.status : '';
  const failure = body.failureReason !== null && typeof body.failureReason === 'object' ? body.failureReason as Record<string, unknown> : {};
  const failureCode = typeof failure.failureCode === 'string' ? failure.failureCode : null;
  if (status === 'ACCEPTED' || status === 'DUPLICATE_IGNORED') {
    return { depositId: input.depositId, initiationStatus: status, localStatus: 'pending', failureCode: null, payload: body };
  }
  if (status === 'REJECTED' && httpStatus < 500) {
    return { depositId: input.depositId, initiationStatus: 'REJECTED', localStatus: 'failed', failureCode, payload: body };
  }
  // A 5xx or unrecognised answer leaves the outcome unknown. pawaPay asks
  // integrators to check the deposit status rather than resend.
  return { depositId: input.depositId, initiationStatus: 'UNKNOWN', localStatus: 'pending', failureCode, payload: body };
}

export type PawapayDepositState = {
  found: boolean;
  depositId: string;
  providerStatus: string | null;
  localStatus: LocalCollectionStatus;
  providerTransactionId: string | null;
  amount: string | null;
  currency: string | null;
  operator: ZambiaOperator | null;
  failureCode: string | null;
  completedAt: string | null;
  payload: Record<string, unknown>;
};

export async function getPawapayDeposit(input: {
  token: string; environment: PawapayEnvironment; depositId: string; fetchImpl?: FetchLike;
}): Promise<PawapayDepositState> {
  if (!isPawapayDepositId(input.depositId)) throw new Error('INVALID_PAYMENT_REFERENCE');
  const { httpStatus, body } = await request(input, '/v2/deposits/' + encodeURIComponent(input.depositId), { method: 'GET' });
  if (httpStatus >= 500) throw new Error('PAWAPAY_PROVIDER_REQUEST_FAILED');
  if (body.status === 'NOT_FOUND' || httpStatus === 404) {
    return { found: false, depositId: input.depositId, providerStatus: null, localStatus: 'pending', providerTransactionId: null,
      amount: null, currency: null, operator: null, failureCode: null, completedAt: null, payload: body };
  }
  const data = body.data !== null && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data as Record<string, unknown> : null;
  if (body.status !== 'FOUND' || !data || data.depositId !== input.depositId) throw new Error('PAWAPAY_PROVIDER_REQUEST_FAILED');
  const providerStatus = typeof data.status === 'string' ? data.status : null;
  const localStatus = mapPawapayDepositStatus(providerStatus);
  const failure = data.failureReason !== null && typeof data.failureReason === 'object' ? data.failureReason as Record<string, unknown> : {};
  const payer = data.payer !== null && typeof data.payer === 'object' ? data.payer as Record<string, unknown> : {};
  const account = payer.accountDetails !== null && typeof payer.accountDetails === 'object' ? payer.accountDetails as Record<string, unknown> : {};
  return {
    found: true,
    depositId: input.depositId,
    providerStatus,
    localStatus,
    providerTransactionId: typeof data.providerTransactionId === 'string' ? data.providerTransactionId : null,
    amount: typeof data.amount === 'string' ? data.amount : null,
    currency: typeof data.currency === 'string' ? data.currency : null,
    operator: typeof account.provider === 'string' ? OPERATOR_BY_PROVIDER[account.provider] ?? null : null,
    failureCode: typeof failure.failureCode === 'string' ? failure.failureCode : null,
    // pawaPay does not report a completion time; the time we observed a final state stands in.
    completedAt: localStatus === 'pending' ? null : new Date().toISOString(),
    payload: data,
  };
}

/**
 * Confirms the token belongs to a pawaPay account that can take Zambian
 * deposits, and reports which of MTN, Airtel and Zamtel are enabled on it.
 */
export async function verifyPawapayAccount(input: {
  token: string; environment: PawapayEnvironment; fetchImpl?: FetchLike;
}): Promise<{ operators: ZambiaOperator[] }> {
  const { httpStatus, body } = await request(input, '/v2/active-conf?country=ZMB&operationType=DEPOSIT', { method: 'GET' });
  if (httpStatus >= 400) throw new Error('PAWAPAY_PROVIDER_REQUEST_FAILED');
  // Request signing is not implemented yet. An account that only accepts
  // signed requests would reject every payment, so say so at verification.
  const signature = body.signatureConfiguration !== null && typeof body.signatureConfiguration === 'object'
    ? body.signatureConfiguration as Record<string, unknown> : {};
  if (signature.signedRequestsOnly === true) throw new Error('PAWAPAY_SIGNED_REQUESTS_REQUIRED');
  const operators = new Set<ZambiaOperator>();
  const countries = Array.isArray(body.countries) ? body.countries : [];
  for (const country of countries) {
    if (country === null || typeof country !== 'object') continue;
    const entry = country as Record<string, unknown>;
    if (entry.country !== 'ZMB' || !Array.isArray(entry.providers)) continue;
    for (const provider of entry.providers) {
      const code = provider !== null && typeof provider === 'object' ? (provider as Record<string, unknown>).provider : null;
      if (typeof code === 'string' && OPERATOR_BY_PROVIDER[code]) operators.add(OPERATOR_BY_PROVIDER[code]);
    }
  }
  if (operators.size === 0) throw new Error('PAWAPAY_ZAMBIA_DEPOSITS_NOT_ENABLED');
  return { operators: [...operators].sort() };
}
