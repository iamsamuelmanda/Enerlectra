import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { customerStory, loadWholeBusiness, wholeReply, wholeRequest, workspaceSetUp } from '../server/src/services/ellieWholeBusiness.ts';
import { moneyReply, moneyRequest } from '../server/src/services/ellieMoneyAnswers.ts';
import { formRequest } from '../server/src/services/ellieFormRequests.ts';
import { AREA_STEPS, areaQuestion, stepOf } from '../server/src/services/workAreaSteps.ts';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { STATUSES } from '../server/src/routes/capabilityOperations.ts';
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
      : (k, v, w) => { if (name === 'not' && v === 'in') filters.push(r => !w.slice(1, -1).split(',').includes(r[k])); if (name === 'lt') filters.push(r => r[k] < v); if (name === 'gte') filters.push(r => r[k] >= v); if (name === 'eq') filters.push(r => r[k] === v); if (name === 'in') filters.push(r => v.includes(r[k])); if (name === 'is') filters.push(r => (r[k] ?? null) === v);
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
  for (const question of ['What work areas and tools do we have on?', 'Which tools are connected?', 'Which tools are connected and working?', 'How many tools are connected?', 'What tools can you see?', 'What tools do we have?', 'Show me our work areas']) assert.deepEqual(wholeRequest(question), { job: 'SET_UP' }, question);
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
  assert.deepEqual(tools.map(tool => [tool.name, tool.state, tool.testOnly]), [['Gmail', 'WORKING', false], ['Google Calendar', 'WORKING', false], ['pawaPay', 'WORKING', true], ["Africa's Talking SMS", 'NOT_FINISHED', false]]);
  const reply = await wholeReply(database(b.tables), person(), { job: 'SET_UP' }, NOW);
  assert.equal(reply.inference.summary, '12 work areas are on and 3 tools are connected and working.');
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

test('“has she paid?” never begins with yes while money is owed, and counts PAYGo and refunds', async () => {
  for (const question of ['Has Mary Phiri paid?', 'Is Mary Phiri fully paid?', 'Has Mary Phiri paid us yet?']) assert.equal(moneyRequest(question)?.paid, true, question);
  assert.equal(moneyRequest('Does Mary Phiri owe us anything?')?.paid, undefined);
  const b = business(), paid = async (who = person()) => (await moneyReply(database(b.tables), who, moneyRequest('Has Mary Phiri paid?'), NOW)).inference;
  b.tables.customers = [b.mary]; assert.match((await paid()).summary, /^Not yet\. Mary Phiri still owes ZMW 9,000/);
  b.owed.status = 'PAID'; b.owed.amount_allocated = 9000;
  b.tables.paygo_accounts = [mine({ customer_id: b.mary.id, account_number: 'PG-1', status: 'AWAITING_DEPOSIT', paid_until: null })];
  assert.match((await paid()).summary, /deposit is not paid yet/);
  b.tables.paygo_accounts[0].status = 'ACTIVE'; assert.match((await paid()).summary, /PAYGo is out of credit/);
  assert.doesNotMatch(JSON.stringify(await paid(person(everything.filter(key => key !== 'paygo.read')))), /PG-1|out of credit/);
  b.tables.paygo_accounts = []; b.tables.credit_notes = [mine({ customer_id: b.mary.id, invoice_id: b.invoice.id, refund_status: 'DUE', refund_due: 500 })];
  assert.match((await paid()).rationale, /We owe them a refund/); assert.match(JSON.stringify((await story(b)).next), /refund of ZMW 500 on INV-0001/);
  b.tables.credit_notes[0].organization_id = other; assert.doesNotMatch(JSON.stringify([await paid(), (await story(b)).next]), /refund/);
});

test('a failed safety check comes before everything else, and nothing unsigned is called finished or safe', async () => {
  for (const question of ['Is the installation for Mary Phiri finished?', 'Is the system at Mary Phiri safe to use?', 'Is Mary Phiri’s system safe?']) assert.deepEqual(wholeRequest(question), { job: 'DONE', about: 'Mary Phiri', asked: 'INSTALL' }, question);
  const b = business(), ask = async broken => (await wholeReply(database(b.tables, broken), person(), { job: 'DONE', about: 'Mary Phiri', asked: 'INSTALL' }, NOW)).inference;
  assert.match((await ask()).summary, /^I have no installation or safety check/);
  const fit = mine({ title: '5 kW system', status: 'IN_PROGRESS', customer_id: b.mary.id, site_id: b.site.id }); b.tables.installation_orders = [fit];
  assert.match((await ask()).rationale, /still in progress/); fit.status = 'INSTALLED'; assert.match((await ask()).rationale, /safety checks have not been started/);
  const run = mine({ title: 'Checks', status: 'OPEN', site_id: b.site.id, installation_order_id: fit.id }); b.tables.commissioning_runs = [run];
  for (const status of ['OPEN', 'IN_PROGRESS', 'FAILED', 'REQUIRES_RETEST', 'PASSED']) { run.status = status; assert.equal((await ask()).summary, 'Not yet.', status); assert.match(JSON.stringify((await story(b)).next), /Checks/, status); }
  run.status = 'FAILED'; assert.match((await story(b)).next[0].text, /Do not treat the system as safe/);
  run.status = 'ACCEPTED'; assert.match((await ask()).summary, /a problem has been reported/, 'an open fault is not hidden by an old sign-off');
  b.kase.status = b.alert.status = 'RESOLVED'; assert.equal((await ask()).summary, 'The records say it was tested and signed off.');
  assert.equal((await ask(['commissioning_runs'])).summary, 'I can’t say yet.');
});

test('warranty answers say covered, ended or not saved, and never mix them up', async () => {
  for (const question of ['Is Mary Phiri under warranty?', 'Is Mary Phiri’s inverter still under warranty?', 'Is the inverter at Mary Phiri still under warranty?', 'When does Mary Phiri’s warranty end?']) assert.deepEqual(wholeRequest(question), { job: 'COVER', about: 'Mary Phiri' }, question);
  const b = business(), ask = async (broken, who = person()) => (await wholeReply(database(b.tables, broken), who, { job: 'COVER', about: 'Mary Phiri' }, NOW)).inference.summary;
  assert.equal(await ask(), 'Yes, until 1 Jan 2030.');
  b.tables.asset_warranty_coverages[0].ends_on = '2025-01-01'; assert.equal(await ask(), 'No. It ended on 1 Jan 2025.');
  b.tables.warranty_claims = [mine({ title: 'Dead', status: 'OPEN', customer_id: b.mary.id, asset_id: b.asset.id, site_id: b.site.id })];
  assert.match(JSON.stringify((await story(b)).next), /warranty ended on 1 Jan 2025, so agree who pays/);
  b.tables.asset_warranty_coverages = []; assert.equal(await ask(), 'No warranty is saved for this equipment.');
  assert.match(await ask(['asset_warranty_coverages']), /couldn’t check/); assert.match(await ask([], person(everything, areas.filter(key => key !== 'WARRANTY'))), /can’t see warranty/);
  b.tables.assets = []; assert.match(await ask(), /no equipment recorded/);
});

test('a refused claim is not a repair', async () => {
  const b = business(); b.tables.customer_support_cases = []; b.tables.monitoring_alerts = [];
  b.tables.warranty_claims = [mine({ title: 'Dead', status: 'REJECTED', customer_id: b.mary.id, asset_id: b.asset.id, site_id: b.site.id })];
  assert.equal((await wholeReply(database(b.tables), person(), { job: 'DONE', about: 'Mary Phiri', asked: 'REPAIR' }, NOW)).inference.summary, 'No repair is recorded.');
});

test('one unit is never promised to two customers, and two people with one name are never mixed up', async () => {
  const b = business(), rival = mine({ customer_id: id(), invoice_number: 'INV-0002', status: 'ISSUED' });
  b.tables.stock_levels = [mine({ product_id: b.product.id, quantity: 1 })]; b.tables.purchase_orders = []; b.tables.purchase_order_lines = [];
  assert.match(JSON.stringify((await story(b)).next), /ready to hand over/);
  b.tables.invoices.push(rival); b.tables.sales_document_lines.push(mine({ document_kind: 'INVOICE', document_id: rival.id, product_id: b.product.id, description: '5 kW inverter', quantity: 1 }));
  const next = JSON.stringify((await story(b)).next); assert.match(next, /2 are sold across all customers\. Decide who gets it first, and order more/); assert.doesNotMatch(next, /ready to hand over/);
  b.mary.phone = '0970000001'; b.tables.customers.push(mine({ name: 'Mary Phiri', phone: '0970000002' }));
  for (const reply of [await wholeReply(database(b.tables), person(), { job: 'STORY', about: 'Mary Phiri' }, NOW), await moneyReply(database(b.tables), person(), moneyRequest('Has Mary Phiri paid?'), NOW)]) {
    assert.match(reply.inference.summary, /More than one customer/); assert.deepEqual(reply.openTools.map(tool => tool.label), ['Open Mary Phiri 0970000001', 'Open Mary Phiri 0970000002']); assert.doesNotMatch(reply.inference.rationale, /ZMW/);
  }
});

test('a customer’s word is not proof, people are not ranked, and customers who owe money while waiting on us are named', async () => {
  for (const question of ['Mary Phiri told me the inverter is fixed now. Is everything done for her?', 'Mary Phiri says it works, so is everything finished for her now?']) assert.deepEqual(wholeRequest(question), { job: 'DONE', about: 'Mary Phiri', asked: 'ALL' }, question);
  for (const question of ['Which customers have a problem and also owe us money?', 'Which customers owe us money and have open faults?', 'Who has a problem and owes us money?']) assert.deepEqual(wholeRequest(question), { job: 'FAULTS_AND_DEBTS' }, question);
  const b = business(), ask = (question, who = person(), broken) => wholeReply(database(b.tables, broken), who, wholeRequest(question), NOW);
  assert.match((await ask('Mary Phiri told me the inverter is fixed now. Is everything done for her?')).inference.summary, /^Not yet\. Mary Phiri still has 2 open records\.$/);
  // The alert names only the site and the unit; it is still hers. Someone who owes nothing, or has no problem, is not listed.
  const quiet = mine({ name: 'Peter Zulu' }); b.tables.customers.push(quiet); b.tables.collection_obligations.push({ ...b.owed, id: id(), customer_id: quiet.id });
  const both = await ask('Which customers have a problem and also owe us money?');
  assert.equal(both.inference.summary, '1 customer has an open problem and also owes you money.');
  assert.match(both.inference.rationale, /^1\. Mary Phiri: owes ZMW 9,000, overdue\. Waiting on “No power at night” and 1 more\./); assert.doesNotMatch(both.inference.rationale, /Peter|Someone else/);
  assert.equal((await ask('Which customers have a problem and also owe us money?', person(), ['monitoring_alerts'])).inference.summary, 'I couldn’t check the records just now.');
  assert.match((await ask('Which customers have a problem and also owe us money?', person(['customer.read']))).inference.summary, /^I can’t compare/);
  b.kase.status = 'RESOLVED'; b.alert.status = 'RESOLVED';
  assert.equal((await ask('Which customers have a problem and also owe us money?')).inference.summary, 'No customer has both an open problem and money owed.');
  assert.match((await ask('Who is the best technician?')).inference.summary, /^I can’t say\./);
});

test('a late payment names who owes what, and is never counted again as money still to come', async () => {
  const b = business(), ask = () => wholeReply(database(b.tables), person(), { job: 'AREA', area: 'COLLECTIONS' }, NOW), debt = (due, extra = {}) => ({ ...b.owed, id: id(), due_at: due, ...extra });
  b.tables.collection_obligations.push(debt('2026-12-22T00:00:00Z', { amount_due: 500, amount_allocated: 300 }));
  const few = (await ask()).inference;
  assert.match(few.rationale, /Mary Phiri owes ZMW 200\. Send the customer a reminder\./); assert.doesNotMatch(few.rationale, /A customer payment is late|still to come|in all|not due yet/);
  b.tables.collection_obligations.push(debt('2027-02-01T00:00:00Z'), ...['23', '24', '25'].map(day => debt('2026-12-' + day + 'T00:00:00Z')));
  assert.match((await ask()).inference.rationale, /Also there: 5 overdue payments in all, 1 payment not due yet\./);
});

test('a question about any work area is understood, and every step in every area has one plain meaning', () => {
  for (const [words, area] of Object.entries({ Customers: 'CUSTOMER_MANAGEMENT', 'site inspections': 'SITE_MANAGEMENT', installations: 'INSTALLATION', commissioning: 'COMMISSIONING', warranty: 'WARRANTY', maintenance: 'MAINTENANCE', visits: 'FIELD_SERVICE', 'payment reconciliation': 'PAYMENT_RECONCILIATION',
    'payment follow-ups': 'COLLECTIONS', 'customer support': 'CUSTOMER_SUPPORT', 'remote service': 'REMOTE_SERVICE', monitoring: 'MONITORING', contracts: 'CONTRACT_MANAGEMENT', reports: 'PORTFOLIO_REPORTING', stock: 'STOCK', PAYGo: 'PAYGO', sales: 'SALES', 'the business': 'ALL', 'all work areas': 'ALL' }))
    for (const question of ['What is happening in ' + words + '?', 'What needs doing in ' + words + '?', 'Is anything stuck in ' + words, 'Ellie, give me an update on ' + words + ' please', 'Take me through ' + words]) assert.deepEqual(wholeRequest(question), { job: 'AREA', area }, question);
  for (const words of ['service visits', 'site visits', 'technician visits', 'repair jobs', 'service jobs', 'call-outs']) assert.equal(areaQuestion('What is happening with ' + words), 'FIELD_SERVICE', words);
  for (const question of ['What is happening with Mary Phiri?', 'How is Mary Phiri?', 'What is happening in the news?', 'How is the weather?']) assert.equal(areaQuestion(question), null, question);
  for (const question of ['Which invoices are overdue?', 'What purchase orders are late?', 'What is on order?']) assert.notEqual(wholeRequest(question)?.job, businessQuestion(question) ? 'AREA' : undefined, question);
  assert.deepEqual(wholeRequest('What is happening with Mary Phiri?'), { job: 'STORY', about: 'Mary Phiri' });
  // A step added to an area without a meaning here would leave Ellie guessing, so this fails first.
  for (const [area, statuses] of Object.entries(STATUSES)) { if (area === 'COLLECTIONS') continue; assert.deepEqual(Object.keys(AREA_STEPS[area]).sort(), [...statuses].sort(), area); for (const status of statuses) assert.ok(stepOf(area, { status }, NOW).text.length > 4, area + ' ' + status); }
  assert.match(stepOf('WARRANTY', { status: 'SOMETHING_NEW' }, NOW).text, /I don’t recognise its step \(something new\), so open it and check/);
});

test('each work area says what is late, stopped or waiting, and what the same customer needs elsewhere', async () => {
  const b = business(), step = (area, row) => { const { move, text } = stepOf(area, row, NOW); return move + ': ' + text; };
  assert.equal(step('FIELD_SERVICE', { status: 'DISPATCHED', scheduled_start: '2027-01-01T08:00:00Z' }), 'LATE: The time has passed and nobody has recorded arriving.');
  assert.equal(step('FIELD_SERVICE', { status: 'ACCEPTED', scheduled_start: '2027-01-04T08:00:00Z' }), 'WAITING: The technician accepted it and has not left yet. It is set for 4 Jan.');
  assert.equal(step('CUSTOMER_SUPPORT', { status: 'WAITING_CUSTOMER' }), 'WAITING: Waiting for the customer to answer.');
  assert.equal(step('PAYMENT_RECONCILIATION', { status: 'MATCHED', collection_obligation_id: 'x', collection_allocation_id: null }), 'DO: The money was found but not taken off what the customer owes.');
  assert.equal(step('PAYMENT_RECONCILIATION', { status: 'RESOLVED', service_delivery_status: 'FAILED' }), 'STOPPED: The money arrived but the customer did not get their token or credit.');
  assert.equal(step('CONTRACT_MANAGEMENT', { status: 'ACTIVE', effective_to: '2026-12-31' }), 'LATE: It ended on 31 Dec but is still marked active. Renew it or close it.');
  assert.match(step('CONTRACT_MANAGEMENT', { status: 'ACTIVE', obligations: [{ id: 'a', title: 'Yearly check', status: 'OPEN', dueAt: '2026-12-20' }, { id: 'b', title: 'Done one', status: 'COMPLETED', dueAt: '2026-12-01' }] }), /^LATE: “Yearly check” was promised by 20 Dec and is not done\.$/);
  const contract = mine({ title: 'Power supply', status: 'ACTIVE', customer_id: b.mary.id });
  Object.assign(b.tables, { contracts: [contract, { ...contract, id: id(), organization_id: other }], contract_payment_terms: [mine({ contract_id: contract.id, title: 'December', amount_due: 750, currency: 'ZMW', due_at: '2026-12-01', status: 'AGREED' })],
    site_inspections: [mine({ title: 'Roof', status: 'ISSUES_FOUND', site_id: b.site.id })], payment_reconciliation_cases: [mine({ title: 'Airtel MM-7', status: 'UNMATCHED', customer_id: b.mary.id })], customer_relationship_operations: [mine({ title: 'Ring back', status: 'OPEN', due_at: '2026-12-20', customer_id: b.mary.id })] });
  const who = (permissions = everything) => person(permissions, ORGANIZATION_CAPABILITY_KEYS), ask = async (area, caller = who(), broken) => { const { inference } = await wholeReply(database(b.tables, broken), caller, { job: 'AREA', area }, NOW); return inference.summary + '\n' + inference.rationale; };
  assert.match(await ask('CONTRACT_MANAGEMENT'), /^Contracts, 1 open: 1 late\.\n1\. “Power supply” for Mary Phiri: “December”, ZMW 750, was due 1 Dec and has not been billed\.\n\nThe same customers elsewhere\n- Mary Phiri: /);
  assert.match(await ask('SITE_MANAGEMENT'), /1 stopped[\s\S]*Problems were found\. Fix them, then inspect again\. Nobody is responsible for it yet\./);
  const next = (await story(b, who())).next.map(item => item.text).join('\n');
  for (const pattern of [/“Roof”: Problems were found/, /“December”, ZMW 750, was due 1 Dec under their contract and has not been billed/, /“Airtel MM-7”: No matching money was found/, /“Ring back”: It was due 20 Dec\. Contact the customer/]) assert.match(next, pattern);
  // Off, not allowed and unreadable are three different answers, and none of them sounds like "nothing to do".
  assert.match((await wholeReply(database(b.tables), person(), { job: 'AREA', area: 'CONTRACT_MANAGEMENT' }, NOW)).inference.summary, /not turned on/);
  assert.match(await ask('PAYMENT_RECONCILIATION', who(everything.filter(item => item !== 'payments.manage'))), /^Your role can’t open Payment reconciliation/);
  assert.match(await ask('CONTRACT_MANAGEMENT', who(), ['contracts']), /^I couldn’t check Contracts just now/);
  assert.match(await ask('ALL', who([...everything, 'work.read']), ['contracts']), /^I checked 16 of 17 work areas[\s\S]*I couldn’t check: Contracts\./);
  assert.match(await ask('REMOTE_SERVICE'), /^Remote service: nothing is open/);
  assert.match(await ask('ALL'), /Nothing for you to act on, though a colleague may have work there: Stock \(1 order on the way\)/); assert.match(await ask('STOCK'), /^Stock: nothing for you to act on now\.[\s\S]*can’t act on everything in Stock/);
});

test('a technician hears only about the visits given to them, in an area answer and in a customer answer', async () => {
  const b = business(), tech = person(['site.read', 'customer.read', 'asset.read', 'work.execute'], ORGANIZATION_CAPABILITY_KEYS), visit = (title, assigned_to) => mine({ title, status: 'DISPATCHED', customer_id: b.mary.id, site_id: b.site.id, assigned_to, scheduled_start: '2027-01-05T08:00:00Z' });
  b.tables.field_service_orders = [visit('My visit', tech.actorId), visit('Somebody else’s visit', id())];
  for (const request of [{ job: 'AREA', area: 'FIELD_SERVICE' }, { job: 'AREA', area: 'ALL' }, { job: 'STORY', about: 'Mary Phiri' }, { job: 'DONE', about: 'Mary Phiri', asked: 'ALL' }]) {
    const { inference } = await wholeReply(database(b.tables), tech, request, NOW), text = inference.summary + inference.rationale;
    assert.doesNotMatch(text, /Somebody else/, request.job); assert.doesNotMatch(text, /no visit booked/, request.job);
  }
  assert.match((await wholeReply(database(b.tables), tech, { job: 'AREA', area: 'FIELD_SERVICE' }, NOW)).inference.rationale, /My visit[\s\S]*only the visits given to you/);
});
