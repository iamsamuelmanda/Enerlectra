import type { SupabaseClient } from '@supabase/supabase-js';
import { productStem } from './productWords.js';
import { taxInvoicesDue } from './taxInvoices/due.js';
import { heldQuantities, quantityToOrder, roundStock, soldQuantities } from './soldGoods.js';
import type { EllieInference } from 'enerlectra-core/ai/ellie.js';

/**
 * "Remind Chanda to pay", "order more cable", "register Mary Banda". Ellie finds the record and opens the
 * form people already use, filled in. She saves and sends nothing: the person checks it and presses the button.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
export type FormRequest =
  | { job: 'ADD_CUSTOMER'; name: string; phone: string }
  | { job: 'REMIND' | 'ORDER' | 'RECEIVE' | 'HAND_OVER' | 'TAX_INVOICE'; about: string }
  | { job: 'QUOTE' | 'INVOICE'; about: string };
export type RestockProposal = { supplierId: string; supplierName: string; productId: string; productName: string; quantity: number; unitCost: number; currency: string };
export type FormReply = { inference: EllieInference; openTools: Array<{ label: string; to: string }>; restock?: RestockProposal };

export function formRequest(message: string): FormRequest | null {
  const clean = message.trim().replace(/[?!.\s]+$/, '').replace(/\s+/g, ' ')
    .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could|will) you\s+)?(?:help me\s+)?(?:to\s+)?(?:please\s+)?/i, '').replace(/,? please$/i, '');
  if (clean.length > 200) return null;
  const add = /^(?:register|add|create|save)(?: (?:a|the|this|our))?(?: new)? customer(?: record)?(?:(?: called| named|:)? (.{2,160}))?$/i.exec(clean);
  if (add) {
    const phone = /(?:\+|\b)\d[\d ()-]{6,18}\d\b/.exec(add[1] ?? '')?.[0].trim() ?? '';
    const name = (add[1] ?? '').replace(phone, '').replace(/[,\s]*(?:on|with|at|phone|number|phone number|mobile)?[,:\s]*$/i, '').replace(/^(?:called|named)\s+/i, '').trim();
    return { job: 'ADD_CUSTOMER', name, phone };
  }
  const remind = /^(?:(?:send|write|draft|prepare) a (?:message|text|whatsapp)(?: message)? (?:to|for) (.{2,80}?) about (?:the|their|his|her) (?:late |unpaid )?(?:payment|invoice|bill|balance)|remind (.{2,80}?) to pay(?: us)?(?: (?:the|their|his|her) (?:invoice|bill|balance))?|(?:send|write|draft|prepare) (.{2,80}?) a (?:payment )?reminder(?: to pay)?|(?:send|write|draft|prepare) a (?:payment )?reminder (?:to|for) (.{2,80}?))$/i.exec(clean);
  if (remind) return { job: 'REMIND', about: (remind[1] ?? remind[2] ?? remind[3] ?? remind[4]).trim() };
  const order = /^(?:order|buy|reorder|restock)(?: (?:some|more|some more|the|our))? (.{2,80}?)(?: (?:again|from the supplier))?$/i.exec(clean)
    ?? /^(?:prepare|draft|make|create) (?:a|an) (?:purchase |supplier )?order for (?:more )?(.{2,80})$/i.exec(clean);
  if (order) return { job: 'ORDER', about: order[1].trim() };
  const receive = /^(?:receive|record (?:the )?(?:delivery|arrival) (?:of|for)) (?:(?:the )?goods (?:for|from|on) )?(?:purchase order )?(PO-\d{1,10})$/i.exec(clean);
  if (receive) return { job: 'RECEIVE', about: receive[1].toUpperCase() };
  const handOver = /^(?:deliver|hand over)(?: the)?(?: goods)?(?: (?:for|on))?(?: invoice)? (INV-\d{1,10})$/i.exec(clean);
  if (handOver) return { job: 'HAND_OVER', about: handOver[1].toUpperCase() };
  const taxInvoice = /^(?:send|submit|register)(?: the)?(?: tax)?(?: invoice)? (INV-\d{1,10}) (?:to|with) (?:the )?(?:zra|digitax)$/i.exec(clean)
    ?? /^(?:send|submit|make|create|prepare)(?: a| the)? (?:tax|smart) invoice for(?: invoice)? (INV-\d{1,10})$/i.exec(clean);
  if (taxInvoice) return { job: 'TAX_INVOICE', about: taxInvoice[1].toUpperCase() };
  const sell = /^(?:prepare|make|create|write|draft|raise|start) (?:a|an)(?: new)? (quote|quotation|invoice)(?: for (.{2,80}))?$/i.exec(clean);
  return sell ? { job: sell[1].toLowerCase() === 'invoice' ? 'INVOICE' : 'QUOTE', about: (sell[2] ?? '').trim() } : null;
}

const say = (summary: string, rationale = '', evidenceUsed: string[] = []): EllieInference =>
  ({ summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, evidenceUsed, targetResourceIds: [] });
const only = (summary: string, rationale = ''): FormReply => ({ inference: say(summary, rationale), openTools: [] });
const area = (name: string) => '/workspace/capabilities/' + name;
const likely = (value: string) => value.replace(/[%_\\,()*"]/g, ' ').trim().split(/\s+/).filter(Boolean);

export async function formReply(db: SupabaseClient, tenant: Caller, request: FormRequest, now = new Date()): Promise<FormReply> {
  const may = (...needed: string[]) => needed.every(permission => tenant.permissions.includes(permission));
  const on = (key: string) => tenant.operatingContext.capabilities.includes(key);
  const denied = only('Your role can’t do that here.', 'Ask the business owner, or a colleague who does this work.');
  const off = (name: string) => only(name + ' is not turned on for this business.', 'The owner can turn it on in Settings.');
  try {
    if (request.job === 'ADD_CUSTOMER') {
      if (!may('customer.write')) return denied;
      if (!on('CUSTOMER_MANAGEMENT')) return off('Customers');
      const details = [request.name && 'name', request.phone && 'phone number'].filter(Boolean).join(' and ');
      return { inference: say('The new customer form is ready.', (details ? 'I’ve filled in the ' + details + '. ' : '') + 'Check it, then save.'),
        openTools: [{ label: 'Open the customer form', to: area('CUSTOMER_MANAGEMENT') + '?add=1' + (request.name ? '&name=' + encodeURIComponent(request.name) : '') + (request.phone ? '&phone=' + encodeURIComponent(request.phone) : '') }] };
    }
    if (request.job === 'QUOTE' || request.job === 'INVOICE') {
      const kind = request.job.toLowerCase();
      if (!may('sales.read', 'sales.write')) return denied;
      if (!on('SALES')) return off('Quotes and invoices');
      let customer = '';
      if (request.about) {
        const found = await customersLike(db, tenant, request.about);
        if (found.length > 1) return only('More than one customer matches “' + request.about + '”.', 'Give me the full name.');
        if (!found.length) return only('I didn’t find a customer called “' + request.about + '”.', 'Check the name, or register them first.');
        customer = '&customerId=' + found[0].id;
      }
      return { inference: say('A new ' + kind + ' is ready to fill in.', customer ? 'The customer is chosen. Add the items, check the prices, then save.' : 'Choose the customer, add the items, then save.'),
        openTools: [{ label: 'Open the ' + kind, to: area('SALES') + '?start=1&kind=' + kind + customer }] };
    }
    if (request.job === 'REMIND') {
      if (!may('payments.manage', 'customer.read', 'communication.send')) return denied;
      if (!on('COLLECTIONS')) return off('Payment follow-ups');
      const found = await customersLike(db, tenant, request.about);
      if (found.length > 1) return only('More than one customer matches “' + request.about + '”.', 'Give me the full name.');
      if (!found.length) return only('I didn’t find a customer called “' + request.about + '”.', 'Check the name in Customers.');
      const owed = await rows<{ id: string; due_at: string }>(db.from('collection_obligations').select('id,due_at').eq('organization_id', tenant.organizationId)
        .eq('customer_id', found[0].id).in('status', ['OPEN', 'PARTIALLY_PAID']).order('due_at').limit(1));
      if (!owed.length) return only(found[0].name + ' has nothing left to pay.');
      return { inference: say('The reminder for ' + found[0].name + ' is written.', 'Read it, choose how to send it, then press send. Nothing goes out until you do.', ['attention:LATE_PAYMENT:' + owed[0].id]),
        openTools: [{ label: 'Open the reminder', to: area('COLLECTIONS') + '?recordId=' + owed[0].id + '&remind=1' }] };
    }
    if (request.job === 'TAX_INVOICE') {
      if (!may('sales.read', 'sales.write')) return denied;
      if (!on('SALES')) return off('Quotes and invoices');
      const [invoice] = await rows<{ id: string }>(db.from('invoices').select('id').eq('organization_id', tenant.organizationId).eq('invoice_number', request.about).eq('status', 'ISSUED').limit(1));
      if (!invoice) return only('I didn’t find an open invoice ' + request.about + '.');
      const due = await taxInvoicesDue(db, tenant.organizationId, now);
      if (!due) return only('Tax invoices can’t be sent from here yet.', 'The owner can connect DigiTax in Settings.');
      const mine = due.find(row => row.id === invoice.id), open = [{ label: 'Open the tax invoice', to: area('SALES') + '?invoiceId=' + invoice.id + '&tax=1' }], used = ['attention:SALES_TAX:' + invoice.id];
      if (mine?.state === 'WAITING') return { inference: say(request.about + ' was already sent. ZRA has not confirmed it yet.', 'It updates by itself. There is no need to send it again.', used), openTools: open };
      if (!mine) return { inference: say('Open ' + request.about + ' to see where its tax invoice stands.', '', used), openTools: open };
      return { inference: say('The tax invoice for ' + request.about + ' is ready to check.', 'Look over the details, then press send. Nothing goes to ZRA until you do.', used), openTools: open };
    }
    if (request.job === 'HAND_OVER') {
      if (!may('sales.read', 'stock.write')) return denied;
      if (!on('SALES') || !on('STOCK')) return off('Stock');
      const [invoice] = await rows<{ id: string }>(db.from('invoices').select('id').eq('organization_id', tenant.organizationId).eq('invoice_number', request.about).eq('status', 'ISSUED').limit(1));
      if (!invoice) return only('I didn’t find an open invoice ' + request.about + '.');
      return { inference: say('The handover for ' + request.about + ' is ready.', 'Check what leaves the store, then press deliver.', ['attention:SALES_HANDOVER:' + invoice.id]),
        openTools: [{ label: 'Open the handover', to: area('SALES') + '?invoiceId=' + invoice.id + '&deliver=1' }] };
    }
    if (!on('STOCK')) return off('Stock');
    if (request.job === 'RECEIVE') {
      if (!may('stock.read', 'stock.write')) return denied;
      const [order] = await rows<{ id: string; status: string }>(db.from('purchase_orders').select('id,status').eq('organization_id', tenant.organizationId).eq('po_number', request.about).limit(1));
      if (!order) return only('I didn’t find purchase order ' + request.about + '.');
      if (!['ORDERED', 'PARTLY_RECEIVED'].includes(order.status)) return only(request.about + ' is not waiting for a delivery.');
      return { inference: say('The delivery form for ' + request.about + ' is ready.', 'Check the quantities against what arrived, then save.', ['attention:STOCK_ORDER:' + order.id]),
        openTools: [{ label: 'Open the delivery', to: area('STOCK') + '?purchaseOrderId=' + order.id }] };
    }
    if (!may('stock.read', 'purchasing.read', 'purchasing.write')) return denied;
    return await restock(db, tenant, request.about, now);
  } catch { return only('I couldn’t get that ready just now.', 'Ask me again in a moment.'); }
}

async function rows<T>(query: PromiseLike<unknown>): Promise<T[]> {
  const { data, error } = await query as { data: T[] | null; error: unknown };
  if (error) throw error;
  return data ?? [];
}
async function customersLike(db: SupabaseClient, tenant: Caller, about: string) {
  if (!tenant.permissions.includes('customer.read')) return [];
  let query = db.from('customers').select('id,name').eq('organization_id', tenant.organizationId);
  const words = likely(about);
  if (!words.length) return [];
  for (const word of words) query = query.ilike('name', '%' + word + '%');
  const found = await rows<{ id: string; name: string }>(query.order('name').limit(5));
  const exact = found.filter(row => row.name.trim().toLowerCase() === about.trim().toLowerCase());
  return exact.length === 1 ? exact : found;
}

/** The last supplier and price for this product, and enough to clear the reorder level. */
async function restock(db: SupabaseClient, tenant: Caller, about: string, _now: Date): Promise<FormReply> {
  const org = tenant.organizationId;
  let query = db.from('stock_products').select('id,name,reorder_level,unit_cost,currency').eq('organization_id', org).eq('status', 'ACTIVE');
  const words = likely(about).map(productStem);
  if (!words.length) return only('Which product should I order?');
  for (const word of words) query = query.ilike('name', '%' + word + '%');
  const found = await rows<{ id: string; name: string; reorder_level: number; unit_cost: number | null; currency: string }>(query.order('name').limit(5));
  if (!found.length) return only('I didn’t find “' + about + '” in stock.', 'Try the name it has in Stock.');
  const product = found.length === 1 ? found[0] : found.find(row => row.name.toLowerCase() === about.toLowerCase());
  if (!product) return only('More than one product matches “' + about + '”.', found.map((row, index) => (index + 1) + '. ' + row.name).join('\n'));
  const held = (await heldQuantities(db, org, [product.id])).get(product.id) ?? 0, owed = (await soldQuantities(db, tenant)).get(product.id) ?? 0;
  const bought = await rows<{ purchase_order_id: string; unit_cost: number; quantity_ordered: number; quantity_received: number }>(db.from('purchase_order_lines').select('purchase_order_id,unit_cost,quantity_ordered,quantity_received').eq('organization_id', org).eq('product_id', product.id).limit(200));
  const orders = bought.length ? await rows<{ id: string; po_number: string; status: string; supplier_party_id: string; currency: string }>(db.from('purchase_orders').select('id,po_number,status,supplier_party_id,currency')
    .eq('organization_id', org).in('id', bought.map(line => line.purchase_order_id).slice(0, 100)).order('created_at', { ascending: false }).limit(100)) : [];
  const open = orders.filter(order => ['DRAFT', 'ORDERED', 'PARTLY_RECEIVED'].includes(order.status)), coming = open[0];
  const incoming = bought.filter(line => open.some(order => order.id === line.purchase_order_id)).reduce((sum, line) => sum + Math.max(0, Number(line.quantity_ordered) - Number(line.quantity_received ?? 0)), 0);
  // An order already on its way is enough only when it also covers what is sold.
  const short = roundStock(owed - held - incoming), quantity = quantityToOrder(Number(product.reorder_level), held, owed, incoming);
  if (coming && short <= 0) return { inference: say(product.name + ' is already on ' + coming.po_number + '.', coming.status === 'DRAFT' ? 'It has not been sent yet.' : 'It is waiting to arrive.', ['attention:STOCK_ORDER:' + coming.id]),
    openTools: [{ label: 'Open the order', to: area('STOCK') + '?purchaseOrderId=' + coming.id }] };
  const last = orders.find(order => order.status !== 'CANCELLED');
  const [supplier] = last ? await rows<{ id: string; display_name: string }>(db.from('parties').select('id,display_name').eq('organization_id', org).eq('id', last.supplier_party_id).limit(1)) : [];
  const unitCost = Number(bought.find(line => line.purchase_order_id === last?.id)?.unit_cost ?? product.unit_cost ?? 0);
  return {
    inference: say('An order for ' + quantity + ' × ' + product.name + ' is ready to check.', (held === 0 ? 'None are left' : held + (held === 1 ? ' is' : ' are') + ' left') + (owed > 0 ? ', and ' + owed + (owed === 1 ? ' is' : ' are') + ' sold but not handed over' : '') + '. '
      + (supplier ? supplier.display_name + ' supplied it last time.' : 'Choose the supplier.') + ' Change anything you need, then save the draft.', ['attention:STOCK_PRODUCT:' + product.id]),
    openTools: [{ label: 'Open the order', to: area('STOCK') + '?orderProduct=' + product.id }],
    ...(supplier && last && unitCost > 0 ? { restock: { supplierId: supplier.id, supplierName: supplier.display_name, productId: product.id, productName: product.name, quantity, unitCost, currency: last.currency } } : {}),
  };
}
