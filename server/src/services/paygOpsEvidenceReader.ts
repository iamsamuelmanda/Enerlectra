// Public PAYGOPS Community API contract reference:
// MasungaTech/PaygOps-Community @ cdb33bbe72d0bf2f63ad265da091212e6d80c773
// shared/api_helpers/api_structure.py; payments/api_views/all_payments_route.py;
// contracts/api_app/contract_repayment_resource.py. The individual payment
// route requires AddPayments, so this adapter deliberately uses list GETs only.

type TrustedBinding = {
  organizationId: string;
  connectionId: string;
  providerKey: 'PAYGOPS';
  apiBase: string;
  readToken: string;
  scope: 'VIEW_PAYMENTS_AND_CLIENTS';
};
type Inquiry = {
  connectionId: string;
  transactionId: string;
  walletOperator: string;
  contractReference: string;
  // PaygOps filters normalize explicit UTC inputs to their naive UTC storage.
  receptionFrom: string;
  receptionTo: string;
};
type Evidence = {
  source: 'PAYGOPS';
  organizationId: string;
  connectionId: string;
  transactionId: string;
  walletOperator: string;
  payment: 'RECORDED' | 'NOT_FOUND_IN_VISIBLE_WINDOW' | 'AMBIGUOUS' | 'UNVERIFIED';
  credit: 'POSTED_LINKED_REPAYMENT' | 'UNVERIFIED';
  settlement: 'UNVERIFIED';
  deviceUnlock: 'UNVERIFIED';
  receivedAt?: string;
  amount?: string;
  currency?: string;
  contractReference?: string;
  repaymentIds?: number[];
};
type Row = Record<string, unknown>;
const PAGE_SIZE = 50;
const PAGE_LIMIT = 4;
const MAX_BYTES = 512 * 1024;
const day = 86_400_000;
const isRow = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const isIdentifier = (x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_. -]{0,95}$/.test(x);
const isRecordId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const utcTime = (x: unknown): x is string => {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(x)) return false;
  const ms = Date.parse(x);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === x.slice(0, 19);
};
const sortableUtc = (x: string) => x.slice(0, 19) + '.' + x.slice(19, -1).replace(/^\./, '').padEnd(6, '0');
function decimal(x: unknown): string | undefined {
  const y = typeof x === 'number' && Number.isFinite(x) ? String(x) : x;
  return typeof y === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/.test(y) && Number(y) > 0 ? y : undefined;
}

async function responseRows(response: Response): Promise<Row[]> {
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) throw new Error('PAYGOPS_READ_UNAVAILABLE');
  const stream = response.body.getReader();
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0;
    let body = '';
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error('PAYGOPS_READ_TOO_LARGE');
      body += decoder.decode(value, { stream: true });
    }
    const json: unknown = JSON.parse(body + decoder.decode());
    if (!Array.isArray(json) || json.length > PAGE_SIZE || !json.every(isRow)) throw new Error('PAYGOPS_READ_UNEXPECTED_SCHEMA');
    return json;
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}

/**
 * Credential/endpoint lookup is an explicit server-only dependency, not a
 * caller-provided URL. The exact API bases are operator-configured and pre-vetted.
 * Do not wire this reader to untrusted org settings or to an execution capability.
 */
export function createPaygOpsEvidenceReader(deps: {
  resolveReadBinding(organizationId: string, connectionId: string): Promise<TrustedBinding | null>;
  approvedApiBases: ReadonlySet<string>;
  // The caller must resolve a currently authorized native contract identity,
  // not merely echo the supplied PaygOps reference.
  canReadLinkedContract(organizationId: string, connectionId: string, contractReference: string): Promise<boolean>;
  fetch?: typeof fetch;
}) {
  const fetchImpl = deps.fetch ?? fetch;
  const approved = new Set(deps.approvedApiBases);
  return async function inspect(tenant: { organizationId: string; permissions: readonly string[] }, query: Inquiry): Promise<Evidence> {
    if (!tenant.permissions.includes('payment.read') && !tenant.permissions.includes('organization.manage')) throw new Error('PAYGOPS_READ_DENIED');
    if (![tenant.organizationId, query.connectionId, query.transactionId, query.walletOperator, query.contractReference].every(isIdentifier)
      || !utcTime(query.receptionFrom) || !utcTime(query.receptionTo)) throw new Error('PAYGOPS_INVALID_INQUIRY');
    const span = Date.parse(query.receptionTo) - Date.parse(query.receptionFrom);
    if (span <= 0 || span > 7 * day) throw new Error('PAYGOPS_INVALID_INQUIRY');
    const binding = await deps.resolveReadBinding(tenant.organizationId, query.connectionId);
    if (!binding || binding.organizationId !== tenant.organizationId || binding.connectionId !== query.connectionId
      || binding.providerKey !== 'PAYGOPS' || binding.scope !== 'VIEW_PAYMENTS_AND_CLIENTS'
      || !approved.has(binding.apiBase) || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(binding.readToken)) throw new Error('PAYGOPS_READ_BINDING_REQUIRED');
    const endpoint = new URL(binding.apiBase);
    if (endpoint.protocol !== 'https:' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(endpoint.hostname)
      || !/[a-z]/i.test(endpoint.hostname.split('.').at(-1) ?? '') || endpoint.port || endpoint.username || endpoint.password
      || endpoint.search || endpoint.hash || !/^\/api\/v1\/?$/.test(endpoint.pathname)) throw new Error('PAYGOPS_READ_BINDING_REQUIRED');

    async function getPages(path: 'payments' | 'contract_repayments', params: Record<string, string>, select: (row: Row) => boolean): Promise<Row[] | null> {
      const found: Row[] = [];
      const signal = AbortSignal.timeout(8_000);
      for (let page = 1; page <= PAGE_LIMIT; page++) {
        const url = new URL('/api/v1/' + path, endpoint);
        url.search = new URLSearchParams({ ...params, page: String(page), page_size: String(PAGE_SIZE), include_objects: 'true' }).toString();
        let rows: Row[];
        try {
          const response = await fetchImpl(url, {
            method: 'GET', redirect: 'error', cache: 'no-store', signal,
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + binding!.readToken },
          });
          rows = await responseRows(response);
        } catch {
          // Do not propagate upstream payloads, URLs, or credentials.
          throw new Error('PAYGOPS_READ_UNAVAILABLE');
        }
        for (const row of rows) if (select(row)) found.push(row);
        if (rows.length < PAGE_SIZE) return found;
      }
      return null; // bounded scan did not prove completeness or uniqueness
    }
    const result: Evidence = {
      source: 'PAYGOPS', organizationId: tenant.organizationId, connectionId: binding.connectionId,
      transactionId: query.transactionId, walletOperator: query.walletOperator,
      payment: 'UNVERIFIED', credit: 'UNVERIFIED', settlement: 'UNVERIFIED', deviceUnlock: 'UNVERIFIED',
    };
    const payments = await getPages('payments', {
      from_date: query.receptionFrom, to_date: query.receptionTo, wallet_operator: query.walletOperator,
    }, row => row.transaction_id === query.transactionId && row.wallet_operator === query.walletOperator);
    if (!payments) return result;
    if (!payments.length) return { ...result, payment: 'NOT_FOUND_IN_VISIBLE_WINDOW' };
    if (payments.length !== 1) return { ...result, payment: 'AMBIGUOUS' };
    const p = payments[0];
    const amount = decimal(p.amount);
    const date = p.reception_datetime;
    if (!amount || !utcTime(date) || sortableUtc(date) < sortableUtc(query.receptionFrom)
      || sortableUtc(date) >= sortableUtc(query.receptionTo)
      || typeof p.currency !== 'string' || !/^[A-Z]{3}$/.test(p.currency)) return result;
    Object.assign(result, { payment: 'RECORDED', receivedAt: date, amount, currency: p.currency });
    if (!Array.isArray(p.destinations)) return result;
    // One payment can be split: a deposit that also buys time becomes a down payment and a contract payment.
    // Every part still standing must belong to this contract, or the payment is not fully credited here.
    const standing = p.destinations.filter(d => !isRow(d) || d.reversed !== true);
    const ids = new Set(standing.map(d => isRow(d) && d.destination_type === 'contract_repayment' && d.reversed === false
      && d.contract_reference === query.contractReference && isRecordId(d.repayment_id) ? d.repayment_id : null));
    if (!ids.size || ids.has(null) || !await deps.canReadLinkedContract(tenant.organizationId, binding.connectionId, query.contractReference)) return result;
    const repayments = await getPages('contract_repayments', { contract_reference: query.contractReference },
      row => ids.has(row.id as number) && row.contract_reference === query.contractReference).catch(() => null);
    if (repayments?.length !== ids.size || new Set(repayments.map(row => row.id)).size !== ids.size || !repayments.every(row => row.reversed === false && decimal(row.amount_paid)
      && Array.isArray(row.reconciled_payments) && row.reconciled_payments.some(isRecordId))) return result;
    return { ...result, credit: 'POSTED_LINKED_REPAYMENT', contractReference: query.contractReference,
      repaymentIds: ([...ids] as number[]).sort((a, b) => a - b) };
  };
}
