import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createAgentApprovalsRouter } from '../server/src/routes/agentApprovals.ts';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';
import { createEllieRouter } from '../server/src/routes/ellie.ts';
import { createAgentStepHandlers } from '../server/src/services/agentRuntimeWorker.ts';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';
import { finishAgentStep, releaseAgentRun } from '../server/src/services/agentRuntimeStore.ts';
import { assertTestDatabase } from './support/test-database.mjs';

// The whole loop, with the first visit failing: fault, cover and parts, approved visit, a locked gate, a case closed too
// early, a second approved visit, the repair, the money, and the same fault coming back. Nothing counts as solved until it is.
test('Ellie sees one job through a failed visit, a second visit, the payment and a returning fault', { skip: process.env.REQUIRE_LIVE_INTEGRATION !== 'true' }, async t => {
  const url = process.env.SUPABASE_TEST_URL; assertTestDatabase(url);
  const appApi = new URL(process.env.ONBOARDING_TEST_API_URL); assert.equal(appApi.hostname, '127.0.0.1');
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, options);
  const flag = 'PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED', before = process.env[flag];
  const users = [], orgs = [], sessions = [], id = () => crypto.randomUUID();
  const ok = result => { assert.ifError(result.error); return result.data; };
  let server, origin;
  async function request(who, path, method = 'GET', body, expected) {
    const here = /^\/(intelligence|agent-approvals|capability-operations)\b/.test(path);
    const response = await fetch((here ? origin : appApi.origin) + '/api' + path, { method, headers: { Authorization: 'Bearer ' + who.token, 'X-Organization-ID': who.org, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, JSON.stringify({ path, data })); else assert.ok(response.ok, JSON.stringify({ path, status: response.status, data }));
    return data;
  }
  async function person() {
    const email = 'ci-ellie-job-' + id() + '@example.invalid', password = 'Loop!Aa9-' + id();
    users.push(ok(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user.id);
    const client = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, options); sessions.push(client);
    const who = { token: ok(await client.auth.signInWithPassword({ email, password })).session.access_token };
    who.org = (await request(who, '/onboarding/organizations', 'POST', { name: 'CI Ellie job ' + id(), intent: 'OWNER' }, 201)).organization.id; orgs.push(who.org);
    who.actor = ok(await admin.from('actors').select('id').eq('auth_user_id', users.at(-1)).single()).id;
    return who;
  }
  // Each part is reported by name, so one broken link does not hide the others.
  const part = (name, run) => t.test(name, run);
  try {
    process.env[flag] = 'true';
    const app = express(); app.use(express.json());
    app.use('/api/intelligence', createEllieRouter(admin)); app.use('/api/agent-approvals', createAgentApprovalsRouter(admin, admin)); app.use('/api/capability-operations', createCapabilityOperationsRouter(admin, admin));
    server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    origin = 'http://127.0.0.1:' + server.address().port;

    const [owner, partner, tech] = [await person(), await person(), await person()], org = owner.org;
    for (const key of ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'CUSTOMER_SUPPORT', 'WARRANTY', 'FIELD_SERVICE', 'MONITORING', 'STOCK', 'SALES', 'COLLECTIONS', 'PAYMENT_RECONCILIATION']) {
      ok(await admin.from('organization_capabilities').upsert({ organization_id: org, capability_key: key, status: 'ENABLED' }, { onConflict: 'organization_id,capability_key' }));
    }
    const ownerRole = ok(await admin.from('memberships').select('role_id').eq('organization_id', org).eq('actor_id', owner.actor).single()).role_id;
    const technicianRole = ok(await admin.from('roles').select('id').eq('key', 'TECHNICIAN').single()).id;
    ok(await admin.from('memberships').insert([{ organization_id: org, actor_id: partner.actor, role_id: ownerRole }, { organization_id: org, actor_id: tech.actor, role_id: technicianRole }]));
    for (const [who, name] of [[owner, 'Saint Owner'], [partner, 'Bwalya Partner'], [tech, 'Mutale Banda']]) ok(await admin.from('actors').update({ display_name: name }).eq('id', who.actor));
    const colleague = { ...partner, org }, mutale = { ...tech, org };
    const conversation = (await request(owner, '/intelligence/ellie/conversations', 'POST', { title: 'Job' }, 201)).conversation.id;
    const ask = async message => { const reply = await request(owner, '/intelligence/ellie', 'POST', { message, conversationId: conversation }); return { ...reply, text: reply.inference.summary + '\n' + reply.inference.rationale }; };
    const home = async () => (await request(owner, '/capability-operations/native-responsibilities')).items;
    const operations = '/capability-operations/', evidence = [{ type: 'SERVICE_RECORD', reference: 'CI' }];
    const day = offset => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

    // One inverter is fitted, two are on the shelf, and the fitted one's warranty ended last month.
    const customer = (await request(owner, '/resources/customers', 'POST', { name: 'Chanda Mulenga', phone: '0970000001' })).customer;
    const site = (await request(owner, '/resources/sites', 'POST', { name: 'Chibombo farm', customerId: customer.id })).site;
    const store = (await request(owner, '/stock/locations', 'POST', { name: 'Store' })).location;
    const inverter = (await request(owner, '/stock/products', 'POST', { sku: 'INV5', name: '5 kW inverter', category: 'INVERTER', tracksSerials: true, reorderLevel: 0 })).product;
    const supplier = ok(await admin.from('parties').insert({ organization_id: org, party_kind: 'ORGANIZATION', display_name: 'Lusaka Solar Supplies' }).select('id').single()), bought = '/stock/purchase-orders', order = id();
    await request(owner, bought, 'POST', { id: order, supplierId: supplier.id, currency: 'ZMW', lines: [{ productId: inverter.id, quantity: 3, unitCost: 7000 }] });
    await request(owner, bought + '/' + order + '/status', 'POST', { status: 'ORDERED' });
    await request(owner, bought + '/' + order + '/receipts', 'POST', { id: id(), locationId: store.id, lines: [{ lineNumber: 1, quantity: 3, serialNumbers: ['A1', 'A2', 'A3'] }] });
    await request(owner, '/stock/movements', 'POST', { id: id(), productId: inverter.id, movementType: 'ISSUE', quantity: 1, fromLocationId: store.id, serialNumbers: ['A1'], installAtSiteId: site.id, referenceType: 'CUSTOMER', referenceId: customer.id });
    const asset = ok(await admin.from('assets').select('id').eq('organization_id', org).eq('serial_number', 'A1').single());
    await request(owner, operations + 'warranty/coverages', 'POST', { assetId: asset.id, policyReference: 'W-1', coverageType: 'Manufacturer', startsOn: day(-400), endsOn: day(-30), evidenceReference: 'CI' });
    const report = async (title, assetId) => (await request(owner, operations + 'monitoring/events', 'POST', { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title, severity: 'HIGH', observedAt: new Date().toISOString(), assetId })).alert;

    const handlers = createAgentStepHandlers(createEllieActionAdapters(admin)), lease = () => new Date(Date.now() + 600_000).toISOString();
    const book = async proposal => {
      const path = '/intelligence/ellie/execution-requests/' + proposal.actionId, run = (await request(owner, path, 'POST', { conversationId: conversation }, 202)).runId, runToken = id();
      const work = async key => {
        const token = id(), row = ok(await admin.from('agent_runs').update({ status: 'RUNNING', lease_token: runToken, lease_expires_at: lease() }).eq('id', run).select('*').single());
        const step = ok(await admin.from('agent_steps').update({ status: 'RUNNING', lease_token: token, lease_expires_at: lease() }).eq('agent_run_id', run).eq('step_key', key).select('*').single());
        const outcome = await handlers[step.step_type]({ serviceDb: admin, run: row, step, signal: new AbortController().signal, assertActive: async () => {} });
        assert.equal(await finishAgentStep(admin, { runId: run, runLeaseToken: runToken, stepId: step.id, stepLeaseToken: token, status: outcome.status, output: outcome.output, errorCode: outcome.errorCode }), outcome.status); return outcome;
      };
      const waiting = await work('approval'); assert.equal(waiting.status, 'WAITING_APPROVAL', JSON.stringify(waiting));
      ok(await admin.from('agent_runs').update({ status: 'WAITING_APPROVAL', lease_token: null, lease_expires_at: null }).eq('id', run));
      const approval = waiting.output.approvalRequestId, review = (await request(colleague, '/agent-approvals')).approvals.find(item => item.id === approval);
      await request(colleague, '/agent-approvals/' + approval + '/decision', 'POST', { decision: 'APPROVED', expectedActionTarget: review.expectedActionTarget }, 200);
      assert.equal((await work('approval')).status, 'SUCCEEDED'); const done = await work('execute'); assert.equal(done.status, 'SUCCEEDED', JSON.stringify(done));
      assert.equal(await releaseAgentRun(admin, run, runToken, 'SUCCEEDED', { result: done.output }), true);
      const visit = ok(await admin.from('field_service_orders').select('id,status').eq('organization_id', org).order('created_at', { ascending: false }).limit(1))[0]; assert.equal(visit.status, 'DISPATCHED');
      return { visit: visit.id, outcome: async () => (await request(owner, path)).outcome };
    };
    const move = async (visit, ...steps) => { for (const status of steps) await request(mutale, operations + 'FIELD_SERVICE/records/' + visit + '/outcome', 'PATCH', { status, outcome: status === 'FAILED' ? 'The gate was locked.' : 'CI ' + status, evidence }); };
    const settle = async (kase, ...steps) => { for (const status of steps) await request(owner, operations + 'CUSTOMER_SUPPORT/records/' + kase + '/outcome', 'PATCH', { status, outcome: 'CI ' + status, evidence }); };
    const proposed = reply => { assert.equal(reply.actionProposals?.length, 1, reply.text); return reply.actionProposals[0]; };

    const alert = await report('Inverter not charging', asset.id);
    assert.match((await ask('What needs my attention today?')).text, /Inverter not charging/);
    const kase = (await request(owner, operations + 'monitoring/records/' + alert.id + '/case', 'POST', {})).case;
    let first, second;

    await part('cover and parts are weighed before anyone is sent', async () => {
      const reply = await ask('Book a visit for Chanda Mulenga tomorrow at 9 with Mutale');
      first = await book(proposed(reply));
      assert.match(reply.text, /warranty ended on/i); assert.match(reply.text, /2 × 5 kW inverter/);
    });
    await part('a failed visit leaves the work open everywhere', async () => {
      await move(first.visit, 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'FAILED');
      const seen = await first.outcome(); assert.equal(seen.state, 'CHANGED'); assert.match(seen.summary, /did not finish.*not solved/);
      assert.ok((await home()).some(item => item.id === kase.id && /did not finish/.test(item.nextStep)), 'it is back on Home');
      assert.match((await ask('Is Chanda Mulenga’s inverter fixed?')).text, /^Not yet/);
      assert.match((await ask('What needs my attention today?')).text, /did not finish/);
      assert.match(seen.summary, /gate was locked/i);
    });
    await part('closing the case by mistake does not make the repair finished', async () => {
      await settle(kase.id, 'IN_PROGRESS', 'RESOLVED');
      const seen = await first.outcome(); assert.notEqual(seen.state, 'RESOLVED', seen.summary);
      const attention = (await ask('What needs my attention today?')).text; assert.doesNotMatch(attention, /The repair is finished/, 'nothing was repaired'); assert.match(attention, /last visit did not finish/);
      const shown = (await request(owner, operations + 'MONITORING/records?recordId=' + alert.id)).records[0]; assert.equal(shown.finished_repair, null); assert.match(shown.next_step, /last visit did not finish/);
      const fixed = await ask('Is Chanda Mulenga’s inverter fixed?'); assert.match(fixed.text, /^Not yet/);
      assert.doesNotMatch((await ask('What is happening with Chanda Mulenga?')).text, /repair was recorded as finished/);
      await settle(kase.id, 'IN_PROGRESS');
    });
    await part('the next visit is offered, approved and carried out', async () => {
      assert.match((await ask('What is happening with Chanda Mulenga?')).text, /did not finish[\s\S]*I can get that visit booked/);
      second = await book(proposed(await ask('In two days at 9 with Mutale')));
      assert.equal((await second.outcome()).state, 'WAITING'); assert.match((await first.outcome()).summary, /another visit is booked/i);
      await move(second.visit, 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS');
      const reports = operations + 'field-service/' + second.visit + '/reports', saved = id();
      await request(mutale, reports, 'POST', { id: saved, workSummary: 'Replaced the inverter and tested charging.', materialsDisposition: 'RECORDED', materials: [{ description: '5 kW inverter', quantity: 1, unit: 'unit', reference: 'A2' }], acknowledgement: { status: 'UNAVAILABLE', personName: null, note: 'Customer was away.', reference: null }, evidence: [{ type: 'VISIT_EVIDENCE', reference: 'photo 1' }], correctionReason: null });
      await request(mutale, reports + '/complete', 'POST', { reportId: saved });
      assert.equal((await second.outcome()).state, 'WAITING', 'a finished visit is not a fixed fault');
      await request(owner, '/stock/swaps', 'POST', { id: id(), productId: inverter.id, faultySerial: 'A1', replacementSerial: 'A2', fromLocationId: store.id, returnLocationId: store.id, supportCaseId: kase.id });
      await settle(kase.id, 'RESOLVED');
      assert.equal((await second.outcome()).state, 'WAITING', 'the alert is still open');
      assert.match((await ask('What needs my attention today?')).text, /The repair is finished/);
      await request(owner, operations + 'monitoring/records/' + alert.id + '/resolution', 'POST', { outcome: 'Charging again.', evidence });
      assert.equal((await second.outcome()).state, 'RESOLVED');
    });
    await part('the repair is followed to the money', async () => {
      assert.match((await ask('Is everything done for Chanda Mulenga?')).text, /out of warranty and I can find no invoice/);
      const invoice = id(); await request(owner, '/sales/invoices', 'POST', { id: invoice, customerId: customer.id, currency: 'ZMW', lines: [{ description: 'Inverter replacement', quantity: 1, unitPrice: 9000 }] });
      let reply = await ask('Is everything done for Chanda Mulenga?');
      assert.match(reply.text, /^Not everything/); assert.match(reply.text, /still owed/); assert.doesNotMatch(reply.text, /no invoice/);
      const obligation = (await request(owner, '/sales/invoices/' + invoice)).invoice.collection_obligation_id;
      await request(owner, operations + 'customers/' + customer.id + '/payments', 'POST', { requestId: id(), obligationId: obligation, amount: 9000, currency: 'ZMW', paidAt: new Date(Date.now() - 60_000).toISOString(), method: 'BANK_TRANSFER', providerKey: 'bank', merchantReference: 'CI-BANK', paymentReference: 'PAY-' + id().slice(0, 8) });
      reply = await ask('Is everything done for Chanda Mulenga?');
      assert.match(reply.text, /^Not everything/, 'a noted payment is not a reconciled one'); assert.match(reply.text, /noted but not taken off/);
      const [check] = ok(await admin.from('payment_reconciliation_cases').select('id').eq('organization_id', org));
      const base = operations + 'payment-reconciliation/records/' + check.id;
      await request(owner, base + '/reconcile', 'POST', { decision: 'MATCHED', settlementReference: 'SET-1', settlementAmount: 9000, currency: 'ZMW', note: 'On the statement.', evidenceReference: 'CI statement' });
      await request(owner, base + '/apply', 'POST', {});
      assert.match((await ask('Is everything done for Chanda Mulenga?')).text, /^Not everything[\s\S]*Finish the check/, 'matched is not finished');
      await request(owner, operations + 'PAYMENT_RECONCILIATION/records/' + check.id + '/outcome', 'PATCH', { status: 'RESOLVED', outcome: 'Money received in full.', evidence });
      assert.match((await ask('Is everything done for Chanda Mulenga?')).text, /^Nothing is outstanding/);
    });
    await part('the same fault coming back reopens the answer', async () => {
      const replacement = ok(await admin.from('assets').select('id').eq('organization_id', org).eq('serial_number', 'A2').single());
      const again = await report('Inverter not charging', replacement.id);
      const seen = await second.outcome(); assert.equal(seen.state, 'CHANGED', seen.summary); assert.match(seen.summary, /same equipment after this visit/);
      assert.match((await ask('Is Chanda Mulenga’s inverter fixed?')).text, /^Not yet/);
      assert.ok(again.id !== alert.id);
    });
    await part('work with no case of its own is not forgotten when its visit fails', async () => {
      const item = (await request(owner, '/resources/customers', 'POST', { name: 'Mwila Phiri', phone: '0970000002' })).customer, place = (await request(owner, '/resources/sites', 'POST', { name: 'Kabwe shop', customerId: item.id })).site;
      const client = sessions[0], job = ok(await client.from('work_items').insert({ organization_id: org, work_type: 'MAINTENANCE', title: 'Six month service', customer_id: item.id, site_id: place.id, created_by_actor_id: owner.actor }).select('id').single());
      const planned = await book(proposed(await ask('Book a visit for Mwila Phiri in three days at 9 with Mutale')));
      await move(planned.visit, 'ACCEPTED', 'EN_ROUTE', 'FAILED');
      assert.equal(ok(await admin.from('work_items').select('status').eq('id', job.id).single()).status === 'COMPLETED', false);
      assert.match((await planned.outcome()).summary, /did not finish.*not solved/);
      assert.match((await ask('What is happening with Mwila Phiri?')).text, /Six month service[\s\S]*did not finish[\s\S]*I can get that visit booked/);
      assert.match((await ask('Is everything done for Mwila Phiri?')).text, /^Not (?:yet|everything)/);
      assert.ok((await home()).some(row => row.id === job.id && /did not finish/.test(row.nextStep)), 'it is back on Home');
    });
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
