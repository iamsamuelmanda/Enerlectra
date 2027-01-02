import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { whoseItems, listTeamResponsibilities } from '../server/src/services/commerceResponsibilities.ts';
import { businessAnswer, businessQuestion } from '../server/src/services/ellieBusinessAnswers.ts';
import { withoutDetails } from '../client/src/lib/analytics-address.ts';
import { formReply, formRequest } from '../server/src/services/ellieFormRequests.ts';
import { finishedRepairs, linkedRepairs, visitPartsStillInStock } from '../server/src/services/repairHandoffs.ts';
import { monitoringAlertNextStep, MONITORING_REPAIRED_NEXT_STEP, MONITORING_VISIT_FAILED_NEXT_STEP } from '../server/src/services/monitoringAlertGuidance.ts';

const NOW = new Date('2026-12-30T09:00:00Z'), org = crypto.randomUUID();
// The privacy checks below look for the amounts 8500 and 9000 anywhere in Home, so a random id must not contain them by chance.
const id = () => { let value; do value = crypto.randomUUID(); while (/8500|9000/.test(value)); return value; };
const everything = ['sales.read', 'sales.write', 'stock.read', 'stock.write', 'purchasing.read', 'purchasing.write', 'paygo.read', 'paygo.write', 'payments.manage', 'communication.read', 'customer.read', 'customer.write'];
const areas = ['SALES', 'COLLECTIONS', 'STOCK', 'PAYGO', 'FIELD_SERVICE'];
const person = (permissions = everything, capabilities = areas) => ({ organizationId: org, actorId: id(), permissions, operatingContext: { capabilities } });
function database(rows, broken = []) {
  const read = new Set();
  return { read, from(table) {
    read.add(table);
    const filters = []; let bound = Infinity;
    const q = { not(k, _is, v) { filters.push(r => (r[k] ?? null) !== v); return q; }, select: () => q, order: () => q, limit(n) { bound = n; return q; },
      eq(k, v) { filters.push(r => r[k] === v); return q; }, is(k, v) { filters.push(r => (r[k] ?? null) === v); return q; }, in(k, v) { filters.push(r => v.includes(r[k])); return q; },
      gt(k, v) { filters.push(r => r[k] > v); return q; }, gte(k, v) { filters.push(r => r[k] >= v); return q; }, lt(k, v) { filters.push(r => r[k] < v); return q; }, lte(k, v) { filters.push(r => r[k] <= v); return q; },
      then(resolve, reject) { return Promise.resolve(broken.includes(table) ? { data: null, error: { message: 'down' } } : { data: (rows[table] ?? []).filter(r => filters.every(f => f(r))).slice(0, bound), error: null }).then(resolve, reject); } };
    return q;
  } };
}
const at = '2026-12-29T08:00:00Z', mine = extra => ({ id: id(), organization_id: org, updated_at: at, ...extra });
function business() {
  const inverter = mine({ name: '5 kW inverter', sku: 'INV5', unit: 'unit', status: 'ACTIVE', reorder_level: 2, tracks_serials: true }), cable = mine({ name: '6 mm cable', sku: 'CBL', unit: 'm', status: 'ACTIVE', reorder_level: 40, tracks_serials: false }),
    panel = mine({ name: '550 W panel', sku: 'PAN', unit: 'unit', status: 'ACTIVE', reorder_level: 0, tracks_serials: false });
  const owed = mine({ status: 'OPEN', currency: 'ZMW', amount_due: 9000, amount_allocated: 500, due_at: '2026-12-20T00:00:00Z' }), chanda = mine({ name: 'Chanda Mulenga' });
  const invoice = mine({ invoice_number: 'INV-0001', status: 'ISSUED', quote_id: null, customer_id: chanda.id, due_date: '2026-12-20', issue_date: '2026-12-30', currency: 'ZMW', total: 9000, collection_obligation_id: owed.id });
  const line = { organization_id: org, document_kind: 'INVOICE', document_id: invoice.id, product_id: inverter.id, description: '5 kW inverter', quantity: 1, quantity_delivered: 0, quantity_credited: 0 };
  const late = mine({ po_number: 'PO-0001', status: 'ORDERED', expected_on: '2026-12-28' }), draft = mine({ po_number: 'PO-0002', status: 'DRAFT', expected_on: null });
  const out = mine({ account_number: 'PG-0001', status: 'ACTIVE', paid_until: '2026-12-29T00:00:00Z', customer_id: chanda.id }), contact = mine({ channel: 'WHATSAPP', verification_status: 'UNMATCHED', updated_at: at });
  return { inverter, cable, panel, invoice, line, late, draft, out, contact, owed, tables: {
    stock_products: [inverter, cable, panel, { ...inverter, id: id(), organization_id: id(), name: 'Another company' }],
    stock_levels: [{ organization_id: org, product_id: inverter.id, quantity: 2 }, { organization_id: org, product_id: cable.id, quantity: 90 }, { organization_id: org, product_id: panel.id, quantity: 12 }],
    invoices: [invoice], sales_document_lines: [line], collection_obligations: [owed], customers: [chanda], purchase_orders: [late, draft], purchase_order_lines: [], paygo_accounts: [out], paygo_tokens: [],
    communication_contacts: [contact], communication_messages: [{ organization_id: org, contact_id: contact.id, direction: 'INBOUND', occurred_at: at }] } };
}
const flat = groups => groups.flatMap(group => group.items);

test('sales, late payments, stock, buying, PAYGo and a new enquiry are all noticed, each opening its own next step', async () => {
  const b = business();
  const items = flat(await listTeamResponsibilities(database(b.tables), person(), NOW));
  assert.deepEqual(Object.fromEntries(items.map(item => [item.title, item.href])), {
    'Invoice INV-0001 has goods to hand over': '/workspace/capabilities/SALES?invoiceId=' + b.invoice.id + '&deliver=1',
    'Invoice INV-0001 is not paid': '/workspace/capabilities/COLLECTIONS?recordId=' + b.owed.id + '&remind=1',
    '5 kW inverter is running low': '/workspace/capabilities/STOCK?orderProduct=' + b.inverter.id,
    'Purchase order PO-0001 is late': '/workspace/capabilities/STOCK?purchaseOrderId=' + b.late.id,
    'Purchase order PO-0002 has not been sent': '/workspace/capabilities/STOCK?purchaseOrderId=' + b.draft.id,
    'New enquiry on WhatsApp': '/workspace/messages?contact=' + b.contact.id,
    'PAYGo account PG-0001 is out of credit': '/workspace/capabilities/PAYGO?accountId=' + b.out.id,
  });
  assert.ok(items.every(item => item.shared === true));
  assert.doesNotMatch(JSON.stringify(items), /Chanda|9000|8500|Another company/, 'Home never carries names, amounts or another business');
});

test('Home stays neutral where others can read it, and Ellie names whose it is only for someone who may see customers', async () => {
  const b = business(), customer = b.tables.customers[0].id; b.tables.invoices = []; b.owed.customer_id = customer; b.out.customer_id = customer;
  const home = flat(await listTeamResponsibilities(database(b.tables), person(), NOW));
  assert.doesNotMatch(JSON.stringify(home), /Chanda|8,?500/); assert.ok(home.some(item => item.title === 'A customer payment is late'));
  const titles = async (who, broken) => (await whoseItems(database(b.tables, broken), who, home)).map(item => item.title);
  const named = await titles(person());
  assert.ok(named.includes('Chanda Mulenga owes ZMW 8,500')); assert.ok(named.includes('PAYGo account PG-0001 for Chanda Mulenga is out of credit')); assert.ok(named.includes('5 kW inverter is running low'));
  for (const plain of [await titles(person(everything.filter(permission => permission !== 'customer.read'))), await titles(person(), ['customers'])]) assert.deepEqual(plain, home.map(item => item.title));
});

test('each item disappears once its own record says it is done', async () => {
  const b = business();
  b.line.quantity_delivered = 1; b.owed.status = 'PAID'; b.out.paid_until = '2027-01-30T00:00:00Z'; b.late.status = 'RECEIVED';
  b.tables.purchase_order_lines.push({ organization_id: org, purchase_order_id: b.draft.id, product_id: b.inverter.id, quantity_ordered: 4, quantity_received: 0 });
  b.tables.communication_messages.unshift({ organization_id: org, contact_id: b.contact.id, direction: 'OUTBOUND', occurred_at: at });
  assert.deepEqual(flat(await listTeamResponsibilities(database(b.tables), person(), NOW)).map(item => item.title), ['Purchase order PO-0002 has not been sent']);
});

test('people only hear about what their role can finish, and the rest is never read', async () => {
  const b = business();
  const seen = async (permissions, capabilities) => { const db = database(b.tables); const titles = flat(await listTeamResponsibilities(db, person(permissions, capabilities), NOW)).map(item => item.title); return [titles, [...db.read]]; };
  assert.deepEqual(await seen(['stock.read', 'purchasing.read', 'paygo.read', 'work.execute']), [[], []], 'a technician');
  assert.deepEqual(await seen(everything, []), [['New enquiry on WhatsApp'], ['communication_contacts', 'communication_messages']], 'areas that are off');
  assert.deepEqual((await seen(['stock.read', 'stock.write']))[0], ['Purchase order PO-0001 is late'], 'a storekeeper receives but does not order');
  await assert.rejects(listTeamResponsibilities(database(b.tables, ['invoices']), person(), NOW), 'a failed read is never reported as nothing waiting');
});

test('goods an installation will still fit are not chased as a missed handover', async () => {
  const b = business(), installation = mine({ status: 'SCHEDULED' });
  b.invoice.quote_id = id(); b.tables.installation_orders = [installation];
  b.tables.native_quote_installation_handoffs = [{ organization_id: org, quote_id: b.invoice.quote_id, installation_id: installation.id }];
  const goods = async () => flat(await listTeamResponsibilities(database(b.tables), person(), NOW)).some(item => /goods to hand over/.test(item.title));
  assert.equal(await goods(), false);
  installation.status = 'INSTALLED';
  assert.equal(await goods(), true);
});

test('plain business questions are recognised and anything narrower is left alone', () => {
  const topics = { 'Which invoices are unpaid?': 'UNPAID', 'Ellie, who owes us money?': 'UNPAID', 'Show me overdue invoices': 'UNPAID', 'Who hasn’t paid?': 'UNPAID', 'What needs restocking?': 'RESTOCK', 'What should we order?': 'RESTOCK',
    'How much stock do we have left?': 'STOCK', 'How many inverters do we have?': 'STOCK', 'What did we sell today?': 'SOLD', 'How much have we sold this month?': 'SOLD', 'What’s on order?': 'ON_ORDER', 'Which PAYGo accounts are out of credit?': 'OUT_OF_CREDIT', 'What needs to be delivered?': 'HANDOVER' };
  for (const [question, topic] of Object.entries(topics)) assert.equal(businessQuestion(question)?.topic, topic, question);
  for (const other of ['Why are invoices unpaid?', 'Draft a message to Chanda about her payment', 'Who owes us money in Kabwe?', 'Which stock should I sell to a clinic?', 'How many panels do I need for a 5 kW system?', 'What did we sell to Chanda?', 'What needs my attention today?'])
    assert.equal(businessQuestion(other), null, other);
  assert.deepEqual(businessQuestion('How many 550 W panels are left?'), { topic: 'STOCK', product: '550 w panels' });
});

test('who owes us money covers every payment owed, not only the ones with an invoice', async () => {
  const b = business(), ask = (question, who = person()) => businessAnswer(database(b.tables), who, businessQuestion(question), NOW);
  const customer = b.tables.customers[0].id, instalment = mine({ status: 'PARTIALLY_PAID', customer_id: customer, description: 'December instalment', currency: 'ZMW', amount_due: 500, amount_allocated: 300, due_at: '2026-12-25T00:00:00Z' });
  const settled = mine({ status: 'OPEN', customer_id: customer, currency: 'ZMW', amount_due: 50, amount_allocated: 50, due_at: '2026-12-25T00:00:00Z' });
  b.tables.collection_obligations.push(instalment, settled, { ...instalment, id: id(), organization_id: id(), amount_due: 99999 });
  const all = await ask('Who owes us money?');
  assert.equal(all.summary, '2 payments are unpaid, ZMW 8,700 in all. 2 are overdue.');
  assert.equal(all.rationale, '1. INV-0001, Chanda Mulenga: ZMW 8,500, overdue since 20 Dec\n2. Chanda Mulenga, December instalment: ZMW 200, overdue since 25 Dec');
  assert.equal(all.evidenceUsed[1], 'attention:LATE_PAYMENT:' + instalment.id);
  const invoices = await ask('Which invoices are unpaid?');
  assert.equal(invoices.summary, '1 invoice is unpaid, ZMW 8,500 in all. 1 is overdue.');
  assert.match(invoices.rationale, /1 other payment with no invoice, ZMW 200, is also owed/);
  // Someone who only follows up payments still gets an answer, and is told what it leaves out.
  const collector = await ask('Who owes us money?', person(['payments.manage', 'customer.read'], ['COLLECTIONS']));
  assert.equal(collector.summary, '2 payments are unpaid, ZMW 8,700 in all. 2 are overdue.'); assert.doesNotMatch(collector.rationale, /INV-/); assert.match(collector.rationale, /you can’t see them here/);
});

test('answers come straight from the records, with links, and respect the person’s role', async () => {
  const b = business(), ask = (question, who = person(), broken) => businessAnswer(database(b.tables, broken), who, businessQuestion(question), NOW);
  const unpaid = await ask('Which invoices are unpaid?');
  assert.equal(unpaid.summary, '1 invoice is unpaid, ZMW 8,500 in all. 1 is overdue.');
  assert.equal(unpaid.rationale, '1. INV-0001, Chanda Mulenga: ZMW 8,500, overdue since 20 Dec');
  assert.deepEqual(unpaid.evidenceUsed, ['attention:SALES_INVOICE:' + b.invoice.id]);
  assert.doesNotMatch((await ask('Which invoices are unpaid?', person(['sales.read']))).rationale, /Chanda/, 'no customer name without customer access');
  assert.equal((await ask('How many inverters do we have?')).summary, 'You have 2 × 5 kW inverter in stock.');
  assert.match((await ask('What needs restocking?')).rationale, /^1\. 5 kW inverter: 2, reorder at 2$/);
  assert.match((await ask('How much stock do we have?')).summary, /^You have 3 products in stock\. 1 is running low\.$/);
  assert.match((await ask('What did we sell today?')).summary, /^1 invoice was raised today, ZMW 9,000 in all\.$/);
  assert.equal((await ask('What did we sell yesterday?')).summary, 'No invoices were raised yesterday.');
  assert.equal((await ask('What’s on order?')).summary, '1 purchase order is open, 1 of them late.');
  assert.match((await ask('Who is out of credit?')).rationale, /PG-0001, Chanda Mulenga/);
  assert.match((await ask('What needs to be delivered?')).rationale, /INV-0001: 1 × 5 kW inverter/);
  const refused = database(b.tables);
  assert.equal((await businessAnswer(refused, person(['stock.read']), businessQuestion('Who owes us money?'), NOW)).summary, 'Your role doesn’t include invoices.');
  assert.equal(refused.read.size, 0);
  assert.equal((await ask('Who owes us money?', person(), ['invoices'])).summary, 'I couldn’t check invoices just now.');
});

function repair() {
  const product = mine({ name: '5 kW inverter', sku: 'INV5', tracks_serials: true }), cable = mine({ name: '6 mm cable', sku: 'CBL', tracks_serials: false }), kase = id(), report = id();
  const visit = mine({ title: 'Check inverter', status: 'COMPLETED', asset_id: id(), site_id: id(), completion_report_id: report, latest_completion_report_id: null });
  return { product, cable, kase, visit, tables: { stock_products: [product, cable], field_service_orders: [visit], stock_units: [{ organization_id: org, product_id: product.id, serial_number: 'A2' }], stock_movements: [],
    service_case_field_visits: [{ organization_id: org, field_service_order_id: visit.id, source_capability: 'CUSTOMER_SUPPORT', source_record_id: kase }],
    field_service_completion_reports: [{ id: report, organization_id: org, body: { materialsDisposition: 'RECORDED', materials: [
      { description: 'Inverter from the van', quantity: 1, unit: 'piece', reference: 'a2' }, { description: '6 mm Cable', quantity: 10, unit: 'm', reference: null }, { description: 'Tape bought in town', quantity: 1, unit: 'roll', reference: null }] } }] } };
}

test('parts a technician used stay open until stock really shows them leaving', async () => {
  const r = repair(), left = async () => (await visitPartsStillInStock(database(r.tables), org, { now: NOW }))[0]?.parts.map(part => [part.productName, part.quantity, part.serialNumber]) ?? [];
  assert.deepEqual(await left(), [['5 kW inverter', 1, 'A2'], ['6 mm cable', 10, null]], 'a part not kept in stock is left alone');
  r.tables.stock_movements.push({ organization_id: org, movement_type: 'ISSUE', product_id: r.product.id, quantity: 1, reference_id: r.kase, serial_numbers: ['A2'] });
  r.tables.stock_movements.push({ organization_id: org, movement_type: 'ISSUE', product_id: r.cable.id, quantity: 4, reference_id: r.visit.id, serial_numbers: [] });
  assert.deepEqual(await left(), [['6 mm cable', 6, null]], 'a part-recorded quantity still shows the rest');
  r.tables.stock_movements.push({ organization_id: org, movement_type: 'ISSUE', product_id: r.cable.id, quantity: 6, reference_id: id(), serial_numbers: [] });
  assert.deepEqual(await left(), [['6 mm cable', 6, null]], 'cable issued for something else does not count');
  r.tables.stock_movements.at(-1).reference_id = r.visit.id;
  assert.deepEqual(await left(), []);
});

test('a finished case tells the fault it is time to close, but never closes it', async () => {
  const kase = { id: id(), organization_id: org, status: 'IN_PROGRESS', outcome: 'fixed', latestServiceVisit: { status: 'COMPLETED', outcome: 'Swapped the inverter.', visitId: 'v1' } }, alert = { id: id(), caseId: kase.id };
  assert.equal((await finishedRepairs(database({ customer_support_cases: [kase] }), org, [alert])).size, 0);
  kase.status = 'RESOLVED';
  assert.deepEqual((await finishedRepairs(database({ customer_support_cases: [kase] }), org, [alert])).get(alert.id), { source: 'CUSTOMER_SUPPORT', recordId: kase.id, outcome: 'Swapped the inverter.', visitId: 'v1' });
  assert.equal((await finishedRepairs(database({ customer_support_cases: [{ ...kase, organization_id: id() }] }), org, [alert])).size, 0);
  // Closed after a visit that failed: nobody has repaired anything, so nobody is told so.
  const failed = { ...kase, status: 'RESOLVED', latestServiceVisit: { status: 'FAILED', visitId: 'v1', outcome: 'Gate locked.' } };
  const unproven = await linkedRepairs(database({ customer_support_cases: [failed] }), org, [alert]);
  assert.equal(unproven.finished.size, 0); assert.ok(unproven.visitFailed.has(alert.id));
  assert.equal(monitoringAlertNextStep('OPEN', null, ['work.execute', 'work.assign'], 'me', false, true, true), MONITORING_VISIT_FAILED_NEXT_STEP);
  assert.equal(monitoringAlertNextStep('OPEN', null, ['work.execute', 'work.assign'], 'me', true), MONITORING_REPAIRED_NEXT_STEP);
  assert.match(monitoringAlertNextStep('OPEN', 'someone', ['work.execute'], 'me', true), /Ask an authorised team member/);
  assert.equal(monitoringAlertNextStep('RESOLVED', null, ['work.execute', 'work.assign'], 'me', true), null);
});

test('requests for work open the right form, filled in, and never save or send', async () => {
  const cases = {
    'Register a customer called Bupe Phiri, 0977000000': { job: 'ADD_CUSTOMER', name: 'Bupe Phiri', phone: '0977000000' },
    'Add a new customer': { job: 'ADD_CUSTOMER', name: '', phone: '' },
    'Draft a message to Chanda Mulenga about her payment': { job: 'REMIND', about: 'Chanda Mulenga' },
    'Ellie, please remind Chanda to pay': { job: 'REMIND', about: 'Chanda' },
    'Order more cable': { job: 'ORDER', about: 'cable' }, 'Can you prepare an order for 5 kW inverter?': { job: 'ORDER', about: '5 kW inverter' },
    'Receive PO-0001': { job: 'RECEIVE', about: 'PO-0001' }, 'Hand over the goods for INV-0002': { job: 'HAND_OVER', about: 'INV-0002' },
    'Make a quote for Chanda Mulenga': { job: 'QUOTE', about: 'Chanda Mulenga' }, 'Create an invoice': { job: 'INVOICE', about: '' },
  };
  for (const [message, expected] of Object.entries(cases)) assert.deepEqual(formRequest(message), expected, message);
  for (const other of ['Why did the customer not pay?', 'What needs my attention today?', 'Which quotes are late?', 'Draft an email to the bank']) assert.equal(formRequest(other), null, other);

  const b = business(), writes = [];
  const db = database(b.tables); const from = db.from;
  db.from = table => { const q = from(table); q.ilike = (key, pattern) => { const word = pattern.replaceAll('%', '').toLowerCase(); return q.in(key, (b.tables[table] ?? []).map(row => row[key]).filter(value => value?.toLowerCase().includes(word))); };
    for (const verb of ['insert', 'update', 'delete', 'upsert']) q[verb] = () => { writes.push(verb + ' ' + table); throw new Error('no writes'); }; return q; };
  b.owed.customer_id = b.invoice.customer_id;
  const who = person([...everything, 'communication.send'], [...areas, 'CUSTOMER_MANAGEMENT']), reply = (message, caller = who) => formReply(db, caller, formRequest(message));
  assert.deepEqual((await reply('Remind Chanda to pay')).openTools, [{ label: 'Open the reminder', to: '/workspace/capabilities/COLLECTIONS?recordId=' + b.owed.id + '&remind=1' }]);
  assert.equal((await reply('Register a customer called Bupe Phiri, 0977000000')).openTools[0].to, '/workspace/capabilities/CUSTOMER_MANAGEMENT?add=1&name=Bupe%20Phiri&phone=0977000000');
  assert.match((await reply('Remind Mwansa to pay')).inference.summary, /didn’t find a customer/);
  const order = await reply('Order more inverters');
  assert.equal(order.openTools[0].to, '/workspace/capabilities/STOCK?orderProduct=' + b.inverter.id);
  assert.equal(order.restock, undefined, 'with no earlier supplier there is nothing to propose for approval');
  assert.deepEqual(await reply('Order more inverters', person(['stock.read'])).then(result => [result.inference.summary, result.openTools]), ['Your role can’t do that here.', []]);
  assert.deepEqual((await reply('Order more inverters', person(everything, []))).openTools, []);
  assert.deepEqual(writes, []);
});

test('visit counts never carry a customer or a record', () => {
  assert.deepEqual(withoutDetails({ type: 'pageview', url: 'https://app.example/workspace/capabilities/CUSTOMER_MANAGEMENT?add=1&name=Bupe&phone=0977#x' }),
    { type: 'pageview', url: 'https://app.example/workspace/capabilities/CUSTOMER_MANAGEMENT' });
  assert.equal(withoutDetails({ url: 'https://app.example/workspace/work/7d54e554-1389-4e68-8c72-f022b452332a' }).url, 'https://app.example/workspace/work/record');
});

test('a known customer left without an answer for a day is on Home, and leaves once someone replies', async () => {
  const hours = count => new Date(NOW.getTime() - count * 3_600_000).toISOString(), customer = id(), contact = id();
  const tables = { customers: [{ id: customer, organization_id: org, name: 'Mary Bwalya' }], communication_contacts: [{ id: contact, organization_id: org, customer_id: customer, channel: 'WHATSAPP', verification_status: 'VERIFIED', updated_at: hours(2) }],
    communication_messages: [{ contact_id: contact, organization_id: org, direction: 'INBOUND', occurred_at: hours(30) }] };
  const seen = async (who = person()) => (await listTeamResponsibilities(database(tables), who, NOW)).flatMap(group => group.items).map(item => item.title + ' ' + item.href);
  assert.deepEqual(await seen(), ['Mary Bwalya is waiting for a reply /workspace/messages?contact=' + contact]);
  assert.deepEqual(await seen(person(everything.filter(key => key !== 'communication.read'))), []);
  tables.communication_messages[0].occurred_at = hours(3); assert.deepEqual(await seen(), [], 'a message from this morning is not late');
  tables.communication_messages[0].occurred_at = hours(5); assert.equal((await seen()).length, 1, 'WhatsApp is flagged while a reply is still allowed');
  tables.communication_contacts[0].channel = 'SMS'; assert.deepEqual(await seen(), []); tables.communication_contacts[0].channel = 'WHATSAPP';
  tables.communication_messages = [{ contact_id: contact, organization_id: org, direction: 'OUTBOUND', occurred_at: hours(1) }, { contact_id: contact, organization_id: org, direction: 'INBOUND', occurred_at: hours(30) }]; assert.deepEqual(await seen(), []);
});
