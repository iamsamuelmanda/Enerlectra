import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { businessJourney } from './support/business-journey.mjs';
import { digitaxSandbox } from './support/digitax-sandbox.mjs';
import { createTaxInvoicesRouter } from '../server/src/routes/taxInvoices.ts';
import { digitax } from '../server/src/services/taxInvoices/digitax.ts';
import { runDueTaxWork } from '../server/src/services/taxInvoices/worker.ts';

// Invoice to ZRA receipt through the real routes, worker and database. The provider is an in-memory copy of DigiTax's
// test system, or DigiTax's test system itself with DIGITAX_REAL_SANDBOX=true and a test key.
const skip = process.env.REQUIRE_LIVE_INTEGRATION !== 'true', real = process.env.DIGITAX_REAL_SANDBOX === 'true';
const AREAS = ['CUSTOMER_MANAGEMENT', 'STOCK', 'SALES', 'COLLECTIONS'];

async function shop(name, box = digitaxSandbox()) {
  process.env.TAX_INVOICES_ENABLED = 'true'; process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY ||= randomBytes(32).toString('base64');
  const db = createClient(process.env.SUPABASE_TEST_URL, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  // The real test system, with replies lost on the way back or requests that never leave.
  const faults = [], wire = async (input, init = {}) => {
    const at = faults.findIndex(fault => fault.method === (init.method ?? 'GET') && new URL(input).pathname.endsWith(fault.path)), fault = at >= 0 ? faults.splice(at, 1)[0] : null;
    if (fault?.kind === 'UNREACHABLE') throw new TypeError('fetch failed');
    const reply = await fetch(input, init); if (fault) { await reply.arrayBuffer(); throw new TypeError('terminated'); } return reply;
  };
  const provider = real ? key => digitax(key, { fetcher: wire }) : key => digitax(key, { fetcher: box.fetcher, wait: async () => undefined });
  let ahead = 0; const now = () => new Date(Date.now() + ahead);
  const app = express(); app.use(express.json()); app.use('/api/tax-invoices', createTaxInvoicesRouter(db, db, { provider }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const j = await businessJourney(name, AREAS, process.env.TAX_TEST_API_URL ?? process.env.ONBOARDING_TEST_API_URL), { call, owner, id, ok, admin, org } = j;
  const tax = async (path, method = 'GET', body, expected, who = owner) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/tax-invoices' + path, { method, headers: { Authorization: 'Bearer ' + who.token, 'X-Organization-ID': org, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    assert.equal(response.status, expected ?? (response.ok ? response.status : 200), method + ' ' + path + ' ' + JSON.stringify(data).slice(0, 300));
    return data;
  };
  const errors = [];
  /** One turn of the worker, as if its next look were due now. */
  const turn = async () => {
    await ok(admin.from('tax_connection_runs').update({ next_run_at: new Date(0).toISOString() }).eq('organization_id', org));
    await ok(admin.from('tax_invoices').update({ next_check_at: new Date(0).toISOString() }).eq('organization_id', org).in('status', ['WAITING', 'SENDING']));
    await runDueTaxWork(db, { provider, onError: error => errors.push(error) });
    if (real) await new Promise(resolve => setTimeout(resolve, 2500));
  };
  const status = async invoiceId => (await tax('/invoices/' + invoiceId)).status;
  const until = async (invoiceId, wanted, turns = real ? 14 : 8) => { for (let n = 0; n < turns; n++) { if (await status(invoiceId) === wanted) break; await turn(); } const view = await tax('/invoices/' + invoiceId); assert.equal(view.status, wanted, JSON.stringify({ view, errors: errors.map(String) }).slice(0, 900)); return view; };
  const store = (await call(owner, '/stock/locations', 'POST', { name: 'Store' })).location;
  const product = async (sku, quantity, unit = 'each') => {
    const made = (await call(owner, '/stock/products', 'POST', { sku, name: 'Enerlectra test ' + sku, unit, salePrice: 100 })).product;
    if (quantity) await call(owner, '/stock/movements', 'POST', { id: id(), productId: made.id, movementType: 'RECEIVE', quantity, toLocationId: store.id });
    return made;
  };
  const receive = (made, quantity) => call(owner, '/stock/movements', 'POST', { id: id(), productId: made.id, movementType: 'RECEIVE', quantity, toLocationId: store.id });
  const customer = (await call(owner, '/resources/customers', 'POST', { name: 'Chisomo Farms Ltd' })).customer;
  const invoice = async lines => (await call(owner, '/sales/invoices', 'POST', { id: id(), customerId: customer.id, lines })).invoice;
  const goods = (invoiceId, lineNumber, extra = {}) => tax('/invoices/' + invoiceId + '/lines/' + lineNumber, 'PUT', { classCode: '32111701', vat: 'A', unit: 'U', origin: 'CN', ...extra });
  const work = (invoiceId, lineNumber, extra = {}) => tax('/invoices/' + invoiceId + '/lines/' + lineNumber, 'PUT', { classCode: '72151502', vat: 'A', ...extra });
  const send = (invoiceId, body = {}, expected = 202) => tax('/invoices/' + invoiceId + '/send', 'POST', body, expected);
  const key = real ? process.env.DIGITAX_TEST_KEY ?? 'set-by-the-network' : box.key;
  let connected = ''; const number = made => made.invoice_number + '-' + connected.slice(0, 4).toUpperCase();
  const row = invoiceId => ok(admin.from('tax_invoices').select('*').eq('organization_id', org).eq('invoice_id', invoiceId).single());
  /** The provider's own count for a product. */
  const theirCount = async made => {
    const details = await ok(admin.from('tax_item_details').select('id').eq('organization_id', org).eq('product_id', made.id).single());
    const item = await ok(admin.from('tax_provider_items').select('provider_item_id').eq('details_id', details.id).is('retired_at', null).single());
    return (await provider(key).item(item.provider_item_id)).stock;
  };
  const deliver = (invoiceId, lineNumber, quantity) => call(owner, '/sales/invoices/' + invoiceId + '/deliveries', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber, quantity }] });
  // Bills are read once an hour. This asks for them now.
  const look = async (turns = 1) => { for (let n = 0; n < turns; n++) { await ok(admin.from('tax_connection_runs').update({ bills_checked_at: null }).eq('organization_id', org)); await ok(admin.from('tax_supplier_bills').update({ next_check_at: new Date(0).toISOString() }).eq('organization_id', org)); await turn(); } };
  const bills = async who => (await tax('/bills', 'GET', undefined, 200, who)).bills, billOf = async theirs => (await bills()).find(bill => bill.number === String(theirs.supplier_invoice_number ?? theirs.declaration_number + ' / 1'));
  const productDetails = (made, extra = {}) => tax('/products/' + made.id, 'PUT', { classCode: '32111701', vat: 'A', unit: 'U', origin: 'CN', ...extra });
  const order = async (lines, received = lines.map(line => line[1])) => {
    const supplier = (await call(owner, '/resources/parties', 'POST', { partyKind: 'ORGANIZATION', displayName: 'Sun Traders Ltd' })).party;
    const po = id(); await call(owner, '/stock/purchase-orders', 'POST', { id: po, supplierId: supplier.id, currency: 'ZMW', lines: lines.map(([made, quantity]) => ({ productId: made.id, quantity, unitCost: 100 })) }); await call(owner, '/stock/purchase-orders/' + po + '/status', 'POST', { status: 'ORDERED' });
    const take = async quantities => call(owner, '/stock/purchase-orders/' + po + '/receipts', 'POST', { id: id(), locationId: store.id, lines: quantities.map((quantity, at) => ({ lineNumber: at + 1, quantity })).filter(line => line.quantity) });
    if (received.some(Boolean)) await take(received); return { id: po, receive: take };
  };
  const answer = (bill, matches, orderId, expected = 202, who) => tax('/bills/' + bill.id + '/accept', 'POST', { ...(orderId ? { orderId } : {}), matches: matches.map(([line, made, quantity]) => ({ lineId: bill.lines[line].id, productId: made.id, quantity })) }, expected, who);
  return { ...j, look, bills, billOf, productDetails, order, answer, db, box, faults, tax, turn, until, status, product, receive, customer, invoice, goods, work, send, row, theirCount, deliver, key, errors, provider, store,
    number, connect: async (body = { apiKey: key }, expected = 200) => { const done = await tax('/connection', 'POST', body, expected); connected = done.connectionId ?? connected; return done; },
    async finish() { await new Promise(resolve => server.close(resolve)); await ok(admin.from('integration_connections').update({ status: 'REVOKED' }).eq('organization_id', org)); await j.finish(); } };
}

test('a sale becomes a tax invoice with ZRA’s own receipt, once, and stock stays right', { skip }, async () => {
  const s = await shop('Tax journey'), { call, owner } = s;
  try {
    const run = Date.now().toString(36).toUpperCase();
    const panel = await s.product('PANEL-' + run, 10), lines = [{ productId: panel.id, description: '550 W panel', quantity: 3, unitPrice: 28.74, taxRate: 16 }, { description: 'Installation labour', quantity: 1, unitPrice: 250.5, taxRate: 16 }], early = await s.invoice(lines);
    let view = await s.tax('/invoices/' + early.id);
    assert.equal(view.connection, null); assert.equal(view.canConnect, true); await s.send(early.id, {}, 409);

    await s.connect({ apiKey: 'short' }, 400);
    if (!real) await s.connect({ apiKey: 'not-the-right-key' }, 400);
    assert.equal((await s.connect()).test, true);
    const saved = await s.ok(s.admin.from('integration_connections').select('credential_ciphertext,configuration').eq('organization_id', s.org).single());
    assert.ok(!JSON.stringify(saved).includes(s.key), 'the key is never stored in the open');

    // Home and Ellie notice a sale made since. The earlier one may have been filed another way, so nobody is nagged about it. They open the same section of the same invoice.
    const first = await s.invoice(lines);
    const noticed = 'Invoice ' + first.invoice_number + ' has not been sent to ZRA';
    if (!real) { const item = await s.sees(noticed); await s.silent('Invoice ' + early.invoice_number + ' has not been sent'); assert.equal(item.href, '/workspace/capabilities/SALES?invoiceId=' + first.id + '&tax=1');
      assert.match(JSON.stringify(await s.ask('Which invoices have not been sent to ZRA?')), /1 invoice is not registered with ZRA yet/); assert.ok(JSON.stringify(await s.ask('Send ' + first.invoice_number + ' to ZRA')).includes(item.href)); }

    // Nothing leaves until every line is classed.
    await s.send(first.id, {}, 422); assert.deepEqual((await s.tax('/invoices/' + first.id)).lines.map(line => line.ready), [false, false]);
    await s.goods(first.id, 1); view = await s.work(first.id, 2); assert.deepEqual(view.lines.map(line => line.ready), [true, true]);
    await s.send(first.id, { tpin: '123' }, 422);
    await Promise.all([s.send(first.id, { tpin: '1000000001' }), s.send(first.id, { tpin: '1000000001' }), s.send(first.id)]);
    view = await s.until(first.id, 'REGISTERED');
    assert.match(String(view.registered.receiptNumber), /^\d+$/); assert.match(view.registered.receiptUrl, /^https:\/\/[a-z.]*zra\.org\.zm\//); assert.equal(view.registered.test, true); assert.equal(view.registered.taxDiffers, false);
    const total = Number(first.total); assert.ok(Math.abs(view.registered.taxable + view.registered.tax - total) < 0.001, 'ZRA has the exact invoice total');
    const row = await s.row(first.id); assert.equal(row.sent_payload.customer_tpin, '1000000001'); assert.equal(row.sent_payload.payment_type_code, '02');
    assert.equal(await s.theirCount(panel), 7, 'three sold: ten on our shelf until they are handed over, seven at ZRA');

    if (!real) { await s.silent(noticed); assert.match(JSON.stringify(await s.ask('Which invoices have not been sent to ZRA?')), /ZRA has registered every invoice/); }

    // Sending again changes nothing, and what ZRA registered cannot be rewritten.
    await s.send(first.id); await s.turn(); assert.equal((await s.row(first.id)).receipt_number, row.receipt_number);
    assert.match(String((await s.admin.from('tax_invoices').update({ receipt_number: '1' }).eq('id', row.id)).error?.message), /TAX_INVOICE_REGISTERED/);

    // Handing the goods over is not a second sale. New goods and losses do reach the count.
    await s.deliver(first.id, 1, 3); const due = () => s.ok(s.admin.from('tax_connection_runs').update({ stock_checked_at: null }).eq('organization_id', s.org));
    await due(); await s.turn(); assert.equal(await s.theirCount(panel), 7);
    await s.receive(panel, 5); await due(); await s.turn(); assert.equal(await s.theirCount(panel), 12);

    // Handed over before the tax invoice, and the same work written differently: nothing is asked again.
    const second = await s.invoice([{ productId: panel.id, description: 'Panel', quantity: 2, unitPrice: 99.99, taxRate: 16 }, { description: 'installation  LABOUR', quantity: 1.5, unitPrice: 33.33, taxRate: 16 }, { productId: panel.id, description: 'Spare panel', quantity: 1, unitPrice: 90, taxRate: 16 }]);
    await s.deliver(second.id, 1, 2);
    assert.deepEqual((await s.tax('/invoices/' + second.id)).lines.map(line => line.ready), [true, true, true]);
    await s.send(second.id); view = await s.until(second.id, 'REGISTERED');
    assert.ok(Math.abs(view.registered.taxable + view.registered.tax - Number(second.total)) < 0.001); assert.equal(await s.theirCount(panel), 9);

    // More than we have is never sent, says so plainly, and goes through once the goods arrive.
    const third = await s.invoice([{ productId: panel.id, description: '550 W panel', quantity: 15, unitPrice: 100, taxRate: 16 }]);
    await s.send(third.id); view = await s.until(third.id, 'NEEDS_ATTENTION'); assert.match(view.problem, /9 in stock, 15 on this invoice/); if (!real) await s.sees('The tax invoice for ' + third.invoice_number + ' did not go through');
    await s.receive(panel, 6); await s.send(third.id); await s.until(third.id, 'REGISTERED'); assert.equal((await s.row(third.id)).reference, s.number(third), 'a number that never left us is still ours'); assert.equal(await s.theirCount(panel), 0);
    if (real) console.log('REAL SANDBOX', JSON.stringify((await s.ok(s.admin.from('tax_invoices').select('reference,receipt_number,taxable_amount,tax_amount,receipt_url').eq('organization_id', s.org).order('created_at')))));
    assert.deepEqual(s.errors, []);
  } finally { await s.finish(); }
});

if (!real) test('lost replies, outages, refusals and other people’s numbers never make a second tax invoice', { skip }, async () => {
  const s = await shop('Tax failures'), { box } = s;
  try {
    await s.connect();
    const cable = await s.product('CABLE', 100, 'metre'), make = (quantity = 1) => s.invoice([{ productId: cable.id, description: 'Cable', quantity, unitPrice: 10, taxRate: 16 }]);
    const ours = invoice => box.sales.filter(sale => sale.trader_invoice_number.startsWith(invoice.invoice_number)).length;
    const first = await make(); await s.goods(first.id, 1, { unit: 'MTR' });

    // The item was made but we never heard; then the sale was accepted but we never heard.
    box.faults.push({ method: 'POST', path: '/items', kind: 'REPLY_LOST' }); await s.send(first.id); await s.turn(); assert.equal(box.items.size, 1);
    box.faults.push({ method: 'POST', path: '/sales', kind: 'REPLY_LOST' });
    await s.until(first.id, 'REGISTERED'); assert.equal(box.items.size, 1, 'one item'); assert.equal(ours(first), 1, 'one tax invoice'); assert.equal(await s.theirCount(cable), 99);

    // The reply is lost and the provider then disappears for a day. Our own invoice must not look like a stranger's.
    const second = await make(2); await s.send(second.id); box.faults.push({ method: 'POST', path: '/sales', kind: 'REPLY_LOST' }, { method: 'GET', path: '/sales', kind: 'UNREACHABLE' });
    await s.turn(); await s.turn(); assert.equal(await s.status(second.id), 'SENDING');
    await s.ok(s.admin.from('tax_invoices').update({ sent_at: new Date(Date.now() + 864e5).toISOString() }).eq('invoice_id', second.id));
    await s.until(second.id, 'REGISTERED'); assert.equal(ours(second), 1);

    // It never arrived at all: sent again under the same number.
    const third = await make(); box.faults.push({ method: 'POST', path: '/sales', kind: 'UNREACHABLE' }); await s.send(third.id); await s.until(third.id, 'REGISTERED'); assert.equal(ours(third), 1); assert.equal((await s.row(third.id)).reference, s.number(third));
    // Lost stock reply: the count is read again, never added twice.
    await s.receive(cable, 10); const fourth = await make(); box.faults.push({ method: 'PUT', path: '/stock/adjust', kind: 'REPLY_LOST' }); await s.send(fourth.id); await s.until(fourth.id, 'REGISTERED'); assert.equal(await s.theirCount(cable), 105);

    // Someone already used our next number on DigiTax's own site. Ours takes another; theirs is never claimed.
    const fifth = await make(3); await s.turn(); const spare = box.items.values().next().value;
    box.sales.push({ id: 'sale_elsewhere', trader_invoice_number: s.number(fifth), status: 'COMPLETED', receipt_number: 1, created_at: new Date().toISOString(), items: [], item_list: [{ item_id: spare.id, quantity: 1, total_amount: 5 }] });
    await s.send(fifth.id); await s.until(fifth.id, 'REGISTERED'); assert.equal((await s.row(fifth.id)).reference, s.number(fifth) + '-2');

    // ZRA says no: a person decides, and the used number is not reused.
    box.zra = 'FAILED'; const sixth = await make(); await s.send(sixth.id); let view = await s.until(sixth.id, 'NEEDS_ATTENTION'); assert.match(view.problem, /did not accept/); assert.equal(view.registered, null);
    await s.turn(); await s.turn(); assert.equal(ours(sixth), 1, 'nothing is sent again by itself after a refusal');
    box.zra = 'COMPLETED'; await s.send(sixth.id); await s.until(sixth.id, 'REGISTERED'); assert.equal((await s.row(sixth.id)).reference, s.number(sixth) + '-2');
    // Asked to slow down: it waits and carries on, still once.
    const busy = await make(); box.faults.push({ method: 'POST', path: '/sales', kind: 'STATUS', status: 429 }); await s.send(busy.id); await s.until(busy.id, 'REGISTERED'); assert.equal(ours(busy), 1); assert.equal((await s.row(busy.id)).attempt, 1);

    // ZRA is slow: waiting is never shown as done.
    box.zra = 'PENDING'; const slow = await make(); await s.send(slow.id); for (let n = 0; n < 4; n++) await s.turn(); view = await s.tax('/invoices/' + slow.id); assert.equal(view.status, 'SENDING'); assert.equal(view.registered, null); assert.equal(ours(slow), 1);
    box.zra = 'COMPLETED'; await s.until(slow.id, 'REGISTERED');

    // The key stops working: nothing is lost, Settings says so, and a new key carries on.
    const seventh = await make(), old = box.key; await s.send(seventh.id); box.key = 'ci-digitax-new-key'; await s.turn();
    assert.equal((await s.tax('/connection')).connection.needsKey, true); assert.equal(await s.status(seventh.id), 'WAITING'); await s.connect({ apiKey: old }, 400); await s.connect({ apiKey: box.key }); await s.until(seventh.id, 'REGISTERED');

    // A key for a real business is refused, and one that turns real later sends nothing.
    box.test = false; box.account = 'real'; await s.connect({ apiKey: box.key }, 409); const eighth = await make(); await s.send(eighth.id); const before = box.sales.length; await s.turn();
    assert.equal(box.sales.length, before); assert.equal((await s.tax('/connection')).connection.needsKey, true);
    assert.deepEqual(s.errors, []);
  } finally { await s.finish(); }
});

if (real) test('the real test system: lost replies, a clashing number, two servers and a refusal still end in one receipt each', { skip }, async () => {
  const s = await shop('Tax real failures'), run = Date.now().toString(36).toUpperCase();
  try {
    await s.connect(); const cable = await s.product('CABLE-' + run, 50, 'metre'), make = () => s.invoice([{ productId: cable.id, description: 'Cable', quantity: 1, unitPrice: 10, taxRate: 16 }]);
    const theirs = async number => { let after, found = 0; for (let page = 0; page < 3; page++) { const list = await (await fetch('https://api.digitax.tech/zm/v1/sales?page_size=20' + (after ? '&after=' + after : ''), { headers: { 'x-api-key': s.key } })).json(); found += list.data.filter(sale => sale.trader_invoice_number.startsWith(number)).length; after = list.pagination?.next; if (!after) break; } return found; };
    const [lost, down, clash, both, refused] = [await make(), await make(), await make(), await make(), await make()]; await s.goods(lost.id, 1, { unit: 'MTR' });
    // The item, the stock and the sale each arrive, and each reply is lost.
    s.faults.push({ method: 'POST', path: '/items', kind: 'REPLY_LOST' }, { method: 'PUT', path: '/stock/adjust', kind: 'REPLY_LOST' }, { method: 'POST', path: '/sales', kind: 'REPLY_LOST' });
    await s.send(lost.id); await s.until(lost.id, 'REGISTERED'); assert.equal(s.faults.length, 0); assert.equal(await theirs(s.number(lost)), 1); assert.equal(await s.theirCount(cable), 49);
    // The next one never left.
    s.faults.push({ method: 'POST', path: '/sales', kind: 'UNREACHABLE' }); await s.send(down.id); await s.until(down.id, 'REGISTERED'); assert.equal(await theirs(s.number(down)), 1);
    // Someone used our number on DigiTax's own site. (Made through its API here.)
    const details = await s.ok(s.admin.from('tax_item_details').select('id').eq('organization_id', s.org).single()), item = await s.ok(s.admin.from('tax_provider_items').select('provider_item_id').eq('details_id', details.id).single());
    await s.provider(s.key).sell({ kind: 'NORMAL', sale_date: new Date().toISOString().slice(0, 10), currency_code: 'ZMW', payment_type_code: '02', trader_invoice_number: s.number(clash), items: [{ item_id: item.provider_item_id, quantity: 2, unit_price: 5, total_amount: 10, package_unit_quantity: 2, discount_rate: 0, discount_amount: 0 }] });
    await s.send(clash.id); await s.until(clash.id, 'REGISTERED'); assert.equal((await s.row(clash.id)).reference, s.number(clash) + '-2');
    // Two servers reach for the same work at the same moment.
    await s.send(both.id); await Promise.all([s.turn(), s.turn(), s.turn()]); await s.until(both.id, 'REGISTERED'); assert.equal(await theirs(s.number(both)), 1);
    // ZRA turns down a number the shared test taxpayer has had before. It is shown as refused, and a person sends it again.
    const taken = process.env.DIGITAX_USED_NUMBER ?? 'INV-0005'; await s.send(refused.id); await s.ok(s.admin.from('tax_invoices').update({ reference: taken }).eq('organization_id', s.org).eq('invoice_id', refused.id));
    for (let n = 0; n < 14 && ['WAITING', 'SENDING'].includes(await s.status(refused.id)); n++) await s.turn();
    const first = await s.status(refused.id), reason = (await s.row(refused.id)).problem_code;
    if (first === 'NEEDS_ATTENTION' && reason === 'TAX_REFUSED_BY_ZRA') { await s.send(refused.id); await s.until(refused.id, 'REGISTERED'); }
    console.log('REAL SANDBOX', JSON.stringify({ taken, first, reason, rows: await s.ok(s.admin.from('tax_invoices').select('reference,attempt,status,receipt_number').eq('organization_id', s.org).order('created_at')) })); assert.deepEqual(s.errors, []);
  } finally { await s.finish(); }
});

if (!real) test('changed details, VAT types, permissions and other businesses', { skip }, async () => {
  const s = await shop('Tax details'), other = await shop('Tax neighbour');
  try {
    await s.connect(); const lamp = await s.product('LAMP', 5);
    const exempt = await s.invoice([{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 50, taxRate: 0 }]);
    assert.equal((await s.tax('/invoices/' + exempt.id)).lines[0].vat, null, '0% is asked about, never guessed');
    await s.tax('/invoices/' + exempt.id + '/lines/1', 'PUT', { classCode: '39111617', vat: 'A', unit: 'U', origin: 'CN' }, 422);
    await s.tax('/invoices/' + exempt.id + '/lines/1', 'PUT', { classCode: '99999999', vat: 'D', unit: 'U', origin: 'CN' }, 422);
    await s.goods(exempt.id, 1, { classCode: '39111617', vat: 'D' }); await s.send(exempt.id); const view = await s.until(exempt.id, 'REGISTERED'); assert.equal(view.registered.tax, 0);

    // Classed wrongly: DigiTax cannot change an item, so a new one takes over and the old one keeps no stock.
    const again = await s.invoice([{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 50, taxRate: 16 }]); await s.goods(again.id, 1, { classCode: '39111608' }); await s.send(again.id); await s.until(again.id, 'REGISTERED');
    assert.deepEqual([...s.box.items.values()].map(item => [item.item_class_code, item.stock_quantity, item.vat_category_code]), [['39111617', 0, 'D'], ['39111608', 3, 'A']]);

    // Foreign money needs a rate. A free line is explained, not sent.
    const quote = s.id(), usd = s.id();
    await s.ok(s.admin.rpc('save_quote', { p_organization_id: s.org, p_actor_id: s.ownerActor, p_quote_id: quote, p_payload: { customerId: s.customer.id, currency: 'USD', lines: [{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 5, taxRate: 16 }] } }));
    await s.call(s.owner, '/sales/quotes/' + quote + '/status', 'POST', { status: 'SENT' }); await s.call(s.owner, '/sales/quotes/' + quote + '/accept', 'POST', { invoiceId: usd, acceptedByName: 'Chisomo' });
    await s.send(usd, {}, 422); await s.send(usd, { exchangeRate: 25.5 }); await s.until(usd, 'REGISTERED'); assert.equal((await s.row(usd)).sent_payload.exchange_rate, 25.5);
    const free = await s.invoice([{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 50, taxRate: 16 }, { description: 'Free gift', quantity: 1, unitPrice: 0, taxRate: 0 }]);
    assert.match((await s.tax('/invoices/' + free.id)).lines[1].problem, /no price/); await s.send(free.id, {}, 422);

    // Someone who may not sell cannot send or see. Another business sees nothing and its key is its own.
    const stranger = other.owner; await s.tax('/invoices/' + again.id, 'GET', undefined, 403, stranger);
    assert.equal((await other.tax('/connection')).connection, null); await other.tax('/invoices/' + again.id, 'GET', undefined, 404); await other.send(again.id, {}, 409); await other.connect(); await other.send(again.id, {}, 404);
    const rows = await other.ok(other.admin.from('tax_invoices').select('id').eq('organization_id', other.org)); assert.equal(rows.length, 0);
    const wrong = await s.admin.rpc('request_tax_invoice', { p_organization_id: s.org, p_actor_id: other.ownerActor, p_invoice_id: again.id, p_connection_id: (await s.tax('/connection')).connection.id }); assert.match(wrong.error.message, /SALES_AUTHORITY_REQUIRED/);

    // A test registration never locks real records. A real one does, both ways, until ZRA credit notes exist here.
    await s.call(s.owner, '/sales/invoices/' + again.id + '/void', 'POST', { reason: 'Test void' });
    const held = await s.invoice([{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 50, taxRate: 16 }]), connection = (await s.tax('/connection')).connection.id;
    await s.send(held.id); await s.ok(s.admin.from('tax_invoices').update({ mode: 'LIVE', status: 'SENDING', sent_at: new Date().toISOString() }).eq('invoice_id', held.id));
    assert.equal((await s.call(s.owner, '/sales/invoices/' + held.id + '/void', 'POST', { reason: 'Mistake' }, 409)).code, 'SALES_TAX_REGISTERED');
    assert.equal((await s.call(s.owner, '/sales/invoices/' + held.id + '/credit-notes', 'POST', { id: s.id(), reason: 'Returned', lines: [{ lineNumber: 1, quantity: 1 }] }, 409)).code, 'SALES_TAX_CREDIT_UNAVAILABLE');
    assert.equal((await s.ok(s.admin.from('invoices').select('status').eq('id', held.id).single())).status, 'ISSUED');
    // Voided before it left: it never leaves.
    const stopped = await s.invoice([{ productId: lamp.id, description: 'Lamp', quantity: 1, unitPrice: 50, taxRate: 16 }]); await s.ok(s.admin.from('tax_invoices').update({ status: 'STOPPED' }).eq('invoice_id', held.id));
    await s.send(stopped.id); await s.call(s.owner, '/sales/invoices/' + stopped.id + '/void', 'POST', { reason: 'Changed their mind' }); const count = s.box.sales.length; await s.turn(); await s.turn(); assert.equal(s.box.sales.length, count);
    assert.equal((await s.row(stopped.id)).connection_id, connection);
    assert.deepEqual([...s.errors, ...other.errors], []);
  } finally { await Promise.all([s.finish(), other.finish()]); }
});

if (!real) test('supplier bills and imports are checked against what arrived, answered once, and stock stays right', { skip }, async () => {
  const s = await shop('Supplier bills'), other = await shop('Bills neighbour'), { box } = s;
  try {
    const old = box.bill([['Panel', 1, 116]], { purchase_date: '20200101' }); box.bill([['Panel', 1, 116]], { purchase_status_code: '02' });
    await s.connect(); await other.connect(); const panel = await s.product('PANEL', 0), lamp = await s.product('LAMP', 0);
    await s.look(); assert.deepEqual(await s.bills(), [], 'old bills and ones already answered are left alone'); assert.equal(old.purchase_status_code, '01');

    // Ordered ten, eight came, billed for ten plus delivery.
    const order = await s.order([[panel, 10]], [8]), first = box.bill([['Solar panel 550W', 10, 1160], ['Delivery', 1, 50, 0]]);
    await s.look(); let bill = await s.billOf(first); assert.equal(bill.status, 'NEW'); assert.equal(bill.supplier, 'Sun Traders Limited'); assert.equal(bill.total, 1210); assert.deepEqual(bill.likelyOrders, [order.id], 'Ltd and Limited are the same supplier');
    await s.sees('Supplier bill ' + bill.number + ' is waiting for your answer'); assert.equal(first.purchase_status_code, '01', 'nothing is answered by itself');
    assert.match(JSON.stringify(await s.ask('Which supplier bills are waiting?')), new RegExp('1 supplier bill needs an answer for ZRA.*' + bill.number + ', Sun Traders Limited: check it against what arrived'));
    assert.equal((await s.answer(bill, [[0, panel, 8]], order.id, 422)).code, 'SUPPLIER_BILL_DETAILS_NEEDED'); await s.productDetails(panel);
    assert.equal((await s.answer(bill, [[0, panel, 10]], order.id, 409)).code, 'SUPPLIER_BILL_NOT_RECEIVED');
    await Promise.all([s.answer(bill, [[0, panel, 8]], order.id), s.answer(bill, [[0, panel, 8]], order.id)]);
    assert.equal((await s.billOf(first)).status, 'ACCEPTING', 'not done until it is read back'); await s.look(3);
    bill = await s.billOf(first); assert.equal(bill.status, 'ACCEPTED'); assert.equal(first.purchase_status_code, '02'); assert.equal(first.item_list[0].approved_quantity, 8); assert.equal(first.item_list[1].item_id, ''); assert.equal(await s.theirCount(panel), 8);
    await s.silent('Supplier bill ' + bill.number); assert.match(JSON.stringify(await s.ask('Which supplier bills are waiting?')), /No supplier bills are waiting for an answer/);

    // The rest arrives and the hourly count sees it first. Its own bill must not add it again.
    await order.receive([2]); await s.ok(s.admin.from('tax_connection_runs').update({ stock_checked_at: null }).eq('organization_id', s.org)); const second = box.bill([['Solar panel 550W', 2, 232]]); await s.look(); assert.equal(await s.theirCount(panel), 10);
    bill = await s.billOf(second); assert.equal(bill.lines[0].before, panel.id, 'the same supplier and wording is remembered');
    assert.equal((await s.answer(bill, [[0, panel, 3]], order.id, 409)).code, 'SUPPLIER_BILL_NOT_RECEIVED', 'goods on another bill are not counted again'); await s.answer(bill, [[0, panel, 2]], order.id); await s.look(2);
    assert.equal((await s.billOf(second)).status, 'ACCEPTED'); assert.equal(await s.theirCount(panel), 10);
    const sale = await s.invoice([{ productId: panel.id, description: 'Panel', quantity: 10, unitPrice: 150, taxRate: 16 }]); await s.send(sale.id); await s.until(sale.id, 'REGISTERED'); assert.equal(await s.theirCount(panel), 0);

    // Replies lost at both steps: answered once, counted once.
    await s.productDetails(lamp); const lamps = await s.order([[lamp, 5]]), third = box.bill([['Lamp', 5, 580]]); await s.look(); bill = await s.billOf(third); await s.answer(bill, [[0, lamp, 5]], lamps.id);
    box.faults.push({ method: 'PUT', path: '/purchases/' + third.id + '/review', kind: 'REPLY_LOST' }, { method: 'PUT', path: '/purchases/' + third.id + '/link-items', kind: 'REPLY_LOST' });
    await s.look(5); assert.equal((await s.billOf(third)).status, 'ACCEPTED'); assert.equal(await s.theirCount(lamp), 5);
    assert.equal(box.calls.filter(call => call.path === '/purchases/' + third.id + '/link-items').length, 1);

    // Not ours. A reason is needed, and it cannot be turned round afterwards.
    const wrong = box.bill([['Generator', 1, 9000]], { supplier: 'Nobody We Know' }); await s.look(); bill = await s.billOf(wrong);
    await s.tax('/bills/' + bill.id + '/refuse', 'POST', { reason: ' ' }, 422); await s.tax('/bills/' + bill.id + '/refuse', 'POST', { reason: 'We never ordered this' }, 202); await s.look(2);
    assert.equal((await s.billOf(wrong)).status, 'REJECTED'); assert.equal(wrong.purchase_status_code, '04'); assert.equal(wrong.said, 'We never ordered this'); assert.equal((await s.answer(bill, [], undefined, 409)).code, 'SUPPLIER_BILL_DECIDED');

    // Cancelled by the supplier before our answer got there; answered on DigiTax's own site; a credit note that moves no stock.
    const gone = box.bill([['Lamp', 1, 116]]), there = box.bill([['Lamp', 1, 116]]), credit = box.bill([['Lamp', 1, 116]], { receipt_type_code: 'R' }); await s.look();
    await s.answer(await s.billOf(gone), [[0, lamp, 1]]); gone.purchase_status_code = '04'; there.purchase_status_code = '02'; bill = await s.billOf(credit); assert.equal(bill.note, 'CREDIT'); await s.answer(bill, [[0, lamp, 1]], undefined, 422); await s.answer(bill, []); await s.look(2);
    bill = await s.billOf(gone); assert.equal(bill.status, 'NEEDS_ATTENTION'); assert.match(bill.problem, /cancelled this bill/); await s.sees('needs another look'); assert.equal(await s.billOf(there), undefined); assert.equal((await s.billOf(credit)).status, 'ACCEPTED'); assert.equal(await s.theirCount(lamp), 5);

    // One bill the provider keeps failing on never holds up the next one or a tax invoice.
    const stuck = box.bill([['Lamp', 1, 116]]), fine = box.bill([['Lamp', 1, 116]]); await s.look(); await s.answer(await s.billOf(stuck), [[0, lamp, 1]]); await s.answer(await s.billOf(fine), [[0, lamp, 1]]);
    box.faults.push({ method: 'GET', path: '/purchases/' + stuck.id, kind: 'STATUS', status: 500 }); await s.look(); assert.equal((await s.billOf(stuck)).status, 'ACCEPTING'); assert.equal((await s.billOf(fine)).status, 'ACCEPTED'); await s.look(); assert.equal((await s.billOf(stuck)).status, 'ACCEPTED'); assert.equal(await s.theirCount(lamp), 5, 'whatever a bill says, the count is the shelf');

    // Goods we brought in ourselves.
    const entry = box.entry('LED LAMP 10W', 20); await s.receive(lamp, 20); await s.look(); bill = await s.billOf(entry); assert.equal(bill.kind, 'IMPORT'); assert.equal(bill.currency, 'USD'); assert.equal(bill.lines[0].origin, 'CN'); await s.answer(bill, [[0, lamp, 20]]); await s.look(2);
    assert.equal((await s.billOf(entry)).status, 'ACCEPTED'); assert.equal(entry.import_item_status_code, '3'); assert.equal(entry.approved_quantity, 20); assert.equal(await s.theirCount(lamp), 25);

    // Another business sees none of it and can answer none of it, and neither can someone who may not buy.
    const last = box.bill([['Lamp', 1, 116]]); await s.look(); bill = await s.billOf(last); assert.equal((await other.bills()).length, 0); await other.tax('/bills/' + bill.id + '/accept', 'POST', { matches: [] }, 404); await other.tax('/products/' + lamp.id, 'PUT', { classCode: '32111701', vat: 'A', unit: 'U', origin: 'CN' }, 404);
    await s.tax('/bills', 'GET', undefined, 403, other.owner); const denied = await s.admin.rpc('decide_supplier_bill', { p_organization_id: s.org, p_actor_id: other.ownerActor, p_bill_id: bill.id, p_accept: true }); assert.match(denied.error.message, /PURCHASING_AUTHORITY_REQUIRED/);
    // The key turns into a real one: nothing is answered.
    await s.answer(bill, [[0, lamp, 1]]); box.test = false; await s.look(2); assert.equal(last.purchase_status_code, '01'); assert.equal((await s.billOf(last)).status, 'ACCEPTING');
    assert.deepEqual(s.errors, []);
  } finally { await s.finish(); await other.finish(); }
});
