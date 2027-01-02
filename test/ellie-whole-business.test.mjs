import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { customerStory, loadWholeBusiness, wholeReply, wholeRequest, workspaceSetUp } from '../server/src/services/ellieWholeBusiness.ts';
import { moneyRequest } from '../server/src/services/ellieMoneyAnswers.ts';
import { formRequest } from '../server/src/services/ellieFormRequests.ts';
import { businessQuestion } from '../server/src/services/ellieBusinessAnswers.ts';

const NOW = new Date('2027-01-02T08:00:00Z'), org = crypto.randomUUID(), other = crypto.randomUUID(), id = () => crypto.randomUUID();
const everything = ['organization.read', 'sales.read', 'sales.write', 'payments.manage', 'customer.read', 'site.read', 'asset.read', 'situation.read', 'communication.read', 'communication.send', 'paygo.read', 'stock.read', 'purchasing.read'];
const areas = ['CUSTOMER_MANAGEMENT', 'SALES', 'STOCK', 'INSTALLATION', 'COMMISSIONING', 'WARRANTY', 'MONITORING', 'CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'MAINTENANCE', 'COLLECTIONS', 'PAYGO'];
const person = (permissions = everything, capabilities = areas) => ({ organizationId: org, actorId: id(), permissions, operatingContext: { capabilities } });
const like = pattern => new RegExp('^' + [...pattern].map(c => c === '%' ? '[\\s\\S]*' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$', 'i');
function database(tables, broken = []) {
  const read = [];
  return { read, from(table) {
    read.push(table);
    const filters = []; let bound = Infinity;
    const q = new Proxy({}, { get: (_, name) => name === 'then' ? (resolve, reject) => Promise.resolve(broken.includes(table) ? { data: null, error: { message: 'down' } }
      : { data: (tables[table] ?? []).filter(r => filters.every(f => f(r))).slice(0, bound), error: null }).then(resolve, reject)
      : (k, v) => { if (name === 'eq') filters.push(r => r[k] === v); if (name === 'in') filters.push(r => v.includes(r[k])); if (name === 'is') filters.push(r => (r[k] ?? null) === v);
        if (name === 'ilike') { const match = like(v); filters.push(r => r[k] != null && match.test(r[k])); } if (name === 'limit') bound = k; return q; } });
    return q;
  } };
}
const mine = extra => ({ id: id(), organization_id: org, updated_at: '2027-01-01T08:00:00Z', ...extra });
/** One customer whose fault, missing part, warranty and late invoice all sit in different work areas. */
function business() {
  const mary = mine({ name: 'Mary Phiri' }), site = mine({ name: 'Mary house', customer_id: mary.id }), product = mine({ name: '5 kW inverter' });
  const asset = mine({ customer_id: mary.id, site_id: site.id, manufacturer: 'Deye', model: 'SUN-5K', serial_number: 'SN-77', status: 'ACTIVE' });
  const owed = mine({ customer_id: mary.id, status: 'OPEN', amount_due: 9000, amount_allocated: 0, currency: 'ZMW', due_at: '2026-12-20T00:00:00Z' });
  const invoice = mine({ customer_id: mary.id, invoice_number: 'INV-0001', status: 'ISSUED', quote_id: null, collection_obligation_id: owed.id, due_date: '2026-12-20' });
  const kase = mine({ title: 'No power at night', status: 'OPEN', customer_id: mary.id, site_id: site.id, asset_id: asset.id });
  const alert = mine({ title: 'Inverter not charging', created_at: '2026-12-31T08:00:00Z', status: 'OPEN', site_id: site.id, asset_id: asset.id });
  const order = mine({ po_number: 'PO-0007', status: 'ORDERED', expected_on: '2026-12-28' });
  const stranger = { ...mary, id: id(), organization_id: other, name: 'Mary Phiri' };
  return { mary, site, product, asset, owed, invoice, kase, alert, order, tables: {
    customers: [mary, stranger], sites: [site], assets: [asset], collection_obligations: [owed], invoices: [invoice], collection_allocations: [], payment_reconciliation_cases: [],
    sales_document_lines: [mine({ document_kind: 'INVOICE', document_id: invoice.id, product_id: product.id, description: '5 kW inverter', quantity: 1 })], stock_levels: [],
    purchase_orders: [order], purchase_order_lines: [mine({ purchase_order_id: order.id, product_id: product.id, quantity_ordered: 2, quantity_received: 0 })],
    customer_support_cases: [kase, { ...kase, id: id(), organization_id: other, title: 'Someone else’s case' }], monitoring_alerts: [alert],
    asset_warranty_coverages: [mine({ asset_id: asset.id, ends_on: '2030-01-01', status: 'ACTIVE' })], field_service_orders: [], service_case_field_visits: [] } };
}
const story = (b, who = person(), broken) => customerStory(database(b.tables, broken), who, b.mary, NOW);

test('asking about a customer, their papers or the workspace is understood however it is put', () => {
  for (const question of ['What is happening with Mary Phiri?', 'Ellie, what’s going on with Mary Phiri?', 'Tell me about Mary Phiri', 'Where are we with Mary Phiri?', 'Give me an update on Mary Phiri', 'What do we know about customer Mary Phiri?'])
    assert.deepEqual(wholeRequest(question), { job: 'STORY', about: 'Mary Phiri' }, question);
  for (const question of ['What work areas and tools do we have on?', 'Which tools are connected?', 'What tools do we have?', 'Show me our work areas']) assert.deepEqual(wholeRequest(question), { job: 'SET_UP' }, question);
  for (const question of ['What needs my attention today?', 'Who owes us money?', 'Remind Mary to pay', 'Does Mary Phiri owe us anything?', 'What is happening with it?', 'What tools do I need for a roof?']) assert.equal(wholeRequest(question), null, question);
  assert.equal(moneyRequest('What is happening with Mary Phiri?'), null); assert.equal(formRequest('What is happening with Mary Phiri?'), null); assert.equal(businessQuestion('What is happening with Mary Phiri?'), null);
});

test('one customer is followed across every work area, and each problem is joined to the next', async () => {
  const b = business(), { stands, next, notChecked } = await story(b);
  assert.deepEqual(notChecked, []);
  assert.deepEqual(next.map(item => item.text), [
    '“No power at night” has no visit booked. Deye SUN-5K (SN-77) is still under warranty, so the supplier may cover it.',
    'INV-0001 is waiting for 5 kW inverter. PO-0007 is late, so chase the supplier.',
    'INV-0001 is overdue, ZMW 9,000. They also have an open problem, so speak to them about both.']);
  assert.equal(next[2].to, '/workspace/capabilities/COLLECTIONS?recordId=' + b.owed.id + '&remind=1');
  assert.ok(!next.some(item => /not charging/.test(item.text)), 'the alert is already being handled by the case on the same unit');
  assert.match(stands.find(row => row.area === 'Goods to hand over').text, /0 in stock, PO-0007 is late/);
  const visit = mine({ title: 'Check inverter', status: 'COMPLETED', customer_id: b.mary.id, site_id: b.site.id, asset_id: b.asset.id });
  b.tables.field_service_orders.push(visit); b.tables.service_case_field_visits.push(mine({ source_record_id: b.kase.id, field_service_order_id: visit.id }));
  assert.equal((await story(b)).next[0].text, 'The visit for “No power at night” is finished. Check it is fixed, then close the case.');
  visit.status = 'DISPATCHED'; visit.scheduled_start = '2027-01-05T08:00:00Z'; assert.doesNotMatch((await story(b)).next.map(item => item.text).join(), /No power/);
  b.tables.customer_support_cases = []; b.tables.field_service_orders = [];
  assert.match((await story(b)).next[0].text, /^“Inverter not charging” is open on Deye SUN-5K \(SN-77\) and nobody is working on it\. The unit is still under warranty\.$/);
});

test('goods on the shelf are handed over, and an accepted quote is invoiced', async () => {
  const b = business(), quote = mine({ customer_id: b.mary.id, quote_number: 'Q-0009', status: 'ACCEPTED', total: 500, currency: 'ZMW', valid_until: null });
  b.tables.quotes = [quote]; b.tables.stock_levels = [mine({ product_id: b.product.id, quantity: 1 })];
  const { next } = await story(b), ready = next.find(item => item.label === 'Hand over goods');
  assert.equal(ready.text, '1 × 5 kW inverter for INV-0001 is in stock and ready to hand over.'); assert.equal(ready.to, '/workspace/capabilities/SALES?invoiceId=' + b.invoice.id + '&deliver=1');
  assert.ok(next.some(item => item.text === 'Q-0009 was accepted but has no invoice yet.'));
  assert.ok(!(await story(b, person(), ['invoices'])).next.some(item => /no invoice yet/.test(item.text)), 'unread invoices are not missing invoices');
  b.invoice.quote_id = quote.id; assert.ok(!(await story(b)).next.some(item => /no invoice yet/.test(item.text)));
});

test('a visit that was not sent, not attended or not reported is never called fine', async () => {
  const b = business(), visit = mine({ title: 'Check inverter', status: 'OPEN', customer_id: b.mary.id, site_id: b.site.id, asset_id: b.asset.id, scheduled_start: '2027-01-03T08:00:00Z', scheduled_end: '2027-01-03T10:00:00Z' });
  b.tables.field_service_orders = [visit]; b.tables.service_case_field_visits = [mine({ source_record_id: b.kase.id, field_service_order_id: visit.id })];
  const first = async () => (await story(b)).next[0].text;
  assert.equal(await first(), '“Check inverter” is booked for 3 Jan but has not been sent to the technician.');
  visit.scheduled_start = '2026-12-30T08:00:00Z'; visit.scheduled_end = '2026-12-30T10:00:00Z';
  assert.match(await first(), /was never sent to a technician/);
  for (const status of ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE']) { visit.status = status; assert.match(await first(), /was booked for 30 Dec and nobody has recorded arriving/, status); }
  visit.status = 'IN_PROGRESS'; assert.match(await first(), /started but has no finished report/);
  visit.status = 'FAILED'; assert.match(await first(), /did not finish\. Book another\./);
  visit.status = 'CANCELLED'; assert.match(await first(), /was cancelled\. Book another\./);
});

test('“is it fixed?” is never a yes while anything is open, unread or only said', async () => {
  for (const question of ['Is Mary Phiri’s inverter fixed?', 'Has Mary Phiri\'s system been repaired yet?', 'Is the inverter for Mary Phiri working again?', 'Can I close the case for Mary Phiri?', 'Close the case for Mary Phiri'])
    assert.deepEqual(wholeRequest(question), { job: 'DONE', about: 'Mary Phiri', asked: 'REPAIR' }, question);
  assert.deepEqual(wholeRequest('Is everything done for Mary Phiri?'), { job: 'DONE', about: 'Mary Phiri', asked: 'ALL' });
  assert.deepEqual(wholeRequest('Approve my purchase order'), { job: 'APPROVE' });
  const b = business(), ask = (asked = 'REPAIR', broken) => wholeReply(database(b.tables, broken), person(), { job: 'DONE', about: 'Mary Phiri', asked }, NOW);
  assert.match((await ask()).inference.summary, /^Not yet\. Mary Phiri still has 2 open records/);
  b.kase.status = 'RESOLVED';
  assert.match((await ask()).inference.rationale, /still open although the repair was recorded as finished/);
  b.alert.status = 'RESOLVED';
  const finished = await ask(); assert.equal(finished.inference.summary, 'The records say it is finished.'); assert.match(finished.inference.rationale, /I have not seen a reading from the equipment itself/);
  assert.match((await ask('ALL')).inference.summary, /^Not everything/);
  assert.equal((await ask('REPAIR', ['monitoring_alerts'])).inference.summary, 'I can’t say yet.');
  assert.equal((await ask('REPAIR', ['field_service_orders'])).inference.summary, 'I can’t say yet.');
  assert.match((await wholeReply(database(b.tables), person(), { job: 'APPROVE' }, NOW)).inference.summary, /can’t approve/);
  assert.match((await wholeReply(database(b.tables), person(), { job: 'STORY', about: 'Zed Nobody' }, NOW)).inference.summary, /didn’t find “Zed Nobody”/);
  assert.equal(moneyRequest('Mark the invoice for Mary Phiri as paid')?.about, 'Mary Phiri');
});

test('cover belongs to the unit in use, not the one that was swapped out', async () => {
  const b = business(); b.asset.replaced = id();
  assert.doesNotMatch((await story(b)).next[0].text, /warranty/); assert.match((await story(b)).stands.find(row => row.area === 'Equipment').text, /swapped out/);
});

test('an area that could not be read is named, never passed off as nothing waiting', async () => {
  const b = business();
  for (const [table, name] of [['invoices', 'Quotes and invoices'], ['customer_support_cases', 'Customer support'], ['assets', 'Equipment'], ['stock_levels', 'Stock'], ['service_case_field_visits', 'Service & repair jobs'], ['monitoring_alerts', 'Monitoring']])
    assert.ok((await story(b, person(), [table])).notChecked.includes(name), table);
  const reply = await wholeReply(database(b.tables, ['invoices', 'customer_support_cases', 'monitoring_alerts']), person(), { job: 'STORY', about: 'Mary Phiri' }, NOW);
  assert.match(reply.inference.summary, /nothing is waiting in the areas I could check/); assert.match(reply.inference.rationale, /couldn’t check Quotes and invoices/);
  assert.match((await wholeReply(database(b.tables, ['customers']), person(), { job: 'STORY', about: 'Mary Phiri' }, NOW)).inference.summary, /^I couldn’t check the records/);
});

test('she reads only this business, the areas that are on and what the person may open', async () => {
  const b = business();
  assert.doesNotMatch(JSON.stringify(await story(b)), /Someone else/);
  const few = database(b.tables), seen = await customerStory(few, person(['customer.read', 'site.read', 'asset.read']), b.mary, NOW);
  assert.doesNotMatch(JSON.stringify(seen), /9,000|INV-|PO-/);
  for (const table of ['invoices', 'quotes', 'collection_obligations', 'purchase_orders', 'paygo_accounts', 'monitoring_alerts', 'communication_contacts']) assert.ok(!few.read.includes(table), table);
  const off = database(b.tables); await customerStory(off, person(everything, ['CUSTOMER_MANAGEMENT']), b.mary, NOW);
  for (const table of ['invoices', 'stock_levels', 'customer_support_cases', 'paygo_accounts', 'field_service_orders']) assert.ok(!off.read.includes(table), table);
  const none = database(b.tables); assert.equal(await wholeReply(none, person(['recommendation.generate']), { job: 'STORY', about: 'Mary Phiri' }, NOW), null); assert.deepEqual(none.read, []);
});

test('a customer is found by invoice, serial number or site; two matches are asked about; a stranger is left alone', async () => {
  const b = business(), ask = about => wholeReply(database(b.tables), person(), { job: 'STORY', about }, NOW);
  for (const about of ['Mary Phiri', 'INV-0001', 'invoice inv-0001', 'serial SN-77', 'Mary house']) assert.match((await ask(about)).inference.summary, /^Mary Phiri: 3 things need doing/, about);
  assert.equal(await ask('the weather'), null);
  b.tables.customers.push(mine({ name: 'Mary Zulu' }));
  assert.match((await ask('Mary')).inference.rationale, /Mary Phiri\n2\. Mary Zulu\n\nWhich one do you mean\?/);
});

test('only what is really on and really connected is listed', async () => {
  const b = business(), google = scopes => ({ granted_provider_scopes: scopes.map(name => 'https://www.googleapis.com/auth/' + name) });
  const link = extra => mine({ connector_key: 'x', display_name: null, status: 'ACTIVE', sync_status: 'HEALTHY', last_error_code: null, credential_ciphertext: 'saved', configuration: {}, ...extra });
  b.tables.integration_connections = [link({ provider_key: 'GOOGLE_WORKSPACE', configuration: google(['gmail.readonly', 'calendar.events']) }), link({ provider_key: 'PAWAPAY_MOBILE_MONEY', configuration: { environment: 'sandbox' } }),
    link({ provider_key: 'AFRICAS_TALKING_SMS', sync_status: 'PENDING_AUTH', credential_ciphertext: null }), { ...link({ provider_key: 'WHATSAPP_BUSINESS' }), organization_id: other }];
  const { areas: on, tools } = await workspaceSetUp(database(b.tables), person());
  assert.equal(on.length, areas.length);
  assert.deepEqual(tools.map(tool => [tool.name, tool.connected, tool.testOnly]), [['Gmail', true, false], ['Google Calendar', true, false], ['pawaPay', true, true], ["Africa's Talking SMS", false, false]]);
  const reply = await wholeReply(database(b.tables), person(), { job: 'SET_UP' }, NOW);
  assert.equal(reply.inference.summary, '12 work areas are on and 3 tools are connected.');
  assert.match(reply.inference.rationale, /pawaPay \(test money only\)/); assert.match(reply.inference.rationale, /Not finished connecting\n- Africa's Talking SMS/); assert.doesNotMatch(reply.inference.rationale, /WhatsApp|Google Sheets|saved/);
  assert.equal((await workspaceSetUp(database(b.tables), person(['customer.read']))).tools, null);
});

test('for anything else she is given the same joined records, and told what was not read', async () => {
  const b = business(), known = await loadWholeBusiness(database(b.tables), person(), 'Should I send Mary Phiri a technician or the supplier?', '', NOW);
  assert.equal(known.customerRecord.customer, 'Mary Phiri'); assert.equal(known.customerRecord.next.length, 3); assert.ok(known.workAreas.includes('Stock'));
  assert.match(known.rule, /never offer or describe one that is not listed/i); assert.match(known.rule, /Never fill a gap/);
  const broken = await loadWholeBusiness(database(b.tables, ['customers', 'integration_connections']), person(), 'Should I send Mary Phiri a technician?', '', NOW);
  assert.deepEqual([broken.customerRecord, broken.tools], [{ status: 'NOT_CHECKED' }, { status: 'NOT_CHECKED' }]);
});
