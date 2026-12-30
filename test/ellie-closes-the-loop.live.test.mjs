import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createActionsRouter } from '../server/src/routes/actions.ts';
import { createAgentApprovalsRouter } from '../server/src/routes/agentApprovals.ts';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';
import { createEllieRouter } from '../server/src/routes/ellie.ts';
import { createStockRouter } from '../server/src/routes/stock.ts';
import { createAgentStepHandlers } from '../server/src/services/agentRuntimeWorker.ts';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';
import { finishAgentStep, releaseAgentRun } from '../server/src/services/agentRuntimeStore.ts';
import { assertTestDatabase } from './support/test-database.mjs';

// One business journey, start to finish: an inverter fails, a technician swaps it, the part leaves stock, the
// fault is closed, stock is now low, Ellie prepares the order, a colleague approves it, it arrives, and Ellie
// confirms from the records that the shortage is over. At each step Ellie must notice first and stop asking after.
test('Ellie follows one fault from the first alert to restocked shelves and checks every handoff', { skip: process.env.REQUIRE_LIVE_INTEGRATION !== 'true' }, async () => {
  const url = process.env.SUPABASE_TEST_URL; assertTestDatabase(url);
  const appApi = new URL(process.env.ONBOARDING_TEST_API_URL); assert.equal(appApi.hostname, '127.0.0.1');
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, options);
  const flag = 'PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED', before = process.env[flag];
  const users = [], orgs = [], sessions = [], id = () => crypto.randomUUID();
  const ok = result => { assert.ifError(result.error); return result.data; };
  let server, origin;
  async function request(who, path, method = 'GET', body, expected) {
    const here = /^\/(intelligence|actions|agent-approvals|stock|capability-operations)\b/.test(path);
    const response = await fetch((here ? origin : appApi.origin) + '/api' + path, { method, headers: { Authorization: 'Bearer ' + who.token, 'X-Organization-ID': who.org, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, JSON.stringify({ path, data })); else assert.ok(response.ok, JSON.stringify({ path, status: response.status, data }));
    return data;
  }
  async function person() {
    const email = 'ci-ellie-loop-' + id() + '@example.invalid', password = 'Loop!Aa9-' + id();
    users.push(ok(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user.id);
    const client = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, options); sessions.push(client);
    const who = { client, token: ok(await client.auth.signInWithPassword({ email, password })).session.access_token };
    who.org = (await request(who, '/onboarding/organizations', 'POST', { name: 'CI Ellie loop ' + id(), intent: 'OWNER' }, 201)).organization.id; orgs.push(who.org);
    who.actor = ok(await admin.from('actors').select('id').eq('auth_user_id', users.at(-1)).single()).id;
    return who;
  }
  try {
    process.env[flag] = 'true';
    const app = express(); app.use(express.json());
    app.use('/api/intelligence', createEllieRouter(admin)); app.use('/api/actions', createActionsRouter(admin)); app.use('/api/agent-approvals', createAgentApprovalsRouter(admin, admin));
    app.use('/api/stock', createStockRouter(admin)); app.use('/api/capability-operations', createCapabilityOperationsRouter(admin, admin));
    server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    origin = 'http://127.0.0.1:' + server.address().port;

    const [owner, partner, outsider] = [await person(), await person(), await person()], org = owner.org;
    for (const key of ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'MONITORING', 'STOCK']) {
      ok(await admin.from('organization_capabilities').upsert({ organization_id: org, capability_key: key, status: 'ENABLED' }, { onConflict: 'organization_id,capability_key' }));
    }
    const role = ok(await admin.from('memberships').select('role_id').eq('organization_id', org).eq('actor_id', owner.actor).single()).role_id;
    ok(await admin.from('memberships').insert({ organization_id: org, actor_id: partner.actor, role_id: role }));
    const colleague = { ...partner, org };
    const conversation = (await request(owner, '/intelligence/ellie/conversations', 'POST', { title: 'Loop' }, 201)).conversation.id;
    const ask = message => request(owner, '/intelligence/ellie', 'POST', { message, conversationId: conversation });
    const home = async () => (await request(owner, '/capability-operations/native-responsibilities')).items;
    const notice = async nextStep => { const found = (await home()).find(item => item.nextStep === nextStep); assert.ok(found, 'Ellie should say: ' + nextStep); return found; };
    const quiet = async nextStep => assert.ok(!(await home()).some(item => item.nextStep === nextStep), 'Ellie should stop saying: ' + nextStep);

    // The business: one customer, one site, two inverters, one of them already fitted there.
    const customer = (await request(owner, '/resources/customers', 'POST', { name: 'Chanda Mulenga', phone: '0970000001' })).customer;
    const site = (await request(owner, '/resources/sites', 'POST', { name: 'Chibombo farm', customerId: customer.id })).site;
    const store = (await request(owner, '/stock/locations', 'POST', { name: 'Store' })).location;
    const inverter = (await request(owner, '/stock/products', 'POST', { sku: 'INV5', name: '5 kW inverter', category: 'INVERTER', tracksSerials: true, reorderLevel: 1 })).product;
    const supplier = ok(await admin.from('parties').insert({ organization_id: org, party_kind: 'ORGANIZATION', display_name: 'Lusaka Solar Supplies' }).select('id').single());
    const firstOrder = id();
    await request(owner, '/stock/purchase-orders', 'POST', { id: firstOrder, supplierId: supplier.id, currency: 'ZMW', lines: [{ productId: inverter.id, quantity: 3, unitCost: 7000 }] });
    await request(owner, '/stock/purchase-orders/' + firstOrder + '/status', 'POST', { status: 'ORDERED' });
    await request(owner, '/stock/purchase-orders/' + firstOrder + '/receipts', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 3, serialNumbers: ['A1', 'A2', 'A3'] }] });
    await request(owner, '/stock/movements', 'POST', { id: id(), productId: inverter.id, movementType: 'ISSUE', quantity: 1, fromLocationId: store.id, serialNumbers: ['A1'], installAtSiteId: site.id, referenceType: 'CUSTOMER', referenceId: customer.id });
    const asset = ok(await admin.from('assets').select('id').eq('organization_id', org).eq('serial_number', 'A1').single());

    // 1. The fault: noticed, turned into a case, and a visit.
    const operations = '/capability-operations/', evidence = [{ type: 'SERVICE_RECORD', reference: 'CI' }];
    const alert = (await request(owner, operations + 'monitoring/events', 'POST', { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title: 'Inverter not charging', severity: 'HIGH', observedAt: new Date().toISOString(), assetId: asset.id })).alert;
    assert.match((await ask('What needs my attention today?')).inference.rationale, /Inverter not charging/);
    const kase = (await request(owner, operations + 'monitoring/records/' + alert.id + '/case', 'POST', {})).case;
    await request(owner, operations + 'service-cases/CUSTOMER_SUPPORT/' + kase.id + '/visits', 'POST', { id: id(), purpose: 'Check inverter', siteId: site.id, assignedTo: owner.actor, scheduledStart: new Date(Date.now() + 36e5).toISOString(), scheduledEnd: new Date(Date.now() + 72e5).toISOString() });
    const visit = ok(await admin.from('field_service_orders').select('id').eq('organization_id', org).single()).id;
    for (const status of ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS']) await request(owner, operations + 'FIELD_SERVICE/records/' + visit + '/outcome', 'PATCH', { status, outcome: 'CI ' + status, evidence });
    const reports = operations + 'field-service/' + visit + '/reports';
    assert.deepEqual((await request(owner, reports)).stockParts.map(part => part.name), ['5 kW inverter'], 'the report offers parts by their name in Stock');
    const report = id();
    await request(owner, reports, 'POST', { id: report, workSummary: 'Replaced the failed inverter and tested charging.', materialsDisposition: 'RECORDED', materials: [{ description: '5 kW inverter', quantity: 1, unit: 'unit', reference: 'A2' }],
      acknowledgement: { status: 'UNAVAILABLE', personName: null, note: 'Customer was away.', reference: null }, evidence: [{ type: 'VISIT_EVIDENCE', reference: 'photo 1' }], correctionReason: null });
    await request(owner, reports + '/complete', 'POST', { reportId: report });

    // 2. Repair to stock: noticed, filled in, saved by the person, and gone.
    const parts = await notice('Take 1 × 5 kW inverter out of stock.');
    assert.equal(parts.href, '/workspace/capabilities/STOCK?partsVisit=' + visit);
    const { visit: used } = await request(owner, '/stock/visit-parts/' + visit);
    const [part] = used.parts;
    assert.deepEqual([part.serialNumber, part.locationId, part.replacesSerial, used.supportCaseId], ['A2', store.id, 'A1', kase.id]);
    await request({ ...outsider, org }, '/stock/visit-parts/' + visit, 'GET', undefined, 403);
    assert.equal((await request(outsider, '/stock/visit-parts/' + visit, 'GET', undefined, 409)).code, 'CAPABILITY_NOT_ENABLED');
    await request(owner, '/stock/swaps', 'POST', { id: id(), productId: part.productId, faultySerial: part.replacesSerial, replacementSerial: part.serialNumber, fromLocationId: part.locationId, returnLocationId: store.id, supportCaseId: used.supportCaseId });
    await quiet('Take 1 × 5 kW inverter out of stock.');
    assert.equal((await request(owner, '/stock/visit-parts/' + visit)).visit, null);

    // 3. Repair to fault: noticed only when the case is resolved, closed by a person with what fixed it.
    const close = 'The repair is finished. Record what fixed it and close the alert.';
    await quiet(close);
    for (const status of ['IN_PROGRESS', 'RESOLVED']) await request(owner, operations + 'CUSTOMER_SUPPORT/records/' + kase.id + '/outcome', 'PATCH', { status, outcome: 'Replaced the failed inverter.', evidence });
    const attention = (await request(owner, operations + 'MONITORING/records?recordId=' + alert.id)).records[0];
    assert.ok(attention.finished_repair.outcome, 'the form has what fixed it'); assert.equal(attention.status, 'OPEN', 'Ellie never closes the alert herself');
    assert.ok((await ask('What needs my attention today?')).inference.rationale.includes(close));
    await request(owner, operations + 'monitoring/records/' + alert.id + '/resolution', 'POST', { outcome: attention.finished_repair.outcome, evidence });
    assert.ok(!(await ask('What needs my attention today?')).inference.rationale.includes(close));

    // 4. Stock is low because of that repair. Ellie prepares the order and may only propose it.
    const low = await notice('1 left. Order more from a supplier.');
    assert.equal(low.href, '/workspace/capabilities/STOCK?orderProduct=' + inverter.id);
    const orders = async () => ok(await admin.from('purchase_orders').select('id,po_number,status').eq('organization_id', org).neq('id', firstOrder));
    const prepared = await ask('Order more inverters');
    assert.deepEqual(prepared.openTools, [{ label: 'Open the order', to: low.href }]);
    assert.equal(prepared.actionProposals.length, 1); assert.deepEqual(await orders(), [], 'asking saves no order');
    const action = prepared.actionProposals[0], path = '/intelligence/ellie/execution-requests/' + action.actionId;
    assert.deepEqual(action.target, { supplierId: supplier.id, supplierName: 'Lusaka Solar Supplies', productId: inverter.id, productName: '5 kW inverter', quantity: 1, unitCost: 7000, currency: 'ZMW' });
    await request(colleague, path, 'GET', undefined, 404);
    const history = (await request(owner, '/intelligence/ellie/conversations/' + conversation + '/messages')).messages;
    assert.ok(history.some(item => item.metadata.nativeActionIds?.includes(action.actionId)), 'the request is kept with the question');
    // A forged order never enters the ledger: wrong name, another business’s product, or a caller’s own contract.
    const binding = { capabilityKey: 'enerlectra.purchasing', operationKey: 'draft_purchase_order' }, scope = { type: 'ORGANIZATION', key: 'STOCK' };
    for (const target of [{ ...action.target, supplierName: 'Someone else' }, { ...action.target, productId: id() }, { ...action.target, quantity: -1 }]) {
      const forged = await fetch(origin + '/api/actions', { method: 'POST', headers: { Authorization: 'Bearer ' + owner.token, 'X-Organization-ID': org, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...binding, scope, target, idempotencyKey: id() }) });
      assert.ok(forged.status >= 400 && forged.status < 500, 'forged target ' + forged.status + ' ' + await forged.text());
    }

    // 5. The same approval controls as before: a colleague, the exact values, one use.
    const run = (await request(owner, path, 'POST', { conversationId: conversation }, 202)).runId;
    const lease = () => new Date(Date.now() + 600_000).toISOString(), runToken = id();
    const handlers = createAgentStepHandlers(createEllieActionAdapters(admin));
    const work = async key => {
      const token = id();
      const row = ok(await admin.from('agent_runs').update({ status: 'RUNNING', lease_token: runToken, lease_expires_at: lease() }).eq('id', run).select('*').single());
      const step = ok(await admin.from('agent_steps').update({ status: 'RUNNING', lease_token: token, lease_expires_at: lease() }).eq('agent_run_id', run).eq('step_key', key).select('*').single());
      const outcome = await handlers[step.step_type]({ serviceDb: admin, run: row, step, signal: new AbortController().signal, assertActive: async () => {} });
      assert.equal(await finishAgentStep(admin, { runId: run, runLeaseToken: runToken, stepId: step.id, stepLeaseToken: token, status: outcome.status, output: outcome.output, errorCode: outcome.errorCode }), outcome.status);
      return { outcome, step, token };
    };
    const waiting = await work('approval'); assert.equal(waiting.outcome.status, 'WAITING_APPROVAL');
    ok(await admin.from('agent_runs').update({ status: 'WAITING_APPROVAL', lease_token: null, lease_expires_at: null }).eq('id', run));
    const approval = waiting.outcome.output.approvalRequestId, decide = '/agent-approvals/' + approval + '/decision';
    const own = (await request(owner, '/agent-approvals')).approvals.find(item => item.id === approval);
    assert.equal(own.canApprove, false, 'nobody approves their own request');
    const refused = await owner.client.rpc('decide_agent_approval_with_target', { p_approval_id: approval, p_organization_id: org, p_decision: 'APPROVED', p_expected_action_target: action.target });
    assert.match(refused.error.message, /SEPARATION_OF_DUTIES/);
    const direct = await partner.client.from('actions').update({ status: 'AUTHORIZED', authorized_by_actor_id: partner.actor, authorized_at: new Date().toISOString() }).eq('id', action.actionId).select('id');
    assert.ok(direct.error || direct.data.length === 0, 'authorisation cannot skip the review');
    const review = (await request(colleague, '/agent-approvals')).approvals.find(item => item.id === approval);
    assert.equal(review.title, 'Draft purchase order'); assert.equal(review.canApprove, true); assert.equal(review.orderDetails.supplierName, 'Lusaka Solar Supplies');
    await request(colleague, decide, 'POST', { decision: 'APPROVED' }, 422);
    await request(colleague, decide, 'POST', { decision: 'APPROVED', expectedActionTarget: { ...review.expectedActionTarget, quantity: 99 } }, 409);
    await request(colleague, decide, 'POST', { decision: 'APPROVED', expectedActionTarget: review.expectedActionTarget });
    assert.deepEqual(await orders(), [], 'approval alone saves nothing');
    assert.equal((await work('approval')).outcome.status, 'SUCCEEDED');
    const executed = await work('execute'); assert.equal(executed.outcome.status, 'SUCCEEDED', JSON.stringify(executed.outcome));
    assert.equal(await releaseAgentRun(admin, run, runToken, 'SUCCEEDED', { result: executed.outcome.output }), true);
    const forbidden = await partner.client.rpc('execute_ellie_draft_purchase_order', { p_organization_id: org, p_action_id: action.actionId, p_agent_run_id: run, p_agent_step_id: executed.step.id, p_run_lease_token: runToken, p_step_lease_token: executed.token, p_execution_idempotency_key: 'agent:' + run + ':' + executed.step.id });
    assert.ok(forbidden.error, 'signed-in people cannot run Ellie’s side directly');

    // 6. Ellie checks what became of it, from the records, until the shortage is really over.
    const [order, ...extra] = await orders(); assert.equal(extra.length, 0); assert.equal(order.status, 'DRAFT');
    const outcome = async () => (await request(owner, path));
    let seen = await outcome();
    assert.equal(seen.executionStatus, 'SUCCEEDED'); assert.equal(seen.verificationStatus, 'REQUIRED', 'saving is not the same as being checked');
    assert.equal(seen.outcome.state, 'WAITING'); assert.match(seen.outcome.summary, /saved exactly as approved/);
    await quiet('1 left. Order more from a supplier.');
    await notice('Check it, send it to the supplier and mark it as ordered.');
    assert.match((await ask('Order more inverters')).inference.summary, new RegExp('already on ' + order.po_number), 'no second order for the same shortage');
    await request(owner, '/stock/purchase-orders/' + order.id + '/status', 'POST', { status: 'ORDERED' });
    assert.match((await outcome()).outcome.summary, /has been ordered/);
    await request(owner, '/stock/purchase-orders/' + order.id + '/receipts', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 1, serialNumbers: ['A4'] }] });
    seen = await outcome();
    assert.equal(seen.outcome.state, 'RESOLVED'); assert.equal(seen.outcome.summary, order.po_number + ' has arrived and 5 kW inverter is no longer low: 2 in stock.');
    assert.equal((await ask('What needs restocking?')).inference.summary, 'Nothing needs restocking.');
    assert.equal((await ask('What needs my attention today?')).inference.summary, 'Nothing is waiting on you right now.');
    // The independent check stays a person’s: neither the requester nor the approver can record it.
    for (const who of [owner, colleague]) {
      const observation = ok(await admin.from('observations').insert({ organization_id: org, actor_id: who.actor, source: 'CI', observation_type: 'SYSTEM_STATE', observed_at: new Date().toISOString(), received_at: new Date().toISOString(), value: { purchaseOrderId: order.id, actionId: action.actionId }, provenance: { test: 'ellie-loop' } }).select('id').single());
      await request(who, '/verifications', 'POST', { actionId: action.actionId, verificationType: 'SYSTEM_STATE', status: 'VERIFIED', observationId: observation.id, agentExecutionReceiptId: seen.receiptId, result: { summary: 'Stock is back.' } }, 403);
    }
  } finally {
    if (before === undefined) delete process.env[flag]; else process.env[flag] = before;
    if (server) await new Promise(resolve => server.close(resolve));
    const errors = [], retired = { status: 'CANCELLED', finished_at: new Date().toISOString(), lease_token: null, lease_expires_at: null, error_code: 'CI_FIXTURE_RETIRED' };
    for (const run of (await admin.from('agent_runs').select('id').in('organization_id', orgs)).data ?? []) {
      for (const [table, column, open] of [['agent_steps', 'agent_run_id', ['PENDING', 'CLAIMED', 'RUNNING', 'WAITING_APPROVAL']], ['agent_runs', 'id', ['QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'RECOVERY_REQUIRED']]]) {
        const result = await admin.from(table).update(retired).eq(column, run.id).in('status', open); if (result.error) errors.push(result.error.message);
      }
    }
    for (const client of sessions) await client.auth.signOut();
    for (const org of orgs) { const result = await admin.from('organizations').update({ status: 'ARCHIVED' }).eq('id', org); if (result.error) errors.push(result.error.message); }
    for (const user of users) { const result = await admin.auth.admin.deleteUser(user); if (result.error) errors.push(result.error.message); }
    assert.deepEqual(errors, []);
  }
});
