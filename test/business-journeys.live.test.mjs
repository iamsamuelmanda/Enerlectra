import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { businessJourney } from './support/business-journey.mjs';
import { ellieServer } from './support/ellie-server.mjs';
import { OPERATING_MODEL_BLUEPRINTS, defaultCapabilitiesForModels } from '../client/src/lib/operating-model-blueprints.ts';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';

// Whole business journeys through the same API the screens use, on a throwaway database. At each step Home must say
// what is outstanding, Ellie must say the same, and both must stop once the records show it is done.
const skip = process.env.REQUIRE_LIVE_INTEGRATION !== 'true';
let server; before(async () => { if (!skip) server = await ellieServer(); }); after(() => server?.stop());
const evidence = [{ type: 'SERVICE_RECORD', reference: 'CI' }], WAITING = 'What needs my attention today?';
const INSTALLER = ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'SALES', 'STOCK', 'INSTALLATION', 'COMMISSIONING', 'WARRANTY', 'MAINTENANCE', 'FIELD_SERVICE', 'CUSTOMER_SUPPORT', 'COLLECTIONS'];
const DISTRIBUTOR = ['CUSTOMER_MANAGEMENT', 'STOCK', 'SALES', 'COLLECTIONS', 'WARRANTY', 'CUSTOMER_SUPPORT', 'PAYMENT_RECONCILIATION'];

/** A new person writes in. The message is made up, but it lands where a real one does, and the team answers it from there. */
async function enquiry(j, name) {
  const { admin, ok, org, id, call, owner, sees, silent } = j, now = new Date().toISOString();
  const contact = (await ok(admin.from('communication_contacts').insert({ organization_id: org, channel: 'WHATSAPP', external_contact_id: 'ci-' + id(), display_name: name, verification_status: 'UNMATCHED' }).select('id').single())).id;
  await ok(admin.from('communication_messages').insert({ organization_id: org, contact_id: contact, channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'TEXT', text_body: 'How much is a 5 kW system?', occurred_at: now }));
  await sees('New enquiry on WhatsApp');
  await call(owner, '/communications/contacts/' + contact + '/prospect', 'POST', { name });
  const make = () => call(owner, '/communications/contacts/' + contact + '/make-customer', 'POST', {});
  const { customerId } = await make(); assert.equal((await make()).customerId, customerId, 'the same person is never saved twice');
  await silent('New enquiry on WhatsApp');
  return { id: customerId };
}

/** Buying, selling and being paid work the same way in every business. */
function tools(j) {
  const { call, owner, id, ok, admin } = j;
  return {
    async product(name, sku, extra = {}) { return (await call(owner, '/stock/products', 'POST', { sku, name, category: 'EQUIPMENT', tracksSerials: true, salePrice: 9000, ...extra })).product; },
    async store() { return (await call(owner, '/stock/locations', 'POST', { name: 'Store' })).location; },
    async buy(supplier, product, quantity, unitCost) {
      const po = id(); await call(owner, '/stock/purchase-orders', 'POST', { id: po, supplierId: supplier.id, currency: 'ZMW', lines: [{ productId: product.id, quantity, unitCost }] });
      await call(owner, '/stock/purchase-orders/' + po + '/status', 'POST', { status: 'ORDERED' }); return po;
    },
    async receive(po, store, serialNumbers) {
      const receipt = { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: serialNumbers.length, serialNumbers }] };
      await call(owner, '/stock/purchase-orders/' + po + '/receipts', 'POST', receipt);
      await call(owner, '/stock/purchase-orders/' + po + '/receipts', 'POST', receipt); // a repeated tap must not count twice
    },
    async supplier(name) { return (await call(owner, '/resources/parties', 'POST', { partyKind: 'ORGANIZATION', displayName: name })).party; },
    async held(product) { return (await ok(admin.from('stock_levels').select('quantity').eq('product_id', product.id))).reduce((sum, row) => sum + Number(row.quantity), 0); },
    invoice: async invoiceId => (await call(owner, '/sales/invoices/' + invoiceId)).invoice,
    async pay(invoiceId, amount, reference, expected) {
      const obligation = (await call(owner, '/sales/invoices/' + invoiceId)).invoice.collection_obligation_id;
      const { attempt } = await call(owner, '/collections/obligations/' + obligation + '/attempts', 'POST', { amountRequested: amount, channel: 'BANK_TRANSFER', idempotencyKey: id() });
      return call(owner, '/collections/obligations/' + obligation + '/confirm-payment', 'POST', { attemptId: attempt.id, paymentReference: reference, amount, currency: 'ZMW', confirmedAt: new Date().toISOString() }, expected);
    },
  };
}
async function visit(j, area, record, siteId, purpose, end) {
  const { call, owner, id, ok, admin } = j, base = '/capability-operations/', visitId = id();
  await call(owner, base + 'service-cases/' + area + '/' + record + '/visits', 'POST', { id: visitId, purpose, siteId, assignedTo: j.ownerActor, scheduledStart: new Date(Date.now() + 36e5).toISOString(), scheduledEnd: new Date(Date.now() + 72e5).toISOString() });
  const booked = (await ok(admin.from('service_case_field_visits').select('field_service_order_id').eq('source_record_id', record).order('created_at', { ascending: false }).limit(1)))[0].field_service_order_id;
  for (const status of ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', ...(end === 'FAILED' ? ['FAILED'] : [])])
    await call(owner, base + 'FIELD_SERVICE/records/' + booked + '/outcome', 'PATCH', { status, outcome: 'CI ' + status, evidence });
  if (end === 'FAILED') return booked;
  const report = id(), reports = base + 'field-service/' + booked + '/reports';
  await call(owner, reports, 'POST', { id: report, workSummary: 'Replaced the unit and tested it.', materialsDisposition: 'NONE_USED', materials: [], acknowledgement: { status: 'UNAVAILABLE', personName: null, note: 'Customer was away.', reference: null }, evidence: [{ type: 'VISIT_EVIDENCE', reference: 'photo' }], correctionReason: null });
  await call(owner, reports + '/complete', 'POST', { reportId: report });
  return booked;
}

test('installer: enquiry to quote, short stock, supplier, installation, failed check, sign-off, payment, failed visit and warranty swap', { skip }, async () => {
  const j = await businessJourney('Installer journey', INSTALLER, server.origin), { call, owner, id, sees, silent, ask, ok, admin, org } = j, t = tools(j);
  try {
    const customer = await enquiry(j, 'Mary Phiri');
    const { site } = await call(owner, '/resources/sites', 'POST', { name: 'Mary’s house', customerId: customer.id });
    const store = await t.store(), supplier = await t.supplier('Lusaka Solar Supplies'), inverter = await t.product('5 kW inverter', 'INV5');
    await t.receive(await t.buy(supplier, inverter, 1, 7000), store, ['S1']);

    // Quote, sent twice by an impatient customer, then invoiced once.
    const quote = id();
    await call(owner, '/sales/quotes', 'POST', { id: quote, customerId: customer.id, siteId: site.id, currency: 'ZMW', lines: [{ productId: inverter.id, description: '5 kW inverter', quantity: 2, unitPrice: 9000 }, { description: 'Labour', quantity: 1, unitPrice: 1500 }] });
    await call(owner, '/sales/quotes/' + quote + '/status', 'POST', { status: 'SENT' });
    const { review, token } = await call(owner, '/sales/quotes/' + quote + '/customer-review', 'POST', { expectedVersion: (await call(owner, '/sales/quotes/' + quote)).quote.updated_at });
    for (let tap = 0; tap < 2; tap++) await call(null, '/public/quote-review/decide', 'POST', { token, decision: 'APPROVED', name: 'Mary' });
    await sees('Raise the invoice.');
    const finalize = () => call(owner, '/sales/quotes/' + quote + '/customer-review/' + review.id + '/finalize', 'POST', {});
    const { invoice } = await finalize(); assert.equal((await finalize()).invoice.id, invoice.id, 'one approval, one invoice');
    await silent('Raise the invoice.');

    // Two were sold and one is here. Ellie says so before anyone drives to the site.
    await sees('Not enough 5 kW inverter for what is sold — 1 short.');
    const { installationId } = await call(owner, '/sales/quotes/' + quote + '/installation-handoff', 'POST', { expectedVersion: (await call(owner, '/sales/quotes/' + quote)).quote.updated_at, siteId: site.id, installationId: null, lineNumbers: [1] });
    await sees('Not all the equipment is in stock yet.'); await silent('goods to hand over');
    const fit = '/stock/installations/' + installationId + '/quote-equipment';
    assert.equal((await call(owner, fit, 'POST', { locationId: store.id, serials: { 1: ['S1', 'S2'] } }, 409)).code, 'STOCK_NOT_ENOUGH');
    assert.equal(await t.held(inverter), 1, 'a refused installation changes nothing');

    // Ellie prepares the order from Home, a colleague approves it, and she follows it to the end.
    const drafts = async () => (await ok(admin.from('purchase_orders').select('id').eq('organization_id', org).eq('status', 'DRAFT'))).length;
    const prepared = await ask('Order more inverters');
    assert.match(prepared.inference.rationale, /1 is left, and 2 are sold but not handed over/);
    assert.equal(prepared.actionProposals[0].target.quantity, 1);
    const outcome = await j.approveAndRun(prepared.actionProposals[0], drafts);
    assert.equal((await outcome()).outcome.state, 'WAITING', 'a saved draft is not a delivery');
    const order = (await ok(admin.from('purchase_orders').select('id').eq('organization_id', org).eq('status', 'DRAFT').single())).id;
    await call(owner, '/stock/purchase-orders/' + order + '/status', 'POST', { status: 'ORDERED' });
    await silent('Not enough 5 kW inverter');
    await t.receive(order, store, ['S2']); assert.equal(await t.held(inverter), 2);
    await sees('The equipment is in stock. Fit it and record the serial numbers.');

    // Install, step by step.
    await call(owner, fit, 'POST', { locationId: store.id, serials: { 1: ['S1', 'S2'] } });
    assert.equal(await t.held(inverter), 0); await sees('The equipment is fitted.'); await silent('Not enough');
    const work = '/capability-operations/installation/' + installationId;
    for (const status of ['PLANNED', 'IN_PROGRESS']) await call(owner, '/capability-operations/INSTALLATION/records/' + installationId + '/outcome', 'PATCH', { status, outcome: 'CI', evidence });
    const { step } = await call(owner, work + '/steps', 'POST', { title: 'Mount and wire the inverters' });
    await sees('Finish the installation steps, then record the handover.');
    await call(owner, work + '/handover', 'POST', { acceptedBy: 'Mary Phiri', evidence }, 409);
    for (const status of ['IN_PROGRESS', 'COMPLETED']) await call(owner, work + '/steps/' + step.id, 'PATCH', { status, outcome: 'Done', evidence });
    await sees('Every step is done. Record the handover.');
    await call(owner, work + '/handover', 'POST', { acceptedBy: 'Mary Phiri', evidence });
    const next = await sees('Installed. Start the safety checks.');
    assert.equal(next.href, '/workspace/capabilities/COMMISSIONING?start=1&siteId=' + site.id + '&installationOrderId=' + installationId);

    // A failed safety check cannot be skipped: fix, test again, and somebody else signs off.
    const run = (await call(owner, '/capability-operations/COMMISSIONING/records', 'POST', { title: 'Mary’s safety checks', siteId: site.id, installationOrderId: installationId })).record.id;
    await silent('Installed. Start the safety checks.');
    const move = status => call(owner, '/capability-operations/COMMISSIONING/records/' + run + '/outcome', 'PATCH', { status, outcome: 'CI', evidence });
    const check = result => call(owner, '/capability-operations/commissioning/' + run + '/tests', 'POST', { testCode: 'INSULATION', testName: 'Insulation', isRequired: true, result, evidence, finalize: true });
    const sign = (who, expected) => call(who, '/capability-operations/commissioning/' + run + '/acceptance', 'POST', { acceptanceStatement: 'Reviewed', evidence }, expected);
    await move('IN_PROGRESS'); await check('FAIL'); await sees('A safety check failed. Fix the problem, then test again.');
    assert.match((await ask(WAITING)).inference.rationale, /A safety check failed/);
    await sign(j.approver, 409);
    await move('REQUIRES_RETEST'); await sees('Test again and record the result.'); await move('IN_PROGRESS'); await check('PASS');
    await sees('You ran them, so someone else signs off'); await sees('Review the results and sign off.', j.approver); await silent('signs off', j.colleague);
    await sign(owner, 409); await sign(j.approver, 200); await silent('Every check passed.', j.approver);

    // Cover and servicing start from the sign-off.
    const units = await ok(admin.from('assets').select('id,serial_number').eq('organization_id', org).order('serial_number')); assert.deepEqual(units.map(unit => unit.serial_number), ['S1', 'S2']);
    const from = new Date(Date.now() - 864e5).toISOString().slice(0, 10), to = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
    const { coverage } = await call(owner, '/capability-operations/warranty/coverages', 'POST', { assetId: units[0].id, policyReference: 'W-1', coverageType: 'Parts', startsOn: from, endsOn: to, evidenceReference: 'Certificate' });
    await call(owner, '/capability-operations/warranty/coverages', 'POST', { assetId: units[0].id, policyReference: 'W-0', coverageType: 'Parts', startsOn: '2020-01-01', endsOn: '2020-12-31', evidenceReference: 'Old certificate' });
    const plan = (await call(owner, '/capability-operations/MAINTENANCE/records', 'POST', { title: 'Yearly service', siteId: site.id, maintenanceType: 'PREVENTIVE', recurrence: { intervalDays: 365 }, dueAt: new Date(Date.now() - 864e5).toISOString() })).record.id;
    await call(owner, '/capability-operations/MAINTENANCE/records/' + plan + '/outcome', 'PATCH', { status: 'ACTIVE', outcome: 'CI', evidence });
    await sees('Servicing is overdue. Schedule the job.');
    const unitDue = new Date(Date.now() + 90 * 864e5).toISOString();
    const forUnit = async (title, statuses) => {
      const planId = (await call(owner, '/capability-operations/MAINTENANCE/records', 'POST', { title, siteId: site.id, assetId: units[0].id, maintenanceType: 'PREVENTIVE', recurrence: { intervalDays: 90 }, dueAt: unitDue })).record.id;
      for (const status of statuses) await call(owner, '/capability-operations/MAINTENANCE/records/' + planId + '/outcome', 'PATCH', { status, outcome: 'CI', evidence });
      return planId;
    };
    const unitPlan = await forUnit('Inverter service', ['ACTIVE']), endedPlan = await forUnit('First-month check', ['ACTIVE', 'COMPLETED']);

    // Paid in parts; the same bank reference counts once.
    await t.pay(invoice.id, 10000, 'BANK-1'); await t.pay(invoice.id, 500, 'BANK-1', 409);
    let state = await t.invoice(invoice.id); assert.deepEqual([state.paymentStatus, Number(state.paid)], ['PART_PAID', 10000]);
    await t.pay(invoice.id, Number(state.outstanding), 'BANK-2'); state = await t.invoice(invoice.id); assert.deepEqual([state.paymentStatus, Number(state.outstanding)], ['PAID', 0]);

    // A year later: a claim, a visit that fails, a second one that works, and a swap from stock.
    const claim = (await call(owner, '/capability-operations/WARRANTY/records', 'POST', { title: 'Inverter dead', customerId: customer.id, siteId: site.id, assetId: units[0].id, defectDescription: 'No output' })).record.id;
    await call(owner, '/capability-operations/WARRANTY/records/' + claim, 'PATCH', { ownerId: j.ownerActor });
    await call(owner, '/capability-operations/WARRANTY/records/' + claim + '/outcome', 'PATCH', { status: 'UNDER_REVIEW', outcome: 'CI', evidence });
    await visit(j, 'WARRANTY', claim, site.id, 'Look at the inverter', 'FAILED'); await sees('The site visit did not finish. Arrange another visit');
    await call(owner, '/capability-operations/warranty/records/' + claim + '/decision', 'POST', { decision: 'APPROVED', coverageId: coverage.id, note: 'Covered', evidenceReference: 'Photo' });
    const swap = { id: id(), productId: inverter.id, faultySerial: 'S1', replacementSerial: 'S3', fromLocationId: store.id, returnLocationId: store.id, warrantyClaimId: claim };
    await call(owner, '/stock/swaps', 'POST', swap, 409); // nothing to swap with yet
    await t.receive(await t.buy(supplier, inverter, 1, 7000), store, ['S3']);
    const swapped = await call(owner, '/stock/swaps', 'POST', swap); assert.deepEqual(await call(owner, '/stock/swaps', 'POST', swap), swapped, 'a repeated swap moves nothing more');

    // The replacement takes over what is left of the cover and the servicing; the removed unit keeps its history only.
    const covers = (await call(owner, '/capability-operations/warranty/coverages')).coverages, coverOf = assetId => covers.filter(row => row.asset_id === assetId);
    assert.deepEqual(coverOf(swapped.result.replacementAssetId).map(row => [row.policy_reference, row.starts_on, row.ends_on, row.status, row.evidence_reference]), [['W-1', from, to, 'ACTIVE', 'Certificate (carried over from S1)']]);
    assert.deepEqual(coverOf(units[0].id).map(row => [row.policy_reference, row.status, row.asset.replaced_by]), ['W-0', 'W-1'].map(policy => [policy, 'ACTIVE', swapped.result.replacementAssetId]), 'the old records stay, and a policy that already ended is not carried over');
    const plans = await ok(admin.from('maintenance_plans').select('id,asset_id,status,due_at').eq('organization_id', org).in('id', [unitPlan, endedPlan]));
    const planOf = planId => plans.find(row => row.id === planId);
    assert.deepEqual([planOf(unitPlan).asset_id, planOf(unitPlan).status, new Date(planOf(unitPlan).due_at).toISOString()], [swapped.result.replacementAssetId, 'ACTIVE', unitDue]);
    assert.equal(planOf(endedPlan).asset_id, units[0].id, 'finished servicing stays with the unit it was done on');
    // A second claim, on the unit the customer has now, is covered.
    const again = (await call(owner, '/capability-operations/WARRANTY/records', 'POST', { title: 'Replacement dead', customerId: customer.id, siteId: site.id, assetId: swapped.result.replacementAssetId, defectDescription: 'No output' })).record.id;
    await call(owner, '/capability-operations/WARRANTY/records/' + again + '/outcome', 'PATCH', { status: 'UNDER_REVIEW', outcome: 'CI', evidence });
    await call(owner, '/capability-operations/warranty/records/' + again + '/decision', 'POST', { decision: 'APPROVED', coverageId: coverOf(swapped.result.replacementAssetId)[0].id, note: 'Covered', evidenceReference: 'Photo' });
    for (const status of ['IN_REPAIR', 'RESOLVED', 'CLOSED']) await call(owner, '/capability-operations/WARRANTY/records/' + again + '/outcome', 'PATCH', { status, outcome: 'Reset', evidence });
    await visit(j, 'WARRANTY', claim, site.id, 'Fit the replacement', 'DONE'); await sees('Review the visit report and record the claim outcome.');
    for (const status of ['RESOLVED', 'CLOSED']) await call(owner, '/capability-operations/WARRANTY/records/' + claim + '/outcome', 'PATCH', { status, outcome: 'Replaced', evidence });
    await silent('Inverter dead');
    assert.deepEqual((await ok(admin.from('stock_units').select('serial_number,status').eq('organization_id', org).order('serial_number'))).map(unit => unit.serial_number + ' ' + unit.status), ['S1 FAULTY', 'S2 INSTALLED', 'S3 INSTALLED']);
  } finally { await j.finish(); }
});

test('distributor: oversold stock, part delivery, supplier order, part payment, return, refund and an over-the-counter warranty swap', { skip }, async () => {
  const j = await businessJourney('Distributor journey', DISTRIBUTOR, server.origin), { call, owner, id, sees, silent, ask, ok, admin, org } = j, t = tools(j);
  try {
    const customer = await enquiry(j, 'Kabwe Electrical');
    const store = await t.store(), supplier = await t.supplier('Battery Imports'), battery = await t.product('10 kWh battery', 'BAT10', { reorderLevel: 2 });
    await t.receive(await t.buy(supplier, battery, 3, 20000), store, ['B1', 'B2', 'B3']);
    const invoice = { id: id(), customerId: customer.id, currency: 'ZMW', lines: [{ productId: battery.id, description: '10 kWh battery', quantity: 5, unitPrice: 30000 }] };
    for (let tap = 0; tap < 2; tap++) await call(owner, '/sales/invoices', 'POST', invoice);
    assert.equal((await ok(admin.from('invoices').select('id').eq('organization_id', org))).length, 1);
    await sees('Not enough 10 kWh battery for what is sold — 2 short.'); await sees('goods to hand over');
    assert.match((await ask('How many batteries do we have?')).inference.rationale, /5 are sold and not handed over, so you are 2 short/);

    // Part delivery. More than is on the shelf is refused; a repeated tap counts once.
    const deliver = (lines, expected) => call(owner, '/sales/invoices/' + invoice.id + '/deliveries', 'POST', lines, expected);
    assert.equal((await deliver({ id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 5, serialNumbers: ['B1', 'B2', 'B3', 'B4', 'B5'] }] }, 409)).code, 'STOCK_NOT_ENOUGH');
    const first = { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 3, serialNumbers: ['B1', 'B2', 'B3'] }] }; await deliver(first); await deliver(first);
    assert.equal(await t.held(battery), 0); await silent('goods to hand over'); await sees('2 short.');

    // Ellie's order covers the two still owed and refills the shelf.
    const prepared = await ask('Order more batteries'); assert.equal(prepared.actionProposals[0].target.quantity, 6);
    const drafts = async () => (await ok(admin.from('purchase_orders').select('id').eq('organization_id', org).eq('status', 'DRAFT'))).length;
    const outcome = await j.approveAndRun(prepared.actionProposals[0], drafts);
    const order = (await ok(admin.from('purchase_orders').select('id').eq('organization_id', org).eq('status', 'DRAFT').single())).id;
    await call(owner, '/stock/purchase-orders/' + order + '/status', 'POST', { status: 'ORDERED' });
    await t.receive(order, store, ['B4']); assert.match((await outcome()).outcome.summary, /Part of .* has arrived/); await sees('goods to hand over');
    await call(owner, '/stock/purchase-orders/' + order + '/receipts', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 5, serialNumbers: ['B5', 'B6', 'B7', 'B8', 'B9'] }] });
    assert.equal((await outcome()).outcome.state, 'RESOLVED');
    // She learns how long this supplier takes. The person who asked for the order also recorded the delivery, so the result waits for someone else's record.
    const learned = async key => { await ok(admin.rpc('ellie_learn_organization', { p_organization_id: org })); return (await ok(admin.from('intelligence_memories').select('statement').eq('organization_id', org).eq('status', 'ACTIVE').eq('scope_key', key)))[0]?.statement; };
    assert.equal(await learned('supplier-delivery:' + supplier.id), 'Battery Imports usually delivers within a day (2 orders in the last year).');
    assert.equal(await learned('action-result:' + prepared.actionProposals[0].actionId), undefined);
    assert.match((await ask('Order more batteries')).inference.rationale, /Battery Imports supplied it last time\. Battery Imports usually delivers within a day/);
    await deliver({ id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 2, serialNumbers: ['B4', 'B5'] }] });
    await silent('goods to hand over'); await silent('10 kWh battery');

    // Money: part paid, a repeated reference, more than is owed, then settled.
    await t.pay(invoice.id, 100000, 'BANK-1'); await t.pay(invoice.id, 100, 'BANK-1', 409);
    for (const typed of ['bank-1', ' Bank-1 ', 'BANK -1']) assert.equal((await t.pay(invoice.id, 100, typed, 409)).code, 'COLLECTION_PAYMENT_REFERENCE_CONFLICT', 'the same reference typed another way is the same money');
    await assert.rejects(t.pay(invoice.id, 60000, 'BANK-2'), /EXCEEDS_BALANCE/);
    await t.pay(invoice.id, 50000, 'BANK-3'); assert.equal((await t.invoice(invoice.id)).paymentStatus, 'PAID');

    // A return after paying in full: the money is owed back until someone records it.
    const note = id();
    await call(owner, '/sales/invoices/' + invoice.id + '/credit-notes', 'POST', { id: note, reason: 'Arrived damaged', condition: 'FAULTY', restockLocationId: store.id, lines: [{ lineNumber: 1, quantity: 1, serialNumbers: ['B5'] }] });
    await sees('A refund is due on invoice'); assert.match((await ask(WAITING)).inference.rationale, /A refund is due/);
    assert.equal(await t.held(battery), 4, 'a faulty return is not for sale');
    await call(owner, '/sales/credit-notes/' + note + '/refund', 'POST', { reference: 'RF-1' }); await silent('refund');

    // A warranty swap for a customer with no site: one step, one claim, no invented equipment record.
    const claim = (await call(owner, '/capability-operations/WARRANTY/records', 'POST', { title: 'Battery B1 dead', customerId: customer.id, defectDescription: 'No charge' })).record.id;
    await sees('Nobody has this yet. Give it to someone.');
    const swap = { id: id(), productId: battery.id, faultySerial: 'B1', replacementSerial: 'B6', fromLocationId: store.id, returnLocationId: store.id, warrantyClaimId: claim };
    await call(owner, '/stock/swaps', 'POST', { ...swap, id: id(), faultySerial: 'B7' }, 409); // still on the shelf, so nobody returned it
    const done = await call(owner, '/stock/swaps', 'POST', swap); assert.deepEqual(await call(owner, '/stock/swaps', 'POST', swap), done);
    const status = Object.fromEntries((await ok(admin.from('stock_units').select('serial_number,status').eq('organization_id', org))).map(unit => [unit.serial_number, unit.status]));
    assert.deepEqual([status.B1, status.B5, status.B6, status.B7], ['FAULTY', 'FAULTY', 'ISSUED', 'IN_STOCK']); assert.equal(await t.held(battery), 3);
    assert.equal((await ok(admin.from('assets').select('id').eq('organization_id', org))).length, 0);
  } finally { await j.finish(); }
});

test('a supplier is found however many contacts the business has', { skip }, async () => {
  const j = await businessJourney('Many contacts', DISTRIBUTOR, server.origin), { call, owner, ok, admin, org } = j;
  try {
    const { party } = await call(owner, '/resources/parties', 'POST', { partyKind: 'ORGANIZATION', displayName: 'Zambezi Solar Wholesale' });
    await call(owner, '/resources/parties/' + party.id + '/relationships', 'POST', { relationshipType: 'SUPPLIER' });
    await ok(admin.from('parties').insert(Array.from({ length: 101 }, (_, n) => ({ organization_id: org, party_kind: 'PERSON', display_name: 'Contact ' + String(n).padStart(3, '0') }))));
    assert.ok(!(await call(owner, '/resources/parties')).parties.some(row => row.id === party.id), 'the plain list stops at 100 names');
    const { parties } = await call(owner, '/resources/parties?role=SUPPLIER');
    assert.deepEqual(parties.map(row => row.id), [party.id]); assert.equal(parties[0].relationships[0].type.key, 'SUPPLIER');
    await call(owner, '/resources/parties?role=SUPPLIER&group=Priority', 'GET', undefined, 400);
  } finally { await j.finish(); }
});

test('six models in one business: one customer, one unit, one shelf and one payment record, whichever work area is used', { skip }, async () => {
  const models = OPERATING_MODEL_BLUEPRINTS.map(model => model.key), areas = defaultCapabilitiesForModels(models, ORGANIZATION_CAPABILITY_KEYS);
  assert.equal(models.length, 6); assert.equal(new Set(areas).size, areas.length, 'shared work areas appear once');
  const j = await businessJourney('All six models', areas, server.origin), { call, owner, id, sees, silent, ask, ok, admin, org } = j, t = tools(j), base = '/capability-operations/';
  const rows = async (table, columns = 'id') => ok(admin.from(table).select(columns).eq('organization_id', org));
  try {
    const { customer } = await call(owner, '/resources/customers', 'POST', { name: 'Chisamba Farm', phone: '0970000033' });
    const { site } = await call(owner, '/resources/sites', 'POST', { name: 'Chisamba', customerId: customer.id });
    const store = await t.store(), supplier = await t.supplier('Solar Supplies'), kit = await t.product('Home kit', 'KIT1');
    await t.receive(await t.buy(supplier, kit, 3, 1000), store, ['K1', 'K2', 'K3']);

    // Pay-as-you-go: the unit leaves the same shelf and becomes the same equipment record.
    await call(owner, '/stock/movements', 'POST', { id: id(), productId: kit.id, movementType: 'ISSUE', quantity: 1, fromLocationId: store.id, serialNumbers: ['K1'], installAtSiteId: site.id, referenceType: 'CUSTOMER', referenceId: customer.id });
    const asset = (await rows('assets'))[0];
    const { plan } = await call(owner, '/paygo/plans', 'POST', { name: 'Kit', productId: kit.id, depositAmount: 100, depositDays: 7, dailyRate: 10, fullPrice: 1000 });
    const { account } = await call(owner, '/paygo/accounts', 'POST', { id: id(), customerId: customer.id, planId: plan.id, siteId: site.id, assetId: asset.id });
    await call(owner, '/paygo/accounts', 'POST', { id: id(), customerId: customer.id, planId: plan.id, siteId: site.id, assetId: asset.id }, 409); // one device, one account
    const top = (reference, amount, expected) => call(owner, '/paygo/accounts/' + account.id + '/payments', 'POST', { id: id(), amount, reference, receivedAt: new Date(Date.now() - 20 * 864e5).toISOString() }, expected);
    await top('MM-1', 100); await top('MM-1', 100, 409); await sees('is out of credit');

    // Distribution: the same customer buys two more, from the same shelf, against the same payment list.
    const sale = id(); await call(owner, '/sales/invoices', 'POST', { id: sale, customerId: customer.id, currency: 'ZMW', lines: [{ productId: kit.id, description: 'Home kit', quantity: 3, unitPrice: 1500 }] });
    await sees('Not enough Home kit for what is sold — 1 short.');
    await call(owner, '/sales/invoices/' + sale + '/deliveries', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 2, serialNumbers: ['K2', 'K3'] }] });
    await call(owner, '/sales/invoices/' + sale + '/deliveries', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 1, serialNumbers: ['K1'] }] }, 409); // already on the pay-as-you-go account
    await t.pay(sale, 1500, 'BANK-1');
    await top('BANK-1', 10, 409); await top('bank -1', 10, 409); // money received once cannot also top up the pay-as-you-go account
    await t.pay(sale, 100, 'MM-1', 409);

    // One settled payment check: used for pay-as-you-go, it cannot also be applied to the sale, even with no reference typed.
    const due = (await t.invoice(sale)).collection_obligation_id;
    const check = (await ok(admin.from('payment_reconciliation_cases').insert({ organization_id: org, provider_key: 'MTN', provider_transaction_reference: 'CHECK-1', transaction_amount: 50, currency: 'ZMW', title: 'MTN payment', status: 'MATCHED', settlement_amount: 50, settlement_reference: 'SET-1',
      created_by: j.ownerActor, last_actor_id: j.ownerActor, customer_id: customer.id, collection_obligation_id: due }).select('id').single())).id;
    await call(owner, '/paygo/accounts/' + account.id + '/payments', 'POST', { id: id(), amount: 50, paymentCheckId: check });
    await call(owner, base + 'payment-reconciliation/records/' + check + '/apply', 'POST', {}, 409);
    assert.equal(Number((await t.invoice(sale)).paid), 1500);

    // A service contract bills through the same payment follow-ups.
    const contract = (await call(owner, base + 'CONTRACT_MANAGEMENT/records', 'POST', { title: 'Power supply', customerId: customer.id, siteId: site.id, contractType: 'SERVICE' })).record.id;
    for (const status of ['IN_REVIEW', 'ACTIVE']) await call(owner, base + 'CONTRACT_MANAGEMENT/records/' + contract + '/outcome', 'PATCH', { status, outcome: 'Signed', evidence });
    const term = { id: id(), title: 'January', amountDue: 750, currency: 'ZMW', dueDate: '2026-12-01', agreementReference: 'Clause 4' };
    await call(owner, base + 'contracts/' + contract + '/payment-terms/create', 'POST', term);
    for (let tap = 0; tap < 2; tap++) await call(owner, base + 'contracts/' + contract + '/payment-terms/issue', 'POST', { id: term.id });
    const dues = await rows('collection_obligations', 'id,customer_id,amount_due'); assert.equal(dues.length, 2); assert.ok(dues.every(due => due.customer_id === customer.id));
    const bill = dues.find(due => Number(due.amount_due) === 750).id;
    const settle = async (reference, expected) => { const { attempt } = await call(owner, '/collections/obligations/' + bill + '/attempts', 'POST', { amountRequested: 750, channel: 'CASH', idempotencyKey: id() }); return call(owner, '/collections/obligations/' + bill + '/confirm-payment', 'POST', { attemptId: attempt.id, paymentReference: reference, amount: 750, currency: 'ZMW', confirmedAt: new Date().toISOString() }, expected); };
    await settle('BANK-1', 409); await settle('BANK-2'); // the bank reference already used on the sale cannot pay this too

    // Operations and maintenance: a fault on that same unit is one case, whoever opens it.
    const report = { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title: 'Kit not charging', severity: 'HIGH', observedAt: new Date().toISOString(), assetId: asset.id };
    const { alert } = await call(owner, base + 'monitoring/events', 'POST', report); await call(owner, base + 'monitoring/events', 'POST', report);
    assert.equal((await rows('monitoring_alerts')).length, 1, 'a repeated fault report is one alert');
    const opened = []; for (let tap = 0; tap < 2; tap++) { const answer = await fetch(server.origin + '/api' + base + 'monitoring/records/' + alert.id + '/case', { method: 'POST', headers: { Authorization: 'Bearer ' + owner.token, 'X-Organization-ID': org, 'Content-Type': 'application/json' }, body: '{}' }); opened.push(answer.status); }
    assert.equal((await rows('customer_support_cases')).length, 1, 'one fault, one case: ' + opened);
    assert.match((await ask(WAITING)).inference.rationale, /Kit not charging/);

    assert.equal((await rows('customers')).length, 1); assert.equal((await rows('sites')).length, 1);
    assert.deepEqual((await rows('stock_units', 'serial_number,status')).map(unit => unit.serial_number + ' ' + unit.status).sort(), ['K1 INSTALLED', 'K2 ISSUED', 'K3 ISSUED']);
    assert.equal((await rows('assets')).length, 1); assert.equal((await rows('paygo_payments')).length, 2); assert.equal((await rows('collection_allocations')).length, 2);
    await silent('goods to hand over');
  } finally { await j.finish(); }
});

// The same repair, going wrong at every step. Ellie must never say all is well while something is late, unsent, unproven or unpaid.
test('hard job: an unsent visit, a technician who never arrives, a failed visit, a repair nobody confirmed and a fault that returns', { skip }, async () => {
  const j = await businessJourney('Hard job', INSTALLER.concat('MONITORING').filter((key, at, all) => all.indexOf(key) === at), server.origin), { call, owner, id, ok, admin, org, ask, sees } = j, t = tools(j), base = '/capability-operations/';
  try {
    const customer = (await call(owner, '/resources/customers', 'POST', { name: 'Grace Tembo' })).customer, { site } = await call(owner, '/resources/sites', 'POST', { name: 'Grace house', customerId: customer.id });
    const { asset } = await call(owner, '/resources/assets', 'POST', { siteId: site.id, customerId: customer.id, assetType: 'INVERTER', manufacturer: 'Deye', model: 'SUN-5K', serialNumber: 'HJ-1' });
    const fault = async () => (await call(owner, base + 'monitoring/events', 'POST', { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title: 'Inverter not charging', severity: 'HIGH', observedAt: new Date().toISOString(), assetId: asset.id })).alert;
    const told = async pattern => { const { inference } = await ask('What is happening with Grace Tembo?'); assert.match(inference.summary + inference.rationale, pattern); };
    const notFixed = async () => assert.match((await ask('Is Grace Tembo\'s inverter fixed?')).inference.summary, /^Not yet/);
    const alert = await fault(); await told(/nobody is working on it/);
    const kase = (await call(owner, base + 'monitoring/records/' + alert.id + '/case', 'POST', {})).case; await told(/has no visit booked/);
    await call(owner, base + 'service-cases/CUSTOMER_SUPPORT/' + kase.id + '/visits', 'POST', { id: id(), purpose: 'Check inverter', siteId: site.id, assignedTo: j.ownerActor, scheduledStart: new Date(Date.now() - 50 * 36e5).toISOString(), scheduledEnd: new Date(Date.now() - 49 * 36e5).toISOString() });
    await told(/was never sent to a technician/);
    const first = (await ok(admin.from('field_service_orders').select('id').eq('organization_id', org).single())).id;
    const move = async status => call(owner, base + 'FIELD_SERVICE/records/' + first + '/outcome', 'PATCH', { status, outcome: 'CI ' + status, evidence });
    await move('DISPATCHED'); await told(/nobody has recorded arriving/); await sees('The visit time has passed and nobody has recorded arriving.');
    await move('ACCEPTED'); await told(/nobody has recorded arriving/); // agreed to go is not there yet
    for (const status of ['EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', 'FAILED']) await move(status);
    await told(/did not finish\. Book another/); await notFixed();
    await visit(j, 'CUSTOMER_SUPPORT', kase.id, site.id, 'Try again'); await told(/Check it is fixed, then close the case/); await notFixed();
    for (const status of ['IN_PROGRESS', 'RESOLVED']) await call(owner, base + 'CUSTOMER_SUPPORT/records/' + kase.id + '/outcome', 'PATCH', { status, outcome: 'Repaired', evidence });
    await told(/still open although the repair was recorded as finished/); await notFixed();
    await call(owner, base + 'monitoring/records/' + alert.id + '/resolution', 'POST', { outcome: 'Repaired', evidence });
    const closed = (await ask('Is Grace Tembo\'s inverter fixed?')).inference; assert.equal(closed.summary, 'The records say it is finished.'); assert.match(closed.rationale, /not seen a reading from the equipment/);
    await new Promise(resolve => setTimeout(resolve, 20)); await fault(); await told(/Inverter not charging” is open on Deye SUN-5K/); await notFixed();
    assert.match((await ask('Approve my purchase order')).inference.summary, /can’t approve/);
  } finally { await j.finish(); }
});

// Selling when there is not enough, and being paid by halves. Ellie must never say paid, done or ready too early.
test('hard sale: one unit sold twice, part payment, a return and the refund nobody has paid', { skip }, async () => {
  const j = await businessJourney('Hard sale', DISTRIBUTOR, server.origin), { call, owner, id, ask, sees, silent } = j, t = tools(j);
  const says = async (question, pattern) => { const { inference } = await ask(question); assert.match(inference.summary + '\n' + inference.rationale, pattern, question); };
  try {
    const [first, second] = await Promise.all(['Kabwe Electrical', 'Ndola Power'].map(async name => (await call(owner, '/resources/customers', 'POST', { name })).customer));
    const store = await t.store(), supplier = await t.supplier('Battery Imports'), battery = await t.product('10 kWh battery', 'BAT10');
    await t.receive(await t.buy(supplier, battery, 1, 7000), store, ['B1']);
    const sell = async customer => { const invoice = id(); await call(owner, '/sales/invoices', 'POST', { id: invoice, customerId: customer.id, currency: 'ZMW', lines: [{ productId: battery.id, description: '10 kWh battery', quantity: 1, unitPrice: 9000 }] }); return invoice; };
    const sale = await sell(first); await says('What is happening with Kabwe Electrical?', /ready to hand over/);
    await sell(second); for (const name of ['Kabwe Electrical', 'Ndola Power']) await says('What is happening with ' + name + '?', /2 are sold across all customers\. Decide who gets it first/);
    await sees('Other customers are waiting for the same goods.');
    await call(owner, '/sales/invoices/' + sale + '/deliveries', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 1, serialNumbers: ['B1'] }] });
    await says('Has Kabwe Electrical paid?', /^Not yet\./); await t.pay(sale, 4000, 'BK-1'); await says('Has Kabwe Electrical paid?', /^Not yet\. .*5,000/); await says('Is everything done for Kabwe Electrical?', /^Not everything/);
    await t.pay(sale, 5000, 'BK-2'); await says('Has Kabwe Electrical paid?', /owes nothing/); await says('Is everything done for Kabwe Electrical?', /^Nothing is outstanding/);
    const note = id(); await call(owner, '/sales/invoices/' + sale + '/credit-notes', 'POST', { id: note, reason: 'Damaged', condition: 'FAULTY', restockLocationId: store.id, lines: [{ lineNumber: 1, quantity: 1, serialNumbers: ['B1'] }] });
    await says('What is happening with Kabwe Electrical?', /refund of ZMW 9,000/); await says('Is everything done for Kabwe Electrical?', /^Not everything/); await says('Has Kabwe Electrical paid?', /We owe them a refund/);
    await call(owner, '/sales/credit-notes/' + note + '/refund', 'POST', { reference: 'RF-1' }); await says('Is everything done for Kabwe Electrical?', /^Nothing is outstanding/); await silent('refund');
  } finally { await j.finish(); }
});

test('hard installation: a failed safety check, no sign-off, ended warranty and a refused claim', { skip }, async () => {
  const j = await businessJourney('Hard installation', INSTALLER, server.origin), { call, owner, id, ask } = j, base = '/capability-operations/';
  const says = async (question, pattern) => { const { inference } = await ask(question); assert.match(inference.summary + '\n' + inference.rationale, pattern, question); };
  const record = async (area, body) => (await call(owner, base + area + '/records', 'POST', body)).record.id;
  const move = async (area, record, ...statuses) => { for (const status of statuses) await call(owner, base + area + '/records/' + record + '/outcome', 'PATCH', { status, outcome: 'CI', evidence }); };
  const finished = 'Is the installation for Grace Tembo finished?', happening = 'What is happening with Grace Tembo?';
  try {
    const customer = (await call(owner, '/resources/customers', 'POST', { name: 'Grace Tembo' })).customer, { site } = await call(owner, '/resources/sites', 'POST', { name: 'Grace house', customerId: customer.id });
    const fit = await record('INSTALLATION', { title: '5 kW system', customerId: customer.id, siteId: site.id }), work = base + 'installation/' + fit; await move('INSTALLATION', fit, 'PLANNED', 'IN_PROGRESS');
    await says(finished, /still in progress/);
    const { step } = await call(owner, work + '/steps', 'POST', { title: 'Mount' }); for (const status of ['IN_PROGRESS', 'COMPLETED']) await call(owner, work + '/steps/' + step.id, 'PATCH', { status, outcome: 'Done', evidence });
    await call(owner, work + '/handover', 'POST', { acceptedBy: 'Grace', evidence }); await says(finished, /safety checks have not been started/);
    const run = await record('COMMISSIONING', { title: 'Safety checks', siteId: site.id, installationOrderId: fit });
    const check = result => call(owner, base + 'commissioning/' + run + '/tests', 'POST', { testCode: 'INS', testName: 'Insulation', isRequired: true, result, evidence, finalize: true });
    await move('COMMISSIONING', run, 'IN_PROGRESS'); await check('FAIL');
    await says(happening, /1\. “Safety checks” did not pass\. Do not treat the system as safe/); await says('Is the system at Grace house safe to use?', /^Not yet/);
    await move('COMMISSIONING', run, 'REQUIRES_RETEST', 'IN_PROGRESS'); await check('PASS'); await says(finished, /^Not yet[\s\S]*nobody has signed it off/);
    await call(j.approver, base + 'commissioning/' + run + '/acceptance', 'POST', { acceptanceStatement: 'Reviewed', evidence }); await says(finished, /tested and signed off/);
    const { asset } = await call(owner, '/resources/assets', 'POST', { siteId: site.id, customerId: customer.id, assetType: 'INVERTER', manufacturer: 'Deye', model: 'SUN-5K', serialNumber: 'HI-1' });
    await says('Is Grace Tembo under warranty?', /^No warranty is saved/);
    const { coverage } = await call(owner, base + 'warranty/coverages', 'POST', { assetId: asset.id, policyReference: 'W0', coverageType: 'Parts', startsOn: '2024-01-01', endsOn: '2025-01-01', evidenceReference: 'Card' });
    await says('Is the inverter at Grace house still under warranty?', /^No\. It ended on 1 Jan 2025/);
    const claim = await record('WARRANTY', { title: 'Inverter dead', customerId: customer.id, siteId: site.id, assetId: asset.id, defectDescription: 'No output' }); await says(happening, /agree who pays before sending anyone/);
    await move('WARRANTY', claim, 'UNDER_REVIEW'); await call(owner, base + 'warranty/records/' + claim + '/decision', 'POST', { decision: 'REJECTED', coverageId: coverage.id, note: 'Cover ended', evidenceReference: 'Card' });
    await says('Is Grace Tembo\'s inverter fixed?', /^No repair is recorded/);
  } finally { await j.finish(); }
});

test('every work area: Ellie says what is late, stopped or waiting in each, and never calls a gap "nothing"', { skip }, async () => {
  const j = await businessJourney('All areas', INSTALLER, server.origin), { call, owner, id, ask } = j, base = '/capability-operations/', late = '2026-12-20T08:00:00Z';
  const says = async (question, pattern) => { const { inference } = await ask(question); assert.match(inference.summary + '\n' + inference.rationale, pattern, question); };
  const record = async (area, body) => (await call(owner, base + area + '/records', 'POST', body)).record.id;
  const move = async (area, record, ...statuses) => { for (const status of statuses) await call(owner, base + area + '/records/' + record + '/outcome', 'PATCH', { status, outcome: 'CI', evidence }); };
  const person = async name => { const { customer } = await call(owner, '/resources/customers', 'POST', { name }); return { customer, site: (await call(owner, '/resources/sites', 'POST', { name: name + ' place', customerId: customer.id })).site }; };
  try {
    const mary = await person('Mary Banda'), grace = await person('Grace Tembo'), at = who => ({ customerId: who.customer.id, siteId: who.site.id });
    await record('CUSTOMER_MANAGEMENT', { title: 'Call about a battery', operationType: 'FOLLOW_UP', customerId: mary.customer.id, dueAt: late }); await says('What is happening in Customers?', /1 late[\s\S]*Call about a battery” for Mary Banda: It was due 20 Dec/);
    await move('SITE_MANAGEMENT', await record('SITE_MANAGEMENT', { title: 'Roof inspection', siteId: mary.site.id, inspectionType: 'SAFETY' }), 'IN_PROGRESS', 'ISSUES_FOUND'); await says('What needs doing in site inspections?', /1 stopped[\s\S]*Problems were found/);
    await record('INSTALLATION', { title: 'Shop system', ...at(mary) }); await says('How are installations going?', /“Shop system” for Mary Banda: Plan the installation/);
    await record('COMMISSIONING', { title: 'House checks', siteId: grace.site.id }); await says('What is happening in commissioning?', /House checks” for Grace Tembo: Start the safety checks/);
    await move('MAINTENANCE', await record('MAINTENANCE', { title: 'Yearly service', siteId: grace.site.id, maintenanceType: 'PREVENTIVE', recurrence: { intervalDays: 365 }, dueAt: late }), 'ACTIVE'); await says('What is late in maintenance?', /1 late[\s\S]*It was due 20 Dec\. Schedule the service/);
    await move('CUSTOMER_SUPPORT', await record('CUSTOMER_SUPPORT', { title: 'No lights', ...at(grace), category: 'FAULT' }), 'IN_PROGRESS', 'WAITING_CUSTOMER'); await says('What is happening in customer support?', /Waiting for the customer to answer[\s\S]*The same customers elsewhere\n- Grace Tembo: /);
    await record('WARRANTY', { title: 'Inverter dead', ...at(grace), defectDescription: 'No output' }); await says('What needs doing in warranty?', /Inverter dead” for Grace Tembo: Review the claim/);
    await says('What is happening with Grace Tembo?', /“No lights” is waiting for the customer to answer[\s\S]*“Inverter dead” has not been decided[\s\S]*“Yearly service”: It was due 20 Dec/);
    await says('How is the business doing?', /^I checked (\d+) of \1 work areas[\s\S]*Maintenance, 1 open: 1 late/);
  } finally { await j.finish(); }
});
