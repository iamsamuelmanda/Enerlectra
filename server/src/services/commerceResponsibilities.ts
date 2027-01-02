import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn, visitPartsStillInStock } from './repairHandoffs.js';
import { heldQuantities, roundStock, soldGoods } from './soldGoods.js';

/**
 * Selling, buying, stock and PAYGo are run by the team, not assigned to one person. Everyone whose role
 * can finish the next step sees it, until the record itself says it is done. Read straight from the
 * records: names, phone numbers and amounts are never fetched for Home.
 */
type Context = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
export type TeamItem = { id: string; ref: string; capability: string; capabilityLabel: string; title: string; nextStep: string;
  updatedAt: string; dueAt: string | null; href: string; shared: true; rank: 0 | 1 };
export type TeamGroup = { key: string; label: string; href: string; items: TeamItem[] };

/** Where each kind of record lives, who may read it and how it opens. Ellie's saved links use the same table. */
export const TEAM_RECORDS = {
  SALES: { capability: 'SALES', table: 'quotes', read: 'sales.read', column: 'quote_number', param: 'quoteId', title: (value: string) => 'Quote ' + value },
  SALES_INVOICE: { capability: 'SALES', table: 'invoices', read: 'sales.read', column: 'invoice_number', param: 'invoiceId', title: (value: string) => 'Invoice ' + value },
  SALES_HANDOVER: { capability: 'SALES', table: 'invoices', read: 'sales.read', column: 'invoice_number', param: 'invoiceId', opens: 'deliver', title: (value: string) => 'Invoice ' + value },
  COLLECTIONS: { capability: 'COLLECTIONS', table: 'collection_obligations', read: 'payments.manage', column: null, param: 'recordId', title: () => 'Customer payment' },
  LATE_PAYMENT: { capability: 'COLLECTIONS', table: 'collection_obligations', read: 'payments.manage', column: null, param: 'recordId', opens: 'remind', title: () => 'Customer payment' },
  STOCK_PRODUCT: { capability: 'STOCK', table: 'stock_products', read: 'stock.read', column: 'name', param: 'orderProduct', title: (value: string) => value },
  STOCK_ORDER: { capability: 'STOCK', table: 'purchase_orders', read: 'stock.read', column: 'po_number', param: 'purchaseOrderId', title: (value: string) => 'Purchase order ' + value },
  STOCK_VISIT: { capability: 'STOCK', table: 'field_service_orders', read: 'stock.read', column: null, param: 'partsVisit', title: () => 'Parts used on a visit' },
  MESSAGES: { capability: 'MESSAGES', table: 'communication_contacts', read: 'communication.read', column: null, param: 'contact', title: () => 'New enquiry' },
  PAYGO: { capability: 'PAYGO', table: 'paygo_accounts', read: 'paygo.read', column: 'account_number', param: 'accountId', title: (value: string) => 'PAYGo account ' + value },
} as const;
export type TeamRecordKind = keyof typeof TEAM_RECORDS;
export const isTeamRecordKind = (value: string): value is TeamRecordKind => Object.hasOwn(TEAM_RECORDS, value);
export const teamRecordHref = (kind: TeamRecordKind, id: string) =>
  (kind === 'MESSAGES' ? '/workspace/messages' : '/workspace/capabilities/' + TEAM_RECORDS[kind].capability) + '?' + TEAM_RECORDS[kind].param + '=' + encodeURIComponent(id)
  // The form that finishes the job opens with it, filled in for the person to check.
  + ('opens' in TEAM_RECORDS[kind] ? '&' + (TEAM_RECORDS[kind] as { opens: string }).opens + '=1' : '');

const PER_KIND = 4;
const SCAN = 200;
const DAY = 86_400_000;
const channels: Record<string, string> = { WHATSAPP: 'WhatsApp', SMS: 'SMS' };
const labels: Record<string, string> = { SALES: 'Quotes and invoices', COLLECTIONS: 'Payment follow-ups', STOCK: 'Stock', PAYGO: 'PAYGo', MESSAGES: 'Messages' };

export async function listTeamResponsibilities(db: SupabaseClient, context: Context, now = new Date()): Promise<TeamGroup[]> {
  const org = context.organizationId;
  const on = (area: string, ...needed: string[]) => context.operatingContext.capabilities.includes(area)
    && needed.every(permission => context.permissions.includes(permission));
  const rowsOf = async <T>(query: PromiseLike<unknown>): Promise<T[]> => {
    const { data, error } = await query as { data: T[] | null; error: unknown };
    if (error) throw error;
    return data ?? [];
  };
  const item = (kind: TeamRecordKind, id: string, title: string, nextStep: string, updatedAt: string, rank: 0 | 1, dueAt: string | null = null): TeamItem => ({
    id, ref: kind, capability: TEAM_RECORDS[kind].capability, capabilityLabel: labels[TEAM_RECORDS[kind].capability],
    title, nextStep, updatedAt, dueAt, href: teamRecordHref(kind, id), shared: true, rank });
  const today = now.toISOString().slice(0, 10);

  async function expiringQuotes() {
    const soon = new Date(now.getTime() + 3 * DAY).toISOString().slice(0, 10);
    const quotes = await rowsOf<{ id: string; quote_number: string; valid_until: string; updated_at: string }>(db.from('quotes')
      .select('id,quote_number,valid_until,updated_at').eq('organization_id', org).eq('status', 'SENT').lte('valid_until', soon)
      .order('valid_until').order('id').limit(PER_KIND));
    return quotes.map(quote => quote.valid_until < today
      ? item('SALES', quote.id, 'Quote ' + quote.quote_number + ' has expired', 'Follow up with the customer, or close the quote.', quote.updated_at, 0, quote.valid_until + 'T23:59:59Z')
      : item('SALES', quote.id, 'Quote ' + quote.quote_number + ' is waiting for an answer', 'Follow up before it expires.', quote.updated_at, 1, quote.valid_until + 'T23:59:59Z'));
  }

  const sold = on('SALES', 'sales.read') && on('STOCK', 'stock.read') ? soldGoods(db, org) : Promise.resolve(null);
  sold.catch(() => undefined);
  const onShelf = async (ids: string[]) => heldQuantities(db, org, ids);

  // Sold goods stay on the shelf in the records until someone hands them over.
  async function goodsToHandOver() {
    const goods = await sold;
    if (!goods?.lines.length) return [];
    // Goods that have not arrived cannot be handed over: the shortage or the order says what to do instead.
    const held = await onShelf(goods.lines.map(line => line.productId));
    const ready = new Set(goods.lines.filter(line => (held.get(line.productId) ?? 0) > 0).map(line => line.invoiceId));
    const due = goods.invoices.filter(invoice => ready.has(invoice.id));
    if (!due.length) return [];
    // Goods that an installation is still going to fit leave stock from the installation, not from here.
    const planned = await readIn<{ quote_id: string; installation_id: string }>(due.flatMap(invoice => invoice.quote_id ? [invoice.quote_id] : []),
      part => db.from('native_quote_installation_handoffs').select('quote_id,installation_id').eq('organization_id', org).in('quote_id', part));
    const unfinished = new Set((await readIn<{ id: string }>(planned.map(row => row.installation_id), part => db.from('installation_orders').select('id')
      .eq('organization_id', org).in('id', part).in('status', ['OPEN', 'PLANNED', 'SCHEDULED', 'IN_PROGRESS', 'ON_HOLD']))).map(row => row.id));
    const fitting = new Set(planned.filter(row => unfinished.has(row.installation_id)).map(row => row.quote_id));
    // One unit on the shelf cannot be handed to two customers.
    const contested = new Set(goods.lines.filter(line => (goods.owed.get(line.productId) ?? 0) > (held.get(line.productId) ?? 0) && goods.lines.some(other => other.productId === line.productId && other.invoiceId !== line.invoiceId)).map(line => line.invoiceId));
    return due.filter(invoice => !invoice.quote_id || !fitting.has(invoice.quote_id)).slice(0, PER_KIND)
      .map(invoice => item('SALES_HANDOVER', invoice.id, 'Invoice ' + invoice.invoice_number + ' has goods to hand over',
        contested.has(invoice.id) ? 'Other customers are waiting for the same goods. Decide who gets them first.' : invoice.quote_id ? 'Hand the goods over, or plan the installation.' : 'Hand the goods over so stock is right.', invoice.updated_at, 1));
  }

  // A return the customer had already paid for: the money is still theirs until someone records it as paid back.
  async function refundsToPay() {
    const due = await rowsOf<{ invoice_id: string; created_at: string }>(db.from('credit_notes').select('invoice_id,created_at')
      .eq('organization_id', org).eq('refund_status', 'DUE').order('created_at').order('id').limit(PER_KIND));
    if (!due.length) return [];
    const invoices = await rowsOf<{ id: string; invoice_number: string }>(db.from('invoices').select('id,invoice_number').eq('organization_id', org).in('id', due.map(row => row.invoice_id)));
    return due.flatMap(row => {
      const invoice = invoices.find(entry => entry.id === row.invoice_id);
      return invoice ? [item('SALES_INVOICE', invoice.id, 'A refund is due on invoice ' + invoice.invoice_number, 'Pay the customer back, then record the reference.', row.created_at, 0)] : [];
    });
  }

  async function latePayments() {
    const owed = await rowsOf<{ id: string; due_at: string; updated_at: string }>(db.from('collection_obligations').select('id,due_at,updated_at')
      .eq('organization_id', org).in('status', ['OPEN', 'PARTIALLY_PAID']).lt('due_at', now.toISOString()).order('due_at').order('id').limit(PER_KIND));
    const numbers = owed.length && on('SALES', 'sales.read') ? await rowsOf<{ invoice_number: string; collection_obligation_id: string }>(db.from('invoices')
      .select('invoice_number,collection_obligation_id').eq('organization_id', org).in('collection_obligation_id', owed.map(row => row.id))) : [];
    return owed.map(row => {
      const invoice = numbers.find(entry => entry.collection_obligation_id === row.id)?.invoice_number;
      return item('LATE_PAYMENT', row.id, invoice ? 'Invoice ' + invoice + ' is not paid' : 'A customer payment is late',
        'Send the customer a reminder.', row.updated_at, 0, row.due_at);
    });
  }

  type Order = { id: string; po_number: string; status: string; expected_on: string | null; updated_at: string };
  const openOrders = on('STOCK', 'stock.read') && ['stock.write', 'purchasing.write'].some(permission => context.permissions.includes(permission))
    ? rowsOf<Order>(db.from('purchase_orders').select('id,po_number,status,expected_on,updated_at').eq('organization_id', org)
      .in('status', ['DRAFT', 'ORDERED', 'PARTLY_RECEIVED']).order('updated_at', { ascending: false }).order('id').limit(SCAN)) : Promise.resolve([] as Order[]);

  // What is still to arrive, by product.
  const arriving = openOrders.then(async orders => {
    const lines = orders.length ? await readIn<{ product_id: string; quantity_ordered: number; quantity_received: number }>(orders.map(order => order.id),
      part => db.from('purchase_order_lines').select('product_id,quantity_ordered,quantity_received').eq('organization_id', org).in('purchase_order_id', part).limit(1000)) : [];
    const coming = new Map<string, number>();
    for (const line of lines) if (Number(line.quantity_ordered) > Number(line.quantity_received)) coming.set(line.product_id, roundStock((coming.get(line.product_id) ?? 0) + Number(line.quantity_ordered) - Number(line.quantity_received)));
    return coming;
  });
  arriving.catch(() => undefined);

  type Product = { id: string; name: string; reorder_level: number; updated_at: string };
  // More was sold than is on the shelf or on its way. This matters whether or not a reorder level was ever set.
  async function soldButShort() {
    const goods = await sold;
    if (!goods?.owed.size) return [];
    const ids = [...goods.owed.keys()], [held, coming] = await Promise.all([onShelf(ids), arriving]);
    const short = new Map(ids.map(id => [id, roundStock(goods.owed.get(id)! - (held.get(id) ?? 0) - (coming.get(id) ?? 0))] as const).filter(([, missing]) => missing > 0));
    if (!short.size) return [];
    const products = await readIn<Product>([...short.keys()], part => db.from('stock_products').select('id,name,reorder_level,updated_at').eq('organization_id', org).eq('status', 'ACTIVE').in('id', part));
    return products.sort((a, b) => a.name.localeCompare(b.name)).map(product => item('STOCK_PRODUCT', product.id, 'Not enough ' + product.name + ' for what is sold',
      short.get(product.id) + ' short. Order more from a supplier.', product.updated_at, 0));
  }

  async function lowStock() {
    const products = await rowsOf<Product>(db.from('stock_products')
      .select('id,name,reorder_level,updated_at').eq('organization_id', org).eq('status', 'ACTIVE').gt('reorder_level', 0).order('name').order('id').limit(500));
    const [short, held, coming] = await Promise.all([soldButShort(), onShelf(products.map(product => product.id)), arriving]);
    const said = new Set(short.map(entry => entry.id));
    return [...short, ...products.flatMap(product => {
      const left = held.get(product.id) ?? 0;
      if (left > Number(product.reorder_level) || coming.has(product.id) || said.has(product.id)) return [];
      return [item('STOCK_PRODUCT', product.id, product.name + (left > 0 ? ' is running low' : ' is out of stock'), (left > 0 ? left + ' left. ' : '') + 'Order more from a supplier.', product.updated_at, left > 0 ? 1 : 0)];
    }).sort((a, b) => a.rank - b.rank)].slice(0, PER_KIND);
  }

  async function ordersToMove() {
    const canOrder = context.permissions.includes('purchasing.write'), canReceive = context.permissions.includes('stock.write');
    return (await openOrders).flatMap(order => {
      if (order.status === 'DRAFT') return canOrder ? [item('STOCK_ORDER', order.id, 'Purchase order ' + order.po_number + ' has not been sent', 'Check it, send it to the supplier and mark it as ordered.', order.updated_at, 1)] : [];
      return order.expected_on && order.expected_on < today && canReceive
        ? [item('STOCK_ORDER', order.id, 'Purchase order ' + order.po_number + ' is late', 'Receive the goods if they arrived, or chase the supplier.', order.updated_at, 0, order.expected_on + 'T23:59:59Z')] : [];
    }).sort((a, b) => a.rank - b.rank).slice(0, PER_KIND);
  }

  async function partsToTakeOut() {
    return (await visitPartsStillInStock(db, org, { now })).slice(0, PER_KIND).map(visit => item('STOCK_VISIT', visit.visitId,
      'Parts used on a visit are still in stock', 'Take ' + visit.parts.map(part => part.quantity + ' × ' + part.productName).join(', ') + ' out of stock.', visit.finishedAt, 1));
  }

  async function paygoAccounts() {
    type Account = { id: string; account_number: string; paid_until: string | null; updated_at: string };
    const fields = 'id,account_number,paid_until,updated_at';
    const [out, waiting, failed] = await Promise.all([
      rowsOf<Account>(db.from('paygo_accounts').select(fields).eq('organization_id', org).eq('status', 'ACTIVE').lte('paid_until', now.toISOString()).order('paid_until', { ascending: false }).order('id').limit(PER_KIND)),
      rowsOf<Account>(db.from('paygo_accounts').select(fields).eq('organization_id', org).eq('status', 'AWAITING_DEPOSIT').order('updated_at', { ascending: false }).order('id').limit(PER_KIND)),
      rowsOf<{ account_id: string; delivery_status: string; created_at: string }>(db.from('paygo_tokens').select('account_id,delivery_status,created_at')
        .eq('organization_id', org).gte('created_at', new Date(now.getTime() - 14 * DAY).toISOString()).order('created_at', { ascending: false }).limit(SCAN)),
    ]);
    // A later token that arrived settles an earlier one that did not.
    const latest = new Map<string, { delivery_status: string; created_at: string }>();
    for (const token of failed) if (!latest.has(token.account_id)) latest.set(token.account_id, token);
    const unsent = [...latest].filter(([, token]) => token.delivery_status === 'FAILED').map(([id]) => id).slice(0, PER_KIND);
    const accounts = unsent.length ? await rowsOf<Account>(db.from('paygo_accounts').select(fields).eq('organization_id', org).in('id', unsent)) : [];
    const rows = [
      ...accounts.map(row => item('PAYGO', row.id, 'The token for ' + row.account_number + ' did not arrive', 'Send the token again.', row.updated_at, 0)),
      ...out.map(row => item('PAYGO', row.id, 'PAYGo account ' + row.account_number + ' is out of credit', 'Ask the customer to pay, or record their payment.', row.updated_at, 0, row.paid_until)),
      ...waiting.map(row => item('PAYGO', row.id, 'PAYGo account ' + row.account_number + ' is waiting for its deposit', 'Record the deposit when it is paid.', row.updated_at, 1)),
    ];
    return [...new Map(rows.reverse().map(row => [row.id, row])).values()].reverse();
  }

  // Someone new wrote in. Until a person says who they are, nothing else can be linked to them.
  async function newEnquiries() {
    const contacts = await rowsOf<{ id: string; channel: string; updated_at: string }>(db.from('communication_contacts').select('id,channel,updated_at')
      .eq('organization_id', org).eq('verification_status', 'UNMATCHED').is('customer_id', null).is('party_id', null)
      .in('channel', Object.keys(channels)).gte('updated_at', new Date(now.getTime() - 14 * DAY).toISOString()).order('updated_at', { ascending: false }).order('id').limit(20));
    if (!contacts.length) return [];
    const messages = await rowsOf<{ contact_id: string; direction: string; occurred_at: string }>(db.from('communication_messages').select('contact_id,direction,occurred_at')
      .eq('organization_id', org).in('contact_id', contacts.map(contact => contact.id)).order('occurred_at', { ascending: false }).limit(SCAN));
    return contacts.flatMap(contact => {
      const last = messages.find(message => message.contact_id === contact.id);
      return last?.direction === 'INBOUND' ? [item('MESSAGES', contact.id, 'New enquiry on ' + channels[contact.channel],
        'Reply, and save who they are.', last.occurred_at, 0)] : [];
    }).slice(0, PER_KIND);
  }

  // A customer we already know has written and heard nothing: for a day by text, or for four hours on WhatsApp, which
  // closes the reply after 24. Their last message may be a fault nobody has logged.
  async function customersWaiting() {
    const contacts = await rowsOf<{ id: string; channel: string; customer_id: string }>(db.from('communication_contacts').select('id,channel,customer_id')
      .eq('organization_id', org).not('customer_id', 'is', null).in('channel', Object.keys(channels)).gte('updated_at', new Date(now.getTime() - 14 * DAY).toISOString()).order('updated_at', { ascending: false }).order('id').limit(20));
    if (!contacts.length) return [];
    const [messages, people] = await Promise.all([
      rowsOf<{ contact_id: string; direction: string; occurred_at: string }>(db.from('communication_messages').select('contact_id,direction,occurred_at').eq('organization_id', org).in('contact_id', contacts.map(contact => contact.id)).order('occurred_at', { ascending: false }).limit(SCAN)),
      rowsOf<{ id: string; name: string }>(db.from('customers').select('id,name').eq('organization_id', org).in('id', contacts.map(contact => contact.customer_id)))]);
    return contacts.flatMap(contact => {
      const last = messages.find(message => message.contact_id === contact.id), name = people.find(row => row.id === contact.customer_id)?.name;
      return name && last?.direction === 'INBOUND' && Date.parse(last.occurred_at) < now.getTime() - (contact.channel === 'WHATSAPP' ? DAY / 6 : DAY) ? [item('MESSAGES', contact.id, name + ' is waiting for a reply',
        'They wrote on ' + channels[contact.channel] + ' and nobody has answered.' + (contact.channel !== 'WHATSAPP' ? '' : Date.parse(last.occurred_at) < now.getTime() - DAY ? ' WhatsApp no longer allows a reply, so call them.' : ' Reply within 24 hours of their message.'), last.occurred_at, 0)] : [];
    }).slice(0, PER_KIND);
  }

  const group = async (key: string, wanted: Array<Promise<TeamItem[]>>): Promise<TeamGroup> =>
    ({ key, label: labels[key], href: key === 'MESSAGES' ? '/workspace/messages' : '/workspace/capabilities/' + key, items: (await Promise.all(wanted)).flat() });
  return Promise.all([
    group('SALES', [
      ...(on('SALES', 'sales.read', 'sales.write') ? [expiringQuotes(), refundsToPay()] : []),
      ...(on('SALES', 'sales.read') && on('STOCK', 'stock.read', 'stock.write') ? [goodsToHandOver()] : []),
    ]),
    group('COLLECTIONS', on('COLLECTIONS', 'payments.manage') ? [latePayments()] : []),
    group('STOCK', [
      ...(on('STOCK', 'stock.read', 'purchasing.write') ? [lowStock()] : []),
      ordersToMove(),
      ...(on('STOCK', 'stock.read', 'stock.write') && context.operatingContext.capabilities.includes('FIELD_SERVICE') ? [partsToTakeOut()] : []),
    ]),
    group('MESSAGES', ['communication.read', 'customer.write'].every(permission => context.permissions.includes(permission)) ? [newEnquiries(), customersWaiting()] : []),
    group('PAYGO', on('PAYGO', 'paygo.read', 'paygo.write') ? [paygoAccounts()] : []),
  ]).then(groups => groups.filter(entry => entry.items.length));
}

/**
 * Home says "A customer payment is late", because anyone walking past can read it. Asked by someone who may see customers,
 * Ellie says whose payment it is and how much. If the names cannot be read, the plain wording stays.
 */
export async function whoseItems<T extends { ref?: string; id: string; title: string }>(db: SupabaseClient, context: Context, items: T[]): Promise<T[]> {
  if (!context.permissions.includes('customer.read')) return items;
  const org = context.organizationId, ids = (...kinds: string[]) => items.filter(row => row.ref && kinds.includes(row.ref)).map(row => row.id);
  const read = async <R>(table: string, fields: string, wanted: string[]): Promise<R[]> => {
    if (!wanted.length) return [];
    const { data, error } = await db.from(table).select(fields).eq('organization_id', org).in('id', wanted) as unknown as { data: R[] | null; error: unknown };
    if (error) throw error;
    return data ?? [];
  };
  try {
    type Owned = { id: string; customer_id: string | null };
    const [debts, invoices, accounts] = await Promise.all([
      read<Owned & { currency: string; amount_due: number; amount_allocated: number }>('collection_obligations', 'id,customer_id,currency,amount_due,amount_allocated', ids('LATE_PAYMENT')),
      read<Owned>('invoices', 'id,customer_id', ids('SALES_INVOICE', 'SALES_HANDOVER')), read<Owned>('paygo_accounts', 'id,customer_id', ids('PAYGO'))]);
    const owners = new Map([...debts, ...invoices, ...accounts].map(row => [row.id, row.customer_id])), left = new Map(debts.map(row => [row.id, row.currency + ' '
      + (Number(row.amount_due) - Number(row.amount_allocated)).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 })]));
    const names = new Map((await read<{ id: string; name: string }>('customers', 'id,name', [...new Set([...owners.values()].filter((id): id is string => Boolean(id)))])).map(row => [row.id, row.name]));
    return items.map(row => {
      const name = names.get(owners.get(row.id) ?? ''), owed = row.ref === 'LATE_PAYMENT' ? left.get(row.id) : undefined;
      if (owed && !/\binvoice\b/i.test(row.title)) return { ...row, title: (name ?? 'A customer') + ' owes ' + owed };
      const titled = name ? row.title.replace(/\b(Invoice|invoice|PAYGo account|The token for) (\S+)/, (_, kind: string, number: string) => kind + ' ' + number + ' for ' + name) : row.title;
      return { ...row, title: titled + (owed ? ', ' + owed : '') };
    });
  } catch { return items; }
}
