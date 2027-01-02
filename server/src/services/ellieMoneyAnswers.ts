import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieInference } from 'enerlectra-core/ai/ellie.js';
import { readIn } from './repairHandoffs.js';
import { customersLike, whichCustomer, type FormReply } from './ellieFormRequests.js';

/**
 * "Does Mary owe us anything?", "Is TL-1 recorded twice?", "Mary paid 130 to our Airtel till". The figures come from the
 * records, never from a model, and the next step opens a form people already use. Nothing is saved or counted as paid here.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
type Method = 'MOBILE_MONEY' | 'CASH' | 'BANK_TRANSFER' | 'CARD';
export type MoneyRequest =
  | { job: 'OWES'; about: string; paid?: true; payer?: string }
  | { job: 'REFERENCE'; reference: string }
  | { job: 'DUPLICATES' }
  | { job: 'RECORD'; about: string; amount: number | null; method: Method | null; provider: string; reference: string };

const SCAN = 1000;
const LISTED = 6;
// Words that stand for a person only the conversation knows, or that start a different question.
const NOT_A_NAME = /^(?:he|she|they|it|we|i|you|us|who|what|which|when|why|how|if|did|does|has|have|is|are|was|were|anyone|anybody|someone|somebody|everyone|everybody|nobody|no one|(?:the|this|that|our|a|any|all|my|these|those|some|most|many)\b.*)$/i;
const named = (value: string) => { const name = value.trim().replace(/^(?:customer|client)\s+/i, ''); return name.length >= 2 && !NOT_A_NAME.test(name) ? name : null; };
const referenceIn = (value: string) => /\b(?:ref(?:erence)?|transaction|txn)(?: (?:number|no\.?|id|code))?(?: is|:|#)?\s*([a-z0-9][a-z0-9._/-]{2,60})/i.exec(value)?.[1].replace(/[.,]+$/, '') ?? '';

export function moneyRequest(message: string): MoneyRequest | null {
  const clean = message.trim().replace(/[’]/g, '\'').replace(/\s+/g, ' ').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could|will) you\s+)?(?:please\s+)?(?:(?:tell|show) me\s+|check\s+(?:if|whether)\s+)?/i, '').replace(/,? please$/i, '');
  if (clean.length > 300) return null;
  const first = (...patterns: RegExp[]) => { for (const pattern of patterns) { const hit = pattern.exec(clean); if (hit) return hit; } return null; };

  if (first(/^(?:is|are|has|have|was|were) (?:there )?(?:any |a )?(?:duplicate|double) payments?(?: recorded| anywhere)?$/i, /^(?:has|have|was|were|is|are) any (?:payments?|payment references?|references?) (?:been )?(?:recorded|entered|used|saved) (?:twice|more than once)$/i,
    /^(?:which|what) payments? (?:are|were|have been) (?:recorded |entered )?(?:twice|duplicated?|more than once)$/i, /^(?:find|list|show)(?: me)?(?: the| any)? duplicate payments?$/i)) return { job: 'DUPLICATES' };

  const asked = first(/^(?:is|was|has|have we(?: already)?|did we(?: already)?)(?: recorded| received| used| entered| record| receive| use| enter)?(?: the| a)?(?: payment)?(?: with)?(?: the)? (?:reference|ref)(?: number)? ([a-z0-9][a-z0-9 ._/-]{1,60}?)(?: (?:already|been|recorded|received|used|entered|saved|twice|more than once|before|there|on any invoice|on an invoice|anywhere|in the system|yet))*$/i,
    /^(?:find|look up|check|search for)(?: the)?(?: payment)?(?: with)? (?:reference|ref)(?: number)? ([a-z0-9][a-z0-9 ._/-]{1,60})$/i);
  if (asked && /\d/.test(asked[1])) return { job: 'REFERENCE', reference: asked[1].trim() };

  // "Has Mary paid INV-0005?" is about one invoice. Who it belongs to is checked, not assumed.
  const settled = first(/^(?:has|have|did) (.{2,80}?) (?:paid|pay|settled?|cleared?)(?: us)?(?: for| off)? (?:(?:the|her|his|their|our|invoice|bill|number) )*(inv-\d{1,10})(?: yet| in full| off)?$/i);
  if (settled) { const payer = named(settled[1]); return { job: 'OWES', about: settled[2], paid: true, ...(payer ? { payer } : {}) }; }

  const paidUp = first(/^(?:has|have) .{2,80}? (?:paid|paid us|paid me|been paid|paid up|paid everything|paid in full|finished paying)(?: yet| us yet)?$/i, /^is .{2,80}? (?:paid|fully paid|paid up|paid in full)(?: yet)?$/i);
  const owes = first(/^does (.{2,80}?) (?:still |currently )?owe (?:us|me)(?: anything| any money| money)?(?: now| today| at the moment)?$/i, /^(?:how much|what) does (.{2,80}?) (?:still |currently )?owe(?: us| me)?(?: now| today)?$/i,
    /^(?:what's|what is|whats) (.{2,80}?)(?:'s|s') (?:(?:outstanding|unpaid|current) )?balance$/i, /^(?:what's|what is|whats) the (?:(?:outstanding|unpaid|current) )?balance (?:for|of|on) (.{2,80})$/i,
    /^(?:has|have) (.{2,80}?) (?:paid|paid us|paid me|been paid|paid up|paid everything|paid in full|finished paying)(?: yet| us yet)?$/i, /^is (.{2,80}?) (?:paid|fully paid|paid up|paid in full)(?: yet)?$/i);
  if (owes) { const about = named(owes[1]); return about ? { job: 'OWES', about, ...(paidUp ? { paid: true as const } : {}) } : null; }

  const mark = first(/^(?:mark|set|make) (?:the |this )?(?:invoice |bill |balance |account |payment )?(?:for |of |from )?(.{2,80}?)(?:'s|s')?(?: invoice| bill| balance| account)? (?:as |to )?(?:fully )?paid$/i);
  if (mark) { const about = named(mark[1]); return about ? { job: 'RECORD', about, amount: null, method: null, provider: '', reference: '' } : null; }
  // A follow-on "How do I record it?" belongs to the payment just described.
  const told = clean.split(/(?<=[a-z0-9])[.!?] (?=[A-Za-z])/i)[0].replace(/,? (?:how do i|can you|please) record (?:it|this|that).*$/i, '');
  const paid = /^(.{2,80}?) (?:has |have )?(?:just )?(?:paid|sent)(?: us| me)? (?:zmw|k|kwacha)?\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(?:zmw|kwacha|k)?\b(.*)$/i.exec(told);
  const record = /^(?:(?:how (?:do|can|should) (?:i|we)|help me(?: to)?|i (?:want|need) to|let's) )?(?:record|enter|save|note|log|add) (?:a|the|an|this)?\s?(?:new )?((?:mobile money|momo|airtel|mtn|zamtel|cash|bank|card)\s)?(?:money )?(?:payment|deposit|transfer)(?: of (?:zmw|k)?\s?(\d[\d,]*(?:\.\d{1,2})?)(?: kwacha| zmw)?)?(?: (?:from|for|by) (.{2,80}?))?(,? (?:reference|ref|to our|into our|on|with)\b.*)?$/i.exec(told);
  const details = paid?.[3] ?? [record?.[1], record?.[4]].filter(Boolean).join(' ');
  const who = paid ? named(paid[1]) : record ? record[3] ? named(record[3]) : '' : null;
  if (who === null || !paid && !record) return null;
  const provider = /\b(airtel|mtn|zamtel)\b/i.exec(details)?.[1].toLowerCase() ?? '';
  const method: Method | null = provider || /\b(?:mobile money|momo|till)\b/i.test(details) ? 'MOBILE_MONEY' : /\bcash\b/i.test(details) ? 'CASH' : /\bbank\b/i.test(details) ? 'BANK_TRANSFER' : /\bcard\b/i.test(details) ? 'CARD' : null;
  const figure = (paid?.[2] ?? record?.[2] ?? '').replace(/,/g, '');
  return { job: 'RECORD', about: who, amount: figure && Number(figure) > 0 ? Number(figure) : null, method, provider, reference: referenceIn(details) };
}

export const say = (summary: string, rationale = '', evidenceUsed: string[] = []): EllieInference =>
  ({ summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, evidenceUsed, targetResourceIds: [] });
const only = (summary: string, rationale = '', evidence: string[] = []): FormReply => ({ inference: say(summary, rationale, evidence), openTools: [] });
export const amount = (value: number, currency: string) => currency + ' ' + value.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
export const day = (value: string) => new Date(value.length === 10 ? value + 'T00:00:00Z' : value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lusaka' });
const round = (value: number) => Math.round(value * 100) / 100;
const invoiceRef = (id: string) => 'attention:SALES_INVOICE:' + id;
/** The same rule the database uses: capitals and spaces never make a different reference. */
export const referenceKey = (value: string | null | undefined) => String(value ?? '').replace(/\s/g, '').toUpperCase();
const list = (lines: string[]) => lines.slice(0, LISTED).map((line, index) => (index + 1) + '. ' + line).join('\n') + (lines.length > LISTED ? '\n\nThere are ' + (lines.length - LISTED) + ' more.' : '');
const totals = (rows: Array<{ currency: string; value: number }>) => {
  const sums = new Map<string, number>();
  for (const row of rows) sums.set(row.currency, round((sums.get(row.currency) ?? 0) + row.value));
  return [...sums].map(([currency, value]) => amount(value, currency)).join(' and ');
};
export async function rows<T>(query: PromiseLike<unknown>): Promise<T[]> {
  const { data, error } = await query as { data: T[] | null; error: unknown };
  if (error) throw error;
  // A figure drawn from part of the records is never given as if it were all of them.
  if ((data ?? []).length >= SCAN) throw new Error('ELLIE_ANSWER_TOO_LARGE');
  return data ?? [];
}

type Debt = { obligationId: string; invoiceId: string | null; name: string; value: number; currency: string; due: string; disputed: boolean };
type Noted = { amount: number; currency: string; reference: string | null };
export type CustomerMoney = { owed: Debt[]; noted: Noted[]; invoices: number };

/** Everything one customer still owes, and payments written down but not yet taken off it. */
export async function customerMoney(db: SupabaseClient, tenant: Caller, customerId: string): Promise<CustomerMoney> {
  const org = tenant.organizationId;
  const [debts, invoices, noted] = await Promise.all([
    rows<{ id: string; description: string | null; amount_due: number; amount_allocated: number; currency: string; due_at: string; status: string }>(db.from('collection_obligations').select('id,description,amount_due,amount_allocated,currency,due_at,status')
      .eq('organization_id', org).eq('customer_id', customerId).in('status', ['OPEN', 'PARTIALLY_PAID', 'DISPUTED']).limit(SCAN)),
    rows<{ id: string; invoice_number: string; collection_obligation_id: string; due_date: string }>(db.from('invoices').select('id,invoice_number,collection_obligation_id,due_date')
      .eq('organization_id', org).eq('customer_id', customerId).eq('status', 'ISSUED').limit(SCAN)),
    tenant.operatingContext.capabilities.includes('PAYMENT_RECONCILIATION')
      ? rows<{ transaction_amount: number; currency: string; provider_transaction_reference: string | null }>(db.from('payment_reconciliation_cases').select('transaction_amount,currency,provider_transaction_reference')
        .eq('organization_id', org).eq('customer_id', customerId).eq('status', 'OPEN').is('collection_allocation_id', null).limit(SCAN)) : [],
  ]);
  const invoiceOf = new Map(invoices.map(row => [row.collection_obligation_id, row]));
  return {
    invoices: invoices.length,
    owed: debts.map(row => { const invoice = invoiceOf.get(row.id); return { obligationId: row.id, invoiceId: invoice?.id ?? null, name: invoice?.invoice_number ?? (row.description?.trim() || 'Amount owed'),
      value: round(Number(row.amount_due) - Number(row.amount_allocated)), currency: row.currency, due: invoice?.due_date ?? row.due_at, disputed: row.status === 'DISPUTED' }; })
      .filter(row => row.value > 0).sort((a, b) => a.due.localeCompare(b.due)),
    noted: noted.map(row => ({ amount: Number(row.transaction_amount), currency: row.currency, reference: row.provider_transaction_reference })),
  };
}

type Recorded = { key: string; where: string; invoiceId: string | null; amount: number; currency: string; at: string | null; applied: boolean };
/** Each place money was recorded, once. A payment check already taken off a balance is the same money, not a second payment. */
async function recordedPayments(db: SupabaseClient, tenant: Caller, reference?: string): Promise<Recorded[]> {
  const org = tenant.organizationId, wanted = reference === undefined ? null : referenceKey(reference);
  // The saved text may hold spaces or other capitals, so the search is loose and the comparison exact.
  const pattern = wanted === null ? '%' : '%' + [...wanted].map(letter => /[A-Z0-9]/.test(letter) ? letter : '_').join('%') + '%';
  const [allocations, plans, checks] = await Promise.all([
    rows<{ id: string; obligation_id: string; payment_reference: string | null; amount: number; currency: string; confirmed_at: string; reversed_at: string | null }>(db.from('collection_allocations').select('id,obligation_id,payment_reference,amount,currency,confirmed_at,reversed_at')
      .eq('organization_id', org).is('reversed_at', null).ilike('payment_reference', pattern).limit(SCAN)),
    rows<{ account_id: string; payment_reference: string | null; payment_check_id: string | null; amount: number; currency: string; received_at: string }>(db.from('paygo_payments').select('account_id,payment_reference,payment_check_id,amount,currency,received_at')
      .eq('organization_id', org).ilike('payment_reference', pattern).limit(SCAN)),
    rows<{ id: string; collection_obligation_id: string | null; provider_transaction_reference: string | null; transaction_amount: number; currency: string; created_at: string }>(db.from('payment_reconciliation_cases').select('id,collection_obligation_id,provider_transaction_reference,transaction_amount,currency,created_at')
      .eq('organization_id', org).is('collection_allocation_id', null).ilike('provider_transaction_reference', pattern).limit(SCAN)),
  ]);
  const same = (value: string | null) => { const key = referenceKey(value); return Boolean(key) && (wanted === null || key === wanted); };
  const counted = new Set(plans.map(row => row.payment_check_id).filter(Boolean));
  const debts = [...allocations.map(row => row.obligation_id), ...checks.map(row => row.collection_obligation_id)].filter((id): id is string => Boolean(id));
  const invoices = new Map((await readIn<{ id: string; invoice_number: string; collection_obligation_id: string }>(debts, part => db.from('invoices').select('id,invoice_number,collection_obligation_id').eq('organization_id', org).in('collection_obligation_id', part))).map(row => [row.collection_obligation_id, row]));
  const accounts = tenant.permissions.includes('paygo.read') ? new Map((await readIn<{ id: string; account_number: string }>(plans.map(row => row.account_id), part => db.from('paygo_accounts').select('id,account_number').eq('organization_id', org).in('id', part))).map(row => [row.id, row.account_number])) : new Map<string, string>();
  const on = (id: string | null) => { const invoice = id ? invoices.get(id) : undefined; return { where: invoice?.invoice_number ?? 'a customer payment', invoiceId: invoice?.id ?? null }; };
  return [
    ...allocations.filter(row => same(row.payment_reference)).map(row => ({ key: referenceKey(row.payment_reference), ...on(row.obligation_id), amount: Number(row.amount), currency: row.currency, at: row.confirmed_at, applied: true })),
    ...plans.filter(row => same(row.payment_reference)).map(row => ({ key: referenceKey(row.payment_reference), where: 'PAYGo account ' + (accounts.get(row.account_id) ?? ''), invoiceId: null, amount: Number(row.amount), currency: row.currency, at: row.received_at, applied: true })),
    ...checks.filter(row => same(row.provider_transaction_reference) && !counted.has(row.id)).map(row => ({ key: referenceKey(row.provider_transaction_reference), ...on(row.collection_obligation_id), amount: Number(row.transaction_amount), currency: row.currency, at: row.created_at, applied: false })),
  ];
}
const recordedLine = (row: Recorded) => row.where.trim() + ': ' + amount(row.amount, row.currency) + (row.applied ? ', taken off the balance' : ', noted but not taken off the balance yet') + (row.at ? ' (' + day(row.at) + ')' : '');
const refsOf = (found: Recorded[]) => [...new Set(found.flatMap(row => row.invoiceId ? [invoiceRef(row.invoiceId)] : []))].slice(0, LISTED);
const WHICH = 'Check your statement to see which one really arrived before you correct anything.';

export async function moneyReply(db: SupabaseClient, tenant: Caller, request: MoneyRequest, now = new Date()): Promise<FormReply> {
  const may = (...needed: string[]) => needed.every(permission => tenant.permissions.includes(permission));
  const on = (key: string) => tenant.operatingContext.capabilities.includes(key);
  const area = (name: string) => '/workspace/capabilities/' + name;
  const today = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
  try {
    if (request.job === 'REFERENCE' || request.job === 'DUPLICATES') {
      if (!may('payments.manage')) return only('Your role doesn’t include payment records.', 'Ask the person who looks after payments.');
      const found = await recordedPayments(db, tenant, request.job === 'REFERENCE' ? request.reference : undefined);
      if (request.job === 'REFERENCE') {
        if (!found.length) return only('No payment is recorded with reference ' + request.reference + '.', 'I checked invoices, PAYGo payments and payments waiting to be matched. Capitals and spaces make no difference.');
        return only(found.length === 1 ? request.reference + ' is recorded once.' : 'Yes, ' + request.reference + ' is recorded ' + (found.length === 2 ? 'twice' : found.length + ' times') + '.', list(found.map(recordedLine)) + (found.length > 1 ? '\n\n' + WHICH : ''), refsOf(found));
      }
      const groups = new Map<string, Recorded[]>();
      for (const row of found) groups.set(row.key, [...(groups.get(row.key) ?? []), row]);
      const twice = [...groups].filter(([, group]) => group.length > 1);
      if (!twice.length) return only('No payment reference is recorded more than once.', 'Payments saved without a reference can’t be compared, so look at those by hand.');
      return only(twice.length + (twice.length === 1 ? ' reference is' : ' references are') + ' recorded more than once.', list(twice.map(([key, group]) => key + ': ' + group.map(row => row.where.trim() + ' ' + amount(row.amount, row.currency)).join(', and '))) + '\n\n' + WHICH, refsOf(twice.flatMap(([, group]) => group)));
    }

    if (!may('sales.read')) return only('Your role doesn’t include invoices.', 'Ask the business owner if you need them.');
    if (!on('SALES')) return only('There are no invoices to check here yet.', 'The owner can turn on Quotes and invoices in Settings.');
    if (request.job === 'RECORD' && !request.about) return only('Which customer paid?', 'Tell me their name, the amount and the payment reference, and I’ll open the right invoice.');
    const number = /^(?:invoice )?(inv-\d{1,10})$/i.exec(request.about)?.[1].toUpperCase();
    let customer: { id: string; name: string } | undefined, invoiceId: string | null = null;
    if (number) {
      const [invoice] = await rows<{ id: string; customer_id: string; status: string }>(db.from('invoices').select('id,customer_id,status').eq('organization_id', tenant.organizationId).eq('invoice_number', number).limit(1));
      if (!invoice) return only('I didn’t find invoice ' + number + '.');
      if (invoice.status !== 'ISSUED') return only(number + ' is no longer open.', 'It was cancelled, so nothing is due on it.', [invoiceRef(invoice.id)]);
      if (request.job === 'OWES' && request.payer && may('customer.read')) {
        const [owner] = await rows<{ name: string }>(db.from('customers').select('name').eq('organization_id', tenant.organizationId).eq('id', invoice.customer_id).limit(1));
        const words = request.payer.toLowerCase().split(/\s+/);
        if (owner && !words.every(word => owner.name.toLowerCase().includes(word))) return only(number + ' belongs to ' + owner.name + ', not ' + request.payer + '.', 'Ask me about ' + request.payer + ' by name, or give me the right invoice number.', [invoiceRef(invoice.id)]);
      }
      invoiceId = invoice.id; customer = { id: invoice.customer_id, name: number };
    } else {
      if (!may('customer.read')) return only('Your role doesn’t include customer records.', 'Ask me about an invoice by its number instead.');
      const found = await customersLike(db, tenant, request.about);
      if (!found.length) return only('I didn’t find a customer called “' + request.about + '”.', 'Check the name in Customers, or give me the invoice number.');
      if (found.length > 1) return whichCustomer(request.about, found);
      customer = found[0];
    }
    const money = await customerMoney(db, tenant, customer.id);
    const owed = invoiceId ? money.owed.filter(row => row.invoiceId === invoiceId) : money.owed;
    const waiting = money.noted.length && !invoiceId ? 'Already noted but not taken off yet: ' + money.noted.slice(0, 3).map(row => amount(row.amount, row.currency) + (row.reference ? ' (' + row.reference + ')' : '')).join(', ') + '. Match it in Payment reconciliation before asking for more.' : '';
    const refs = owed.flatMap(row => row.invoiceId ? [invoiceRef(row.invoiceId)] : []).slice(0, LISTED);
    const lines = list(owed.map(row => row.name + ': ' + amount(row.value, row.currency) + (row.disputed ? ', disputed' : row.due.slice(0, 10) < today ? ', overdue since ' + day(row.due) : ', due ' + day(row.due))));

    if (request.job === 'OWES') {
      // Money also sits outside invoices: a pay-as-you-go account, and refunds we owe them.
      const [accounts, refunds] = invoiceId ? [[], []] : await Promise.all([
        on('PAYGO') && may('paygo.read') ? rows<{ account_number: string; status: string; paid_until: string | null }>(db.from('paygo_accounts').select('account_number,status,paid_until').eq('organization_id', tenant.organizationId).eq('customer_id', customer.id).in('status', ['AWAITING_DEPOSIT', 'ACTIVE']).limit(SCAN)) : [],
        rows<{ refund_due: number }>(db.from('credit_notes').select('refund_due').eq('organization_id', tenant.organizationId).eq('customer_id', customer.id).eq('refund_status', 'DUE').limit(SCAN))]);
      const behind = accounts.filter(row => row.status === 'AWAITING_DEPOSIT' || !(row.paid_until && Date.parse(row.paid_until) > now.getTime()));
      const other = [...accounts.map(row => 'PAYGo ' + row.account_number + ': ' + (row.status === 'AWAITING_DEPOSIT' ? 'deposit not paid yet' : behind.includes(row) ? 'out of credit' : 'paid until ' + day(row.paid_until!))), ...(refunds.length ? ['We owe them a refund. Pay it back, then record the reference on the invoice.'] : [])].join('\n');
      if (!owed.length) return only(invoiceId ? number + ' is fully paid.' : behind.length ? customer.name + ' has no unpaid invoice, but ' + (behind.some(row => row.status === 'AWAITING_DEPOSIT') ? 'the PAYGo deposit is not paid yet.' : 'PAYGo is out of credit.') : money.invoices ? customer.name + ' owes nothing. Every invoice is paid.' : customer.name + ' has no invoices, so nothing is owed' + (other ? ' on one.' : '.'), [waiting, other, !invoiceId && on('PAYGO') && !may('paygo.read') ? 'I can’t see PAYGo credit for you.' : ''].filter(Boolean).join('\n\n'), invoiceId ? [invoiceRef(invoiceId)] : []);
      const remind = owed.find(row => !row.disputed), canRemind = remind && !waiting && may('payments.manage', 'communication.send') && on('COLLECTIONS');
      return { inference: say((invoiceId ? number + ' is not fully paid. ' : request.paid ? (waiting ? 'Not confirmed yet. ' : 'Not yet. ') + customer.name + ' still owes ' : 'Yes, ' + customer.name + ' owes ') + totals(owed) + (invoiceId ? ' is still owed.' : '.'), [lines, waiting, other].filter(Boolean).join('\n\n'), refs),
        openTools: [...(canRemind ? [{ label: 'Open the reminder', to: area('COLLECTIONS') + '?recordId=' + remind.obligationId + '&remind=1' }] : []),
          ...owed.flatMap(row => row.invoiceId ? [{ label: 'Open ' + row.name, to: area('SALES') + '?invoiceId=' + row.invoiceId }] : []).slice(0, 3)] };
    }

    if (request.reference && may('payments.manage')) {
      const used = await recordedPayments(db, tenant, request.reference);
      if (used.length) return only('Reference ' + request.reference + ' is already recorded.', list(used.map(recordedLine)) + '\n\nDon’t record it again. If this is a different payment, check its reference.', refsOf(used));
    }
    const open = owed.filter((row): row is Debt & { invoiceId: string } => Boolean(row.invoiceId));
    if (!open.length) return only(customer.name + ' has no unpaid invoice to put this on.', 'If the money did arrive, check whether it was for another customer or was paid twice.');
    const finance = may('payments.manage') && on('COLLECTIONS'), notes = may('sales.write') && on('PAYMENT_RECONCILIATION');
    const mobile = request.method === 'MOBILE_MONEY' || request.method === null, other = request.method !== 'MOBILE_MONEY';
    if (!may('payments.manage') && !may('sales.write')) return only('Your role can’t record payments.', 'Ask the person who looks after payments.');
    const query = (entries: Record<string, string>) => new URLSearchParams(Object.entries(entries).filter(([, value]) => value)).toString();
    const figure = request.amount === null ? '' : String(request.amount), several = open.length > 1;
    const openTools = open.slice(0, 3).flatMap(row => [
      ...(mobile && notes ? [{ label: several || other ? 'Mobile money on ' + row.name : 'Open the payment form', to: area('SALES') + '?' + query({ invoiceId: row.invoiceId, noted: 'MOBILE_MONEY', amount: figure, reference: request.reference, provider: request.provider }) }] : []),
      ...(other && finance ? [{ label: several || mobile ? (request.method === null ? 'Cash, bank or card on ' : 'Payment on ') + row.name : 'Open the payment form', to: area('COLLECTIONS') + '?' + query({ recordId: row.obligationId, pay: '1', amount: figure, method: request.method ?? '' }) }] : []),
    ]);
    if (!openTools.length) return only(mobile ? 'Mobile money paid to your own number or till needs Payment reconciliation, which is off.' : 'Payment follow-ups is off, so there is nowhere to record this yet.',
      'The owner can turn it on in Settings, under Work areas. Then ask me again and I’ll open the invoice.\n\n' + lines, refs);
    const over = request.amount !== null && open.every(row => row.value < request.amount!);
    return { inference: say(several ? customer.name + ' has ' + open.length + ' unpaid invoices. Choose the one this payment is for.' : 'The payment form for ' + open[0].name + ' is ready.',
      [lines, over ? 'The amount you gave is more than is owed on ' + (several ? 'any one of these.' : open[0].name + '.') : '', waiting,
        'Check the details and add the date, then save. ' + (mobile ? 'Mobile money comes off the balance once it is matched to your statement.' : 'The balance changes when you confirm the payment.')].filter(Boolean).join('\n\n'), refs), openTools };
  } catch { return only('I couldn’t check the payment records just now.', 'Nothing has changed. Ask me again in a moment.'); }
}

const MONEY = /\b(?:ow(?:e|es|ed|ing)|pa(?:y|ys|id|ying|yments?)|balances?|invoices?|debts?|arrears|deposits?|references?|settled?)\b/i;
/** The customers a question is about: the best match on their name, or on the question before it for "does she…". */
export async function customersNamed(db: SupabaseClient, tenant: Caller, question: string, previous = '') {
  const people = await rows<{ id: string; name: string }>(db.from('customers').select('id,name').eq('organization_id', tenant.organizationId).limit(SCAN));
  const named = (text: string) => {
    const words = new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2));
    const scored = people.map(row => ({ ...row, score: row.name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => words.has(word) && !/^(?:the|and|for|ltd|limited|farms?|solar|energy|test|live)$/.test(word)).length }));
    const best = Math.max(0, ...scored.map(row => row.score));
    return best ? scored.filter(row => row.score === best) : [];
  };
  const found = named(question);
  return found.length ? found : named(previous);
}

/** Real figures for a customer named in a wider question, so the reply is built on them and never on a guess. */
export async function moneyFacts(db: SupabaseClient, tenant: Caller, question: string, previous = '') {
  if (!MONEY.test(question)) return null;
  const unchecked = (reason: string) => ({ status: 'NOT_CHECKED' as const, reason });
  if (!['sales.read', 'customer.read'].every(permission => tenant.permissions.includes(permission)) || !tenant.operatingContext.capabilities.includes('SALES')) return unchecked('This person cannot open invoices here.');
  const found = await customersNamed(db, tenant, question, previous);
  if (!found.length) return unchecked('No customer in this question was matched to a record.');
  if (found.length > 3) return unchecked('Several customers match. Ask which one.');
  return { status: 'CHECKED' as const, customers: await Promise.all(found.map(async row => {
    const money = await customerMoney(db, tenant, row.id);
    return { customer: row.name, stillOwes: money.owed.length ? totals(money.owed) : 'Nothing', unpaid: money.owed.slice(0, LISTED).map(debt => ({ invoice: debt.name, amount: amount(debt.value, debt.currency), due: day(debt.due), disputed: debt.disputed })),
      paymentsNotedButNotTakenOffYet: money.noted.slice(0, LISTED).map(note => amount(note.amount, note.currency) + (note.reference ? ', reference ' + note.reference : '')) };
  })) };
}
