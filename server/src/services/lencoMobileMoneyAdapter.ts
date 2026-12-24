import { createHash, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';

export type ZambiaOperator = 'mtn' | 'airtel' | 'zamtel';
const BASE = 'https://api.lenco.co/access/v2';

function auth(token: string) { return { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' }; }
async function request(token: string, path: string, init: RequestInit = {}) {
  const response = await fetch(BASE + path, { ...init, headers: { ...auth(token), ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20000) });
  const body = await response.json().catch(() => ({})) as Record<string, any>;
  if (!response.ok || body.status === false) {
    if (response.status === 401 || response.status === 403) throw new Error('LENCO_CREDENTIALS_INVALID');
    if (response.status === 429) throw new Error('RATE_LIMITED');
    throw new Error('LENCO_PROVIDER_REQUEST_FAILED');
  }
  return body.data ?? body;
}

export async function initiateLencoMobileMoneyCollection(input: {
  token: string; amountZmw: number; phone: string; operator: ZambiaOperator; reference?: string;
}) {
  if (!Number.isFinite(input.amountZmw) || input.amountZmw <= 0 || input.amountZmw > 1000000) throw new Error('INVALID_MOBILE_MONEY_AMOUNT');
  if (!/^\+?260[0-9]{9}$/.test(input.phone.replace(/[\s-]/g, ''))) throw new Error('INVALID_ZAMBIAN_MOBILE_NUMBER');
  const reference = input.reference ?? `ene-${randomUUID()}`;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(reference)) throw new Error('INVALID_PAYMENT_REFERENCE');
  const data = await request(input.token, '/collections/mobile-money', {
    method: 'POST',
    body: JSON.stringify({ amount: Number(input.amountZmw.toFixed(2)), reference, phone: input.phone.replace(/[\s-]/g, '').replace(/^\+/, ''), operator: input.operator, country: 'zm', bearer: 'merchant' }),
  });
  return { reference, data };
}

export async function getLencoCollectionStatus(token: string, reference: string) {
  return request(token, `/collections/status/${encodeURIComponent(reference)}`);
}

export function verifyLencoWebhook(rawBody: Uint8Array, signature: string, apiToken: string): boolean {
  if (!/^([a-f0-9]{128})$/.test(signature)) return false;
  const webhookKey = createHash('sha256').update(apiToken, 'utf8').digest('hex');
  const expected = createHmac('sha512', webhookKey).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}
