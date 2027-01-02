import { supplierBillsDue } from './taxInvoices/bills.js';
import { taxInvoicesDue } from './taxInvoices/due.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieInference } from 'enerlectra-core/ai/ellie.js';
import { readIn } from './repairHandoffs.js';
import { roundStock, soldQuantities } from './soldGoods.js';
import { productStem } from './productWords.js';

/**
 * Everyday questions about sales, money, stock, buying and PAYGo, answered from the records themselves.
 * No model counts, adds or guesses any of it, and nobody hears about an area their role cannot open.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
export type BusinessQuestion =
  | { topic: 'UNPAID' | 'HANDOVER' | 'TAX' | 'RESTOCK' | 'ON_ORDER' | 'SUPPLIER_BILLS' | 'OUT_OF_CREDIT'; product?: undefined }
  | { topic: 'STOCK'; product: string | null }
  | { topic: 'SOLD'; period: 'today' | 'yesterday' | 'this week' | 'this month' };

const LISTED = 6;
const SCAN = 1000;
const DAY = 86_400_000;
// The business day in Zambia, which keeps one time all year.
const LOCAL_OFFSET = 2 * 3_600_000;
const NEEDS: Record<BusinessQuestion['topic'], { area: string; read: string[]; name: string }> = {
  UNPAID: { area: 'SALES', read: ['sales.read'], name: 'invoices' },
  SOLD: { area: 'SALES', read: ['sales.read'], name: 'invoices' },
  HANDOVER: { area: 'SALES', read: ['sales.read'], name: 'invoices' },
  TAX: { area: 'SALES', read: ['sales.read'], name: 'invoices' },
  STOCK: { area: 'STOCK', read: ['stock.read'], name: 'stock' },
  RESTOCK: { area: 'STOCK', read: ['stock.read'], name: 'stock' },
  ON_ORDER: { area: 'STOCK', read: ['purchasing.read'], name: 'purchase orders' },
  SUPPLIER_BILLS: { area: 'STOCK', read: ['purchasing.read'], name: 'supplier bills' },
  OUT_OF_CREDIT: { area: 'PAYGO', read: ['paygo.read'], name: 'PAYGo accounts' },
};

/** Only plain, complete questions. Anything with a condition or a reason in it goes to Ellie's usual answer. */
export function businessQuestion(message: string): BusinessQuestion | null {
  const clean = message.trim().toLowerCase().replace(/[’']/g, '').replace(/[?!.\s]+$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could) you\s+)?(?:please\s+)?(?:(?:tell|show) me\s+|list\s+)?/, '').replace(/,? please$/, '');
  const is = (...patterns: string[]) => patterns.some(pattern => new RegExp('^(?:' + pattern + ')$').test(clean));
  if (is('(?:which |what )?(?:invoices|customers|payments|bills) (?:are|have|is) (?:unpaid|not paid|outstanding|overdue|late|not been paid|due)(?: now| today)?',
    '(?:all |the |my |our )?(?:unpaid|outstanding|overdue|late) (?:invoices|payments|bills)', 'who (?:still )?(?:owes|is owing) (?:us|me)(?: money)?',
    'who (?:hasnt|has not|havent|have not) paid(?: us| me| yet)?', 'which customers (?:still )?owe (?:us|me)(?: money)?', 'how much (?:are we|am i|is) owed(?: to (?:us|me))?')) return { topic: 'UNPAID' };
  if (is('(?:what|which)(?: products| items| stock| goods)? (?:needs?|need) (?:restocking|reordering|to be (?:restocked|reordered|ordered))',
    'what (?:should|do) (?:we|i) (?:need to )?(?:order|reorder|restock|buy)(?: more of)?(?: now| today)?', '(?:what|which)(?: products| items| stock)? (?:is|are) (?:running )?(?:low|out)(?: of stock| on stock| in stock)?',
    '(?:what are we |are we )(?:running )?(?:low on|out of)', '(?:the )?low stock')) return { topic: 'RESTOCK' };
  if (is('(?:what|which) (?:goods |orders |invoices |sales )?(?:still )?(?:need|needs|have|are waiting) to be (?:delivered|handed over)', '(?:what|which) (?:goods|sales|invoices)? ?(?:have|has|are)(?:nt| not)(?: been)?(?: delivered| handed over)(?: yet)?')) return { topic: 'HANDOVER' };
  if (is('(?:whats|what is|what do we have) on order', '(?:which|what) (?:purchase )?orders are (?:open|late|coming|on the way)', '(?:the |our )?(?:open )?purchase orders', 'what are we waiting for from suppliers')) return { topic: 'ON_ORDER' };
  if (is('(?:which|what) (?:paygo |pay as you go )?(?:accounts|customers) (?:are|have run) out(?: of)? ?(?:credit)?', 'who (?:is|has run) out of credit', '(?:the )?paygo accounts out of credit')) return { topic: 'OUT_OF_CREDIT' };
  if (is('(?:which|what) (?:tax )?invoices (?:have not|havent|are not|arent|still have to|still need to)(?: been| be| go)?(?: sent)?(?: to| with)?(?: registered with)? (?:the )?zra(?: yet)?', '(?:which|what) invoices (?:still )?need to (?:be sent|go) to (?:the )?zra',
    '(?:are|have) (?:all )?(?:our|my|the) invoices (?:been )?(?:sent to|registered with|with) (?:the )?zra', '(?:the |our )?(?:unsent |missing )?tax invoices')) return { topic: 'TAX' };
  if (is('(?:which|what) (?:supplier|suppliers) (?:bills|invoices) (?:are|still)? ?(?:waiting|need checking|need an answer|need answering)(?: for (?:us|me|an answer|our answer|my answer))?',
    '(?:the |our )?suppliers? (?:bills|invoices)(?: from zra)?', '(?:which|what) bills (?:have|did) (?:our )?suppliers sen[dt](?: us)?')) return { topic: 'SUPPLIER_BILLS' };
  const sold = /^(?:what|how much|how many|what sales) (?:did we|have we|did i|have i) (?:sell|sold|make|made|invoice|invoiced)(?: (today|yesterday|this week|this month))?$/.exec(clean)
    ?? /^(?:whats |what are |what were )?(?:the |our |my )?sales (today|yesterday|this week|this month)$/.exec(clean) ?? /^(today|yesterday|this week|this month)s sales$/.exec(clean);
  if (sold) return { topic: 'SOLD', period: (sold[1] ?? 'today') as 'today' };
  if (is('how much stock (?:do we have|is there|is left|have we got)(?: left)?', '(?:whats|what is|what do we have|what have we got)(?: left)? in (?:stock|the store|the warehouse)', '(?:our |the )?stock levels?', 'what stock do we have(?: left)?')) return { topic: 'STOCK', product: null };
  const one = /^how (?:many|much) (.{2,80}?) (?:do we have|have we got|are left|is left|are there|are in stock|is in stock)(?: left| in stock)?$/.exec(clean) ?? /^(?:do we have|is there|are there) (?:any )?(.{2,80}?) (?:in stock|left)$/.exec(clean);
  return one ? { topic: 'STOCK', product: one[1] } : null;
}

const plural = (count: number, one: string, many: string) => count + ' ' + (count === 1 ? one : many);
const amount = (value: number, currency: string) => currency + ' ' + value.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
const day = (value: string) => new Date(value.length === 10 ? value + 'T00:00:00Z' : value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Lusaka' });
const totals = (rows: Array<{ currency: string; value: number }>) => {
  const sums = new Map<string, number>();
  for (const row of rows) sums.set(row.currency, Math.round(((sums.get(row.currency) ?? 0) + row.value) * 100) / 100);
  return [...sums].map(([currency, value]) => amount(value, currency)).join(' and ');
};
const answer = (summary: string, rationale = '', evidenceUsed: string[] = []): EllieInference =>
  ({ summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, evidenceUsed, targetResourceIds: [] });
const numbered = (lines: string[], total = lines.length) => lines.slice(0, LISTED).map((line, index) => (index + 1) + '. ' + line).join('\n')
  + (total > LISTED ? '\n\nThere are ' + (total - LISTED) + ' more.' : '');

export async function businessAnswer(db: SupabaseClient, tenant: Caller, question: BusinessQuestion, now = new Date()): Promise<EllieInference> {
  const need = NEEDS[question.topic];
  if (!need.read.every(permission => tenant.permissions.includes(permission))) return answer('Your role doesn’t include ' + need.name + '.', 'Ask the business owner if you need them.');
  if (!tenant.operatingContext.capabilities.includes(need.area)) return answer('There are no ' + need.name + ' to check here yet.', 'The owner can turn on ' + (need.area === 'SALES' ? 'Quotes and invoices' : need.area === 'STOCK' ? 'Stock' : 'PAYGo') + ' in Settings.');
  try { return await read(db, tenant, question, now); }
  catch { return answer('I couldn’t check ' + need.name + ' just now.', 'Ask me again in a moment.'); }
}

async function read(db: SupabaseClient, tenant: Caller, question: BusinessQuestion, now: Date): Promise<EllieInference> {
  const org = tenant.organizationId;
  const rowsOf = async <T>(query: PromiseLike<unknown>): Promise<T[]> => {
    const { data, error } = await query as { data: T[] | null; error: unknown };
    if (error) throw error;
    return data ?? [];
  };
  const localDay = (shift = 0) => new Date(now.getTime() + LOCAL_OFFSET + shift * DAY).toISOString().slice(0, 10);
  // A figure drawn from part of the records is never given as if it were all of them.
  const whole = <T>(rows: T[]) => { if (rows.length >= SCAN) throw new Error('ELLIE_ANSWER_TOO_LARGE'); return rows; };
  const names = async (ids: Array<string | null>) => !tenant.permissions.includes('customer.read') ? new Map<string, string>()
    : new Map((await readIn<{ id: string; name: string }>(ids.filter((id): id is string => Boolean(id)), part => db.from('customers').select('id,name').eq('organization_id', org).in('id', part))).map(row => [row.id, row.name]));

  if (question.topic === 'UNPAID') {
    const owed = whole(await rowsOf<{ id: string; amount_due: number; amount_allocated: number }>(db.from('collection_obligations').select('id,amount_due,amount_allocated')
      .eq('organization_id', org).in('status', ['OPEN', 'PARTIALLY_PAID', 'DISPUTED']).limit(SCAN)));
    const left = new Map(owed.map(row => [row.id, Math.round((Number(row.amount_due) - Number(row.amount_allocated)) * 100) / 100]));
    const invoices = (await readIn<{ id: string; invoice_number: string; customer_id: string; due_date: string; currency: string; collection_obligation_id: string }>([...left.keys()],
      part => db.from('invoices').select('id,invoice_number,customer_id,due_date,currency,collection_obligation_id').eq('organization_id', org).eq('status', 'ISSUED').in('collection_obligation_id', part)))
      .map(row => ({ ...row, value: left.get(row.collection_obligation_id) ?? 0 })).filter(row => row.value > 0)
      .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.invoice_number.localeCompare(b.invoice_number));
    if (!invoices.length) return answer('No invoices are unpaid.');
    const today = localDay(), late = invoices.filter(row => row.due_date < today).length, who = await names(invoices.slice(0, LISTED).map(row => row.customer_id));
    return answer(plural(invoices.length, 'invoice is', 'invoices are') + ' unpaid, ' + totals(invoices) + ' in all' + (late ? '. ' + late + ' ' + (late === 1 ? 'is' : 'are') + ' overdue.' : '.'),
      numbered(invoices.map(row => row.invoice_number + (who.get(row.customer_id) ? ', ' + who.get(row.customer_id) : '') + ': ' + amount(row.value, row.currency) + (row.due_date < today ? ', overdue since ' : ', due ') + day(row.due_date))),
      invoices.slice(0, LISTED).map(row => 'attention:SALES_INVOICE:' + row.id));
  }

  if (question.topic === 'SOLD') {
    const weekday = (new Date(now.getTime() + LOCAL_OFFSET).getUTCDay() + 6) % 7;
    const from = question.period === 'today' ? localDay() : question.period === 'yesterday' ? localDay(-1) : question.period === 'this week' ? localDay(-weekday) : localDay().slice(0, 8) + '01';
    const to = question.period === 'yesterday' ? localDay(-1) : localDay();
    const invoices = whole(await rowsOf<{ id: string; invoice_number: string; customer_id: string; currency: string; total: number }>(db.from('invoices').select('id,invoice_number,customer_id,currency,total')
      .eq('organization_id', org).eq('status', 'ISSUED').gte('issue_date', from).lte('issue_date', to).order('created_at', { ascending: false }).limit(SCAN)));
    if (!invoices.length) return answer('No invoices were raised ' + question.period + '.');
    const who = await names(invoices.slice(0, LISTED).map(row => row.customer_id));
    return answer(plural(invoices.length, 'invoice was', 'invoices were') + ' raised ' + question.period + ', ' + totals(invoices.map(row => ({ currency: row.currency, value: Number(row.total) }))) + ' in all.',
      numbered(invoices.map(row => row.invoice_number + (who.get(row.customer_id) ? ', ' + who.get(row.customer_id) : '') + ': ' + amount(Number(row.total), row.currency))) + '\n\nAn invoice is a sale, not proof that the money arrived.',
      invoices.slice(0, LISTED).map(row => 'attention:SALES_INVOICE:' + row.id));
  }

  if (question.topic === 'TAX') {
    const due = await taxInvoicesDue(db, org, now);
    if (!due) return answer('Tax invoices can’t be sent from here yet.', 'The owner can connect DigiTax in Settings.');
    if (!due.length) return answer('ZRA has registered every invoice raised since DigiTax was connected.');
    const told = { NEEDS_ATTENTION: 'did not go through', NOT_SENT: 'not sent', WAITING: 'sent, waiting for ZRA' };
    return answer(plural(due.length, 'invoice is', 'invoices are') + ' not registered with ZRA yet.', numbered(due.map(row => row.number + ': ' + told[row.state])), due.slice(0, LISTED).map(row => 'attention:SALES_TAX:' + row.id));
  }

  if (question.topic === 'HANDOVER') {
    const lines = await openLines(db, org);
    if (!lines.length) return answer('Everything sold has been handed over.');
    return answer(plural(lines.length, 'invoice still has', 'invoices still have') + ' goods to hand over.',
      numbered(lines.map(row => row.number + ': ' + row.goods.join(', '))), lines.slice(0, LISTED).map(row => 'attention:SALES_HANDOVER:' + row.id));
  }

  if (question.topic === 'STOCK' || question.topic === 'RESTOCK') {
    const products = whole(await rowsOf<{ id: string; name: string; sku: string; unit: string | null; reorder_level: number }>(db.from('stock_products').select('id,name,sku,unit,reorder_level')
      .eq('organization_id', org).eq('status', 'ACTIVE').order('name').limit(SCAN)));
    if (!products.length) return answer('No products are saved in stock yet.');
    const levels = await readIn<{ product_id: string; quantity: number }>(products.map(row => row.id), part => db.from('stock_levels').select('product_id,quantity').eq('organization_id', org).in('product_id', part).limit(SCAN));
    const held = new Map<string, number>();
    for (const level of levels) held.set(level.product_id, (held.get(level.product_id) ?? 0) + Number(level.quantity));
    const owed = await soldQuantities(db, tenant);
    const counted = products.map(row => {
      const left = roundStock(held.get(row.id) ?? 0), sold = owed.get(row.id) ?? 0, reorder = Number(row.reorder_level);
      return { ...row, left, sold, low: sold > left || (reorder > 0 && left <= reorder) };
    });
    const line = (row: typeof counted[number]) => row.name + ': ' + row.left + (row.unit && row.unit !== 'unit' ? ' ' + row.unit : '') + (row.sold > row.left ? ', ' + row.sold + ' sold and not handed over' : row.low ? ', reorder at ' + Number(row.reorder_level) : '');
    const refs = (rows: typeof counted) => rows.slice(0, LISTED).map(row => 'attention:STOCK_PRODUCT:' + row.id);
    if (question.topic === 'RESTOCK') {
      const low = counted.filter(row => row.low).sort((a, b) => Number(b.sold > b.left) - Number(a.sold > a.left) || a.left / (Number(a.reorder_level) || 1) - b.left / (Number(b.reorder_level) || 1));
      if (!low.length) return answer('Nothing needs restocking.', counted.some(row => Number(row.reorder_level) > 0) ? '' : 'No product has a reorder level yet. Set one in Stock and I’ll tell you when it runs low.');
      return answer(plural(low.length, 'product needs', 'products need') + ' restocking.', numbered(low.map(line)), refs(low));
    }
    const asked = question.topic === 'STOCK' ? (question as { product: string | null }).product : null;
    if (asked) {
      const words = asked.replace(/^(?:the|our|any)\s+/, '').split(/[^a-z0-9.]+/).map(productStem).filter(Boolean);
      const matches = counted.filter(row => words.length && words.every(word => (row.name + ' ' + row.sku).toLowerCase().includes(word)));
      if (!matches.length) return answer('I didn’t find that product in stock.', 'Try the name it has in Stock.');
      return answer(matches.length === 1 ? 'You have ' + matches[0].left + ' ' + (matches[0].unit && matches[0].unit !== 'unit' ? matches[0].unit + ' of ' : '× ') + matches[0].name + ' in stock.' : matches.length + ' products match.',
        matches.length === 1 ? matches[0].sold > matches[0].left ? matches[0].sold + ' are sold and not handed over, so you are ' + roundStock(matches[0].sold - matches[0].left) + ' short.' : matches[0].low ? 'That is at or below your reorder level of ' + Number(matches[0].reorder_level) + '.' : '' : numbered(matches.map(line)), refs(matches));
    }
    const low = counted.filter(row => row.low).length, ordered = counted.slice().sort((a, b) => Number(b.low) - Number(a.low));
    return answer('You have ' + plural(counted.filter(row => row.left > 0).length, 'product', 'products') + ' in stock.' + (low ? ' ' + low + ' ' + (low === 1 ? 'is' : 'are') + ' running low.' : ''), numbered(ordered.map(line)), refs(ordered));
  }

  if (question.topic === 'ON_ORDER') {
    const orders = whole(await rowsOf<{ id: string; po_number: string; status: string; expected_on: string | null }>(db.from('purchase_orders').select('id,po_number,status,expected_on')
      .eq('organization_id', org).in('status', ['ORDERED', 'PARTLY_RECEIVED']).order('expected_on').limit(SCAN)));
    if (!orders.length) return answer('Nothing is on order.');
    const today = localDay(), late = orders.filter(row => row.expected_on && row.expected_on < today).length;
    return answer(plural(orders.length, 'purchase order is', 'purchase orders are') + ' open' + (late ? ', ' + late + ' of them late.' : '.'),
      numbered(orders.map(row => row.po_number + (row.status === 'PARTLY_RECEIVED' ? ', partly received' : '') + (row.expected_on ? row.expected_on < today ? ', expected ' + day(row.expected_on) + ' and now late' : ', expected ' + day(row.expected_on) : ', no delivery date'))),
      orders.slice(0, LISTED).map(row => 'attention:STOCK_ORDER:' + row.id));
  }

  if (question.topic === 'SUPPLIER_BILLS') {
    if (!await taxInvoicesDue(db, org, now)) return answer('Supplier bills can’t be read from here yet.', 'The owner can connect DigiTax in Settings.');
    const bills = await supplierBillsDue(db, org, SCAN);
    if (!bills.length) return answer('No supplier bills are waiting for an answer.');
    return answer(plural(bills.length, 'supplier bill needs', 'supplier bills need') + ' an answer for ZRA.',
      numbered(bills.map(row => row.number + (row.supplier ? ', ' + row.supplier : '') + (row.state === 'NEEDS_ATTENTION' ? ': needs another look' : ': check it against what arrived'))), bills.slice(0, LISTED).map(row => 'attention:SUPPLIER_BILL:' + row.id));
  }

  const accounts = whole(await rowsOf<{ id: string; account_number: string; customer_id: string; paid_until: string }>(db.from('paygo_accounts').select('id,account_number,customer_id,paid_until')
    .eq('organization_id', org).eq('status', 'ACTIVE').lte('paid_until', now.toISOString()).order('paid_until').limit(SCAN)));
  if (!accounts.length) return answer('No PAYGo accounts are out of credit.');
  const who = await names(accounts.slice(0, LISTED).map(row => row.customer_id));
  return answer(plural(accounts.length, 'PAYGo account is', 'PAYGo accounts are') + ' out of credit.',
    numbered(accounts.map(row => row.account_number + (who.get(row.customer_id) ? ', ' + who.get(row.customer_id) : '') + ': ran out ' + day(row.paid_until))),
    accounts.slice(0, LISTED).map(row => 'attention:PAYGO:' + row.id));
}

async function openLines(db: SupabaseClient, organizationId: string) {
  const invoices = await db.from('invoices').select('id,invoice_number').eq('organization_id', organizationId).eq('status', 'ISSUED').order('updated_at', { ascending: false }).limit(SCAN);
  if (invoices.error) throw invoices.error;
  if ((invoices.data ?? []).length >= SCAN) throw new Error('ELLIE_ANSWER_TOO_LARGE');
  const lines = await readIn<{ document_id: string; product_id: string | null; description: string; quantity: number; quantity_delivered: number; quantity_credited: number }>((invoices.data ?? []).map(row => row.id),
    part => db.from('sales_document_lines').select('document_id,product_id,description,quantity,quantity_delivered,quantity_credited').eq('organization_id', organizationId).eq('document_kind', 'INVOICE').in('document_id', part).limit(SCAN));
  return (invoices.data ?? []).flatMap(invoice => {
    const goods = lines.filter(line => line.document_id === invoice.id && line.product_id).flatMap(line => {
      const left = Number(line.quantity) - Number(line.quantity_delivered ?? 0) - Number(line.quantity_credited ?? 0);
      return left > 0 ? [Number(left.toFixed(3)) + ' × ' + line.description] : [];
    });
    return goods.length ? [{ id: invoice.id as string, number: invoice.invoice_number as string, goods }] : [];
  });
}
