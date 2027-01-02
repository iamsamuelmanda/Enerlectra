import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { createActionsRouter } from '../server/src/routes/actions.ts';
import { createAgentApprovalsRouter } from '../server/src/routes/agentApprovals.ts';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';
import { createEllieRouter } from '../server/src/routes/ellie.ts';
import { createAgentStepHandlers } from '../server/src/services/agentRuntimeWorker.ts';
import { createEllieActionAdapters } from '../server/src/services/agentActionAdapters.ts';
import { finishAgentStep, releaseAgentRun } from '../server/src/services/agentRuntimeStore.ts';
import { assertTestDatabase } from './support/test-database.mjs';

// From a fault to a finished repair through one approved visit: Ellie offers, asks only for what is missing, prepares one
// request, a colleague approves it, the technician is sent, and she keeps following it until the job and its alert are closed.
test('Ellie books an approved visit, sends the technician and follows it until the problem is really solved', { skip: process.env.REQUIRE_LIVE_INTEGRATION !== 'true' }, async () => {
  const url = process.env.SUPABASE_TEST_URL; assertTestDatabase(url);
  const appApi = new URL(process.env.ONBOARDING_TEST_API_URL); assert.equal(appApi.hostname, '127.0.0.1');
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, options);
  const flag = 'PLATFORM_REVIEWED_NATIVE_OPERATIONS_ENABLED', before = process.env[flag];
  const users = [], orgs = [], sessions = [], id = () => crypto.randomUUID();
  const ok = result => { assert.ifError(result.error); return result.data; };
  let server, origin;
  async function request(who, path, method = 'GET', body, expected) {
    const here = /^\/(intelligence|actions|agent-approvals|capability-operations)\b/.test(path);
    const response = await fetch((here ? origin : appApi.origin) + '/api' + path, { method, headers: { Authorization: 'Bearer ' + who.token, 'X-Organization-ID': who.org, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (expected) assert.equal(response.status, expected, JSON.stringify({ path, data })); else assert.ok(response.ok, JSON.stringify({ path, status: response.status, data }));
    return data;
  }
  async function person() {
    const email = 'ci-ellie-visit-' + id() + '@example.invalid', password = 'Loop!Aa9-' + id();
    users.push(ok(await admin.auth.admin.createUser({ email, password, email_confirm: true })).user.id);
    const client = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, options); sessions.push(client);
    const who = { client, token: ok(await client.auth.signInWithPassword({ email, password })).session.access_token };
    who.org = (await request(who, '/onboarding/organizations', 'POST', { name: 'CI Ellie visit ' + id(), intent: 'OWNER' }, 201)).organization.id; orgs.push(who.org);
    who.actor = ok(await admin.from('actors').select('id').eq('auth_user_id', users.at(-1)).single()).id;
    return who;
  }
  try {
    process.env[flag] = 'true';
    const app = express(); app.use(express.json());
    app.use('/api/intelligence', createEllieRouter(admin)); app.use('/api/actions', createActionsRouter(admin)); app.use('/api/agent-approvals', createAgentApprovalsRouter(admin, admin));
    app.use('/api/capability-operations', createCapabilityOperationsRouter(admin, admin));
    server = await new Promise((resolve, reject) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); s.once('error', reject); });
    origin = 'http://127.0.0.1:' + server.address().port;

    const [owner, partner, tech, outsider] = [await person(), await person(), await person(), await person()], org = owner.org;
    for (const key of ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'CUSTOMER_SUPPORT', 'WARRANTY', 'FIELD_SERVICE', 'MONITORING', 'MAINTENANCE']) {
      ok(await admin.from('organization_capabilities').upsert({ organization_id: org, capability_key: key, status: 'ENABLED' }, { onConflict: 'organization_id,capability_key' }));
    }
    const ownerRole = ok(await admin.from('memberships').select('role_id').eq('organization_id', org).eq('actor_id', owner.actor).single()).role_id;
    const technicianRole = ok(await admin.from('roles').select('id').eq('key', 'TECHNICIAN').single()).id;
    ok(await admin.from('memberships').insert([{ organization_id: org, actor_id: partner.actor, role_id: ownerRole }, { organization_id: org, actor_id: tech.actor, role_id: technicianRole }]));
    for (const [who, name] of [[owner, 'Saint Owner'], [partner, 'Bwalya Partner'], [tech, 'Mutale Banda']]) ok(await admin.from('actors').update({ display_name: name }).eq('id', who.actor));
    const colleague = { ...partner, org }, mutale = { ...tech, org };
    const talk = async who => { const conversation = (await request(who, '/intelligence/ellie/conversations', 'POST', { title: 'Visit' }, 201)).conversation.id; return { conversation, ask: message => request(who, '/intelligence/ellie', 'POST', { message, conversationId: conversation }) }; };
    const { conversation, ask } = await talk(owner);
    const visits = async () => ok(await admin.from('field_service_orders').select('id,status,assigned_to,site_id,customer_id,scheduled_start,scheduled_end').eq('organization_id', org).order('created_at'));
    const operations = '/capability-operations/', evidence = [{ type: 'SERVICE_RECORD', reference: 'CI' }];

    const customer = (await request(owner, '/resources/customers', 'POST', { name: 'Chanda Mulenga', phone: '0970000001' })).customer;
    const site = (await request(owner, '/resources/sites', 'POST', { name: 'Chibombo farm', customerId: customer.id })).site;
    const asset = (await request(owner, '/resources/assets', 'POST', { siteId: site.id, customerId: customer.id, assetType: 'INVERTER', name: 'Inverter', manufacturer: 'Deye', model: 'SUN-5K', serialNumber: 'V-' + id().slice(0, 8) })).asset;
    assert.match((await ask('Book a visit for Chanda Mulenga tomorrow at 9 with Mutale')).inference.summary, /has no open job to visit for/, 'a visit belongs to a real job');
    const alert = (await request(owner, operations + 'monitoring/events', 'POST', { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title: 'Inverter not charging', severity: 'HIGH', observedAt: new Date().toISOString(), assetId: asset.id })).alert;
    const kase = (await request(owner, operations + 'monitoring/records/' + alert.id + '/case', 'POST', {})).case;

    // 1. She offers, and the next message can simply be the answer. She asks for what is missing and books nothing.
    assert.match((await ask('What is happening with Chanda Mulenga?')).inference.rationale, /I can get that visit booked/);
    const missing = await ask('Tomorrow at 9');
    assert.equal(missing.inference.summary, 'Who should go?'); assert.match(missing.inference.rationale, /Mutale Banda/); assert.equal(missing.actionProposals, undefined);
    const nobody = await ask('Kelvin'); assert.match(nobody.inference.summary, /Nobody called “Kelvin”/); assert.match(nobody.inference.rationale, /Mutale Banda/);
    assert.deepEqual(await visits(), []);
    const prepared = await ask('Book a visit for Chanda Mulenga tomorrow at 9 with Mutale');
    assert.equal(prepared.actionProposals?.length, 1, JSON.stringify(prepared)); assert.match(prepared.inference.rationale, /Nothing is booked yet/); assert.match(prepared.inference.rationale, /allowed two hours/);
    const action = prepared.actionProposals[0];
    assert.deepEqual({ ...action.target, scheduledStart: undefined, scheduledEnd: undefined }, { source: 'CUSTOMER_SUPPORT', sourceId: kase.id, sourceTitle: kase.title, customerName: 'Chanda Mulenga', siteId: site.id, siteName: 'Chibombo farm', technicianId: tech.actor, technicianName: 'Mutale Banda', scheduledStart: undefined, scheduledEnd: undefined });
    assert.match(action.target.scheduledStart, /T07:00:00.000Z$/, '9 in Lusaka'); assert.deepEqual(await visits(), []);

    // 2. Who may ask, and for what. A technician cannot send people, another business sees nothing, and a made-up visit is refused.
    await request(mutale, '/intelligence/ellie/conversations', 'POST', { title: 'Visit' }, 403);
    const { ask: outsiderAsk } = await talk(outsider);
    assert.ok(!(await outsiderAsk('Book a visit for Chanda Mulenga tomorrow at 9 with Mutale')).actionProposals);
    const binding = { capabilityKey: 'enerlectra.field_service', operationKey: 'book_site_visit' }, scope = { type: 'ORGANIZATION', key: 'FIELD_SERVICE' };
    const forge = async (who, target) => (await fetch(origin + '/api/actions', { method: 'POST', headers: { Authorization: 'Bearer ' + who.token, 'X-Organization-ID': org, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...binding, scope, target, idempotencyKey: id() }) })).status;
    for (const change of [{ siteName: 'Somewhere else' }, { technicianName: 'Someone else' }, { technicianId: outsider.actor, technicianName: 'CI' }, { sourceId: id() }, { customerName: 'Another person' }, { scheduledStart: new Date(Date.now() - 36e5).toISOString(), scheduledEnd: new Date(Date.now() + 36e5).toISOString() }]) {
      const status = await forge(owner, { ...action.target, ...change }); assert.ok(status >= 400 && status < 500, JSON.stringify(change) + ' ' + status);
    }
    assert.ok(await forge(mutale, action.target) >= 400, 'a technician cannot ask for one directly either');

    // 3. One colleague approves the exact values, once. Approval books it and sends it together.
    const handlers = createAgentStepHandlers(createEllieActionAdapters(admin)), lease = () => new Date(Date.now() + 600_000).toISOString();
    const begin = async (proposal, talkId = conversation) => {
      const path = '/intelligence/ellie/execution-requests/' + proposal.actionId, run = (await request(owner, path, 'POST', { conversationId: talkId }, 202)).runId, runToken = id();
      const work = async key => {
        const token = id();
        const row = ok(await admin.from('agent_runs').update({ status: 'RUNNING', lease_token: runToken, lease_expires_at: lease() }).eq('id', run).select('*').single());
        const step = ok(await admin.from('agent_steps').update({ status: 'RUNNING', lease_token: token, lease_expires_at: lease() }).eq('agent_run_id', run).eq('step_key', key).select('*').single());
        const outcome = await handlers[step.step_type]({ serviceDb: admin, run: row, step, signal: new AbortController().signal, assertActive: async () => {} });
        assert.equal(await finishAgentStep(admin, { runId: run, runLeaseToken: runToken, stepId: step.id, stepLeaseToken: token, status: outcome.status, output: outcome.output, errorCode: outcome.errorCode }), outcome.status);
        return { ...outcome, step, token };
      };
      const waiting = await work('approval'); assert.equal(waiting.status, 'WAITING_APPROVAL', JSON.stringify(waiting));
      ok(await admin.from('agent_runs').update({ status: 'WAITING_APPROVAL', lease_token: null, lease_expires_at: null }).eq('id', run));
      const approval = waiting.output.approvalRequestId;
      const approve = async expected => { const review = (await request(colleague, '/agent-approvals')).approvals.find(item => item.id === approval); return request(colleague, '/agent-approvals/' + approval + '/decision', 'POST', { decision: 'APPROVED', expectedActionTarget: review.expectedActionTarget }, expected); };
      const finish = async () => { assert.equal((await work('approval')).status, 'SUCCEEDED'); const done = await work('execute');
        assert.equal(await releaseAgentRun(admin, run, runToken, done.status === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED', { result: done.output, errorCode: done.errorCode }), true); return done; };
      return { run, approval, approve, finish, seen: () => request(owner, path) };
    };
    const first = await begin(action);
    assert.equal((await request(owner, '/agent-approvals')).approvals.find(item => item.id === first.approval).canApprove, false, 'nobody approves their own request');
    const refused = await owner.client.rpc('decide_agent_approval_with_target', { p_approval_id: first.approval, p_organization_id: org, p_decision: 'APPROVED', p_expected_action_target: action.target });
    assert.match(refused.error.message, /SEPARATION_OF_DUTIES/);
    const direct = await partner.client.from('actions').update({ status: 'AUTHORIZED', authorized_by_actor_id: partner.actor, authorized_at: new Date().toISOString() }).eq('id', action.actionId).select('id');
    assert.ok(direct.error || direct.data.length === 0, 'authorisation cannot skip the review');
    const review = (await request(colleague, '/agent-approvals')).approvals.find(item => item.id === first.approval);
    assert.deepEqual([review.title, review.canApprove, review.visitDetails.technicianName, review.visitDetails.siteName], ['Book and send a visit', true, 'Mutale Banda', 'Chibombo farm']);
    const decide = '/agent-approvals/' + first.approval + '/decision';
    await request(colleague, decide, 'POST', { decision: 'APPROVED' }, 422);
    await request(colleague, decide, 'POST', { decision: 'APPROVED', expectedActionTarget: { ...review.expectedActionTarget, technicianId: owner.actor } }, 409);
    await first.approve(200); assert.deepEqual(await visits(), [], 'approval alone books nothing');
    const executed = await first.finish(); assert.equal(executed.status, 'SUCCEEDED', JSON.stringify(executed));
    const [visit, ...extra] = await visits(); assert.equal(extra.length, 0);
    assert.deepEqual([visit.status, visit.assigned_to, visit.site_id, visit.customer_id, new Date(visit.scheduled_start).toISOString()], ['DISPATCHED', tech.actor, site.id, customer.id, action.target.scheduledStart]);
    const told = ok(await admin.from('visit_notifications').select('recipient_actor_id,change').eq('organization_id', org).eq('visit_id', visit.id));
    assert.deepEqual(told, [{ recipient_actor_id: tech.actor, change: 'ASSIGNED' }], 'the technician is told once');
    assert.equal(ok(await admin.from('communication_messages').select('id').eq('organization_id', org)).length, 0, 'the customer is not messaged');
    const forbidden = await partner.client.rpc('execute_ellie_book_site_visit', { p_organization_id: org, p_action_id: action.actionId, p_agent_run_id: first.run, p_agent_step_id: executed.step.id, p_run_lease_token: id(), p_step_lease_token: executed.token, p_execution_idempotency_key: 'agent:' + first.run + ':' + executed.step.id });
    assert.ok(forbidden.error, 'signed-in people cannot run Ellie’s side directly');
    assert.match((await ask('Book a visit for Chanda Mulenga tomorrow at 2pm with Mutale')).inference.summary, /already has a visit/);

    // 4. Two jobs, one technician, one time. Whoever is second is stopped, at the question, at the approval and at the booking.
    const jobs = []; for (const title of ['Battery check', 'Panel cleaning', 'Cable repair', 'Meter fault']) jobs.push((await request(owner, operations + 'CUSTOMER_SUPPORT/records', 'POST', { title, customerId: customer.id, siteId: site.id, category: 'FAULT' })).record);
    const which = await ask('Book a visit for Chanda Mulenga in two days');
    assert.match(which.inference.rationale, /Which one is the visit for/);
    const busy = await ask('Battery check tomorrow at 10 with Mutale');
    assert.ok(!busy.actionProposals, JSON.stringify(busy));
    const plan = async (title, when) => { await ask('Book a visit for Chanda Mulenga'); await ask(title); const reply = await ask(when); return reply; };
    const clash = await plan('Battery check', 'Tomorrow at 10 with Mutale');
    assert.match(clash.inference.summary, /Mutale Banda is already booked then/); assert.match(clash.inference.rationale, /Saint Owner/); assert.ok(!clash.actionProposals);
    const slots = []; for (const title of ['Battery check', 'Panel cleaning', 'Cable repair']) { const reply = await plan(title, 'Tomorrow at 2pm with Mutale'); assert.equal(reply.actionProposals?.length, 1, title + JSON.stringify(reply)); slots.push(await begin(reply.actionProposals[0])); }
    await slots[0].approve(200); await slots[1].approve(200);
    assert.equal((await slots[0].finish()).status, 'SUCCEEDED');
    const second = await slots[1].finish(); assert.deepEqual([second.status, second.errorCode], ['FAILED', 'NATIVE_VISIT_TECHNICIAN_BUSY']);
    const stopped = await slots[1].seen(); assert.deepEqual([stopped.executionStatus, stopped.errorCode, stopped.outcome], ['FAILED', 'NATIVE_VISIT_TECHNICIAN_BUSY', null]);
    const late = await slots[2].approve(409); assert.equal(late.code, 'NATIVE_VISIT_TECHNICIAN_BUSY'); assert.match(late.error, /another visit at that time/);
    assert.equal((await visits()).length, 2, 'only the first was booked');

    // 5. She follows it from the phone to the report, then to the job, then to the alert. A finished visit is not a fixed fault.
    const outcome = async run => { const { outcome: seen } = await run.seen(); return [seen.state, seen.summary]; };
    const move = (who, target, status) => request(who, operations + 'FIELD_SERVICE/records/' + target + '/outcome', 'PATCH', { status, outcome: 'CI ' + status, evidence });
    assert.match((await outcome(first))[1], /sent to Mutale Banda for .*not accepted it yet/); assert.equal((await first.seen()).verificationStatus, 'REQUIRED');
    for (const [status, words] of [['ACCEPTED', /accepted the visit/], ['EN_ROUTE', /on the way/], ['ON_SITE', /at the site/], ['IN_PROGRESS', /at the site/]]) { await move(mutale, visit.id, status); const [state, summary] = await outcome(first); assert.equal(state, 'WAITING'); assert.match(summary, words); }
    const reports = operations + 'field-service/' + visit.id + '/reports', report = id();
    await request(mutale, reports, 'POST', { id: report, workSummary: 'Reset the inverter and tested charging.', materialsDisposition: 'NONE_USED', materials: [], acknowledgement: { status: 'UNAVAILABLE', personName: null, note: 'Customer was away.', reference: null }, evidence: [{ type: 'VISIT_EVIDENCE', reference: 'photo 1' }], correctionReason: null });
    await request(mutale, reports + '/complete', 'POST', { reportId: report });
    let [state, summary] = await outcome(first); assert.equal(state, 'WAITING'); assert.match(summary, /Check the problem is really solved/);
    for (const status of ['IN_PROGRESS', 'RESOLVED']) await request(owner, operations + 'CUSTOMER_SUPPORT/records/' + kase.id + '/outcome', 'PATCH', { status, outcome: 'Charging again.', evidence });
    [state, summary] = await outcome(first); assert.equal(state, 'WAITING'); assert.match(summary, /alert behind it is still open/);
    await request(owner, operations + 'monitoring/records/' + alert.id + '/resolution', 'POST', { outcome: 'Charging again.', evidence });
    [state, summary] = await outcome(first); assert.equal(state, 'RESOLVED'); assert.match(summary, /equipment alert is closed too/);
    const other = (await visits()).find(row => row.id !== visit.id); await move(owner, other.id, 'CANCELLED');
    [state, summary] = await outcome(slots[0]); assert.equal(state, 'CHANGED'); assert.match(summary, /was cancelled.*not solved/);

    // 6. Work with no case of its own goes the same way, and finishing the visit finishes the work.
    const item = ok(await owner.client.from('work_items').insert({ organization_id: org, work_type: 'MAINTENANCE', title: 'Six month service', customer_id: customer.id, site_id: site.id, created_by_actor_id: owner.actor }).select('id').single());
    const service = await plan('Six month service', 'Tomorrow from 8 to 9 with me');
    assert.equal(service.actionProposals?.[0].target.source, 'WORK', JSON.stringify(service)); assert.equal(service.actionProposals[0].target.technicianId, owner.actor);
    const planned = await begin(service.actionProposals[0]); await planned.approve(200); assert.equal((await planned.finish()).status, 'SUCCEEDED');
    const mine = (await visits()).at(-1); for (const status of ['ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS']) await move(owner, mine.id, status);
    const done = id(), mineReports = operations + 'field-service/' + mine.id + '/reports';
    await request(owner, mineReports, 'POST', { id: done, workSummary: 'Six month service finished.', materialsDisposition: 'NONE_USED', materials: [], acknowledgement: { status: 'UNAVAILABLE', personName: null, note: 'Customer was away.', reference: null }, evidence: [{ type: 'VISIT_EVIDENCE', reference: 'photo 2' }], correctionReason: null });
    await request(owner, mineReports + '/complete', 'POST', { reportId: done });
    assert.equal(ok(await admin.from('work_items').select('status').eq('id', item.id).single()).status, 'COMPLETED');
    assert.equal((await outcome(planned))[0], 'RESOLVED');

    // 7. She learns how the work ended, from the business's own records, and prepares the next visit differently.
    const learn = async () => { ok(await admin.rpc('ellie_learn_organization', { p_organization_id: org })); return ok(await admin.from('intelligence_memories').select('scope_key,knowledge_type,statement,status,evidence_refs').eq('organization_id', org).eq('status', 'ACTIVE')); };
    const resultOf = (lessons, done) => lessons.find(row => row.scope_key === 'action-result:' + done.actionId), days = count => new Date(Date.now() - count * 86_400_000).toISOString();
    assert.equal(resultOf(await learn(), action), undefined, 'a repair finished today has not proved itself yet');
    ok(await admin.from('monitoring_alerts').update({ observed_at: days(11) }).eq('id', alert.id)); ok(await admin.from('customer_support_cases').update({ created_at: days(11) }).eq('id', kase.id));
    ok(await admin.from('field_service_orders').update({ resolved_at: days(9) }).in('id', [visit.id, mine.id]));
    let lessons = await learn();
    assert.match(resultOf(lessons, action).statement, /finished, the job is closed and no new problem was reported in the week after it/); assert.equal(resultOf(lessons, action).knowledge_type, 'OUTCOME');
    assert.equal(resultOf(lessons, service.actionProposals[0]), undefined, 'the person who asked also did the work and recorded it, so nobody else has confirmed it');
    assert.equal((await first.seen()).verificationStatus, 'REQUIRED', 'a lesson never stands in for a colleague’s check');
    assert.equal(ok(await admin.from('verifications').select('id').eq('organization_id', org)).length, 0);

    // The same unit fails again. The good result is corrected, the repair is remembered as one that did not last, and one fault stays one fault.
    const again = (await request(owner, operations + 'monitoring/events', 'POST', { sourceKey: 'staff', sourceEventId: id(), alertCode: 'F01', title: 'Not charging again', severity: 'HIGH', observedAt: new Date().toISOString(), assetId: asset.id })).alert;
    await request(owner, operations + 'monitoring/records/' + again.id + '/case', 'POST', {});
    lessons = await learn();
    assert.match(resultOf(lessons, action).statement, /finished, but a new problem was reported on the same equipment: “Not charging again”/);
    const returned = lessons.find(row => row.scope_key === 'repair-returned:' + asset.id);
    assert.match(returned.statement, /^Deye SUN-5K \(V-[^)]+\) had a new problem (8|9) days after a finished repair visit\.$/);
    assert.match(lessons.find(row => row.scope_key === 'asset-faults:' + asset.id).statement, /2 problems in the last 90 days \(2 alerts, 0 support cases/);
    const wiser = await plan('Not charging again', 'In three days at 9 with Mutale');
    assert.equal(wiser.actionProposals?.length, 1, JSON.stringify(wiser)); assert.match(wiser.inference.rationale, /after a finished repair visit\. Ask the technician to find the cause this time\./);

    // A visit that stopped is remembered against its job, until a person says the lesson is wrong.
    const trip = await plan('Meter fault', 'In three days at 1pm with Mutale'), locked = await begin(trip.actionProposals[0]);
    assert.doesNotMatch(trip.inference.rationale, /did not finish/);
    await locked.approve(200); assert.equal((await locked.finish()).status, 'SUCCEEDED');
    const tried = (await visits()).find(row => Date.parse(row.scheduled_start) === Date.parse(trip.actionProposals[0].target.scheduledStart));
    for (const status of ['ACCEPTED', 'EN_ROUTE', 'ON_SITE']) await move(mutale, tried.id, status);
    await request(mutale, operations + 'FIELD_SERVICE/records/' + tried.id + '/outcome', 'PATCH', { status: 'FAILED', outcome: 'The gate was locked.', evidence });
    const lesson = resultOf(await learn(), trip.actionProposals[0]); assert.equal(lesson.statement, 'The last visit for “Meter fault” did not finish: “The gate was locked”.');
    const retry = async () => (await plan('Meter fault', 'In four days at 1pm with Mutale')).inference.rationale;
    assert.match(await retry(), /“The gate was locked”\. Make sure that is sorted out first\./);
    const memory = ok(await admin.from('intelligence_memories').select('id').eq('organization_id', org).eq('scope_key', lesson.scope_key).single()).id;
    ok(await admin.rpc('ellie_record_memory_verdict', { p_organization_id: org, p_actor_id: owner.actor, p_memory_id: memory, p_verdict: 'REJECTED' }));
    assert.equal(resultOf(await learn(), trip.actionProposals[0]), undefined); assert.doesNotMatch(await retry(), /gate was locked/);
    assert.equal(ok(await admin.from('intelligence_memories').select('id').eq('organization_id', outsider.org).like('scope_key', 'action-result:%')).length, 0, 'nothing is learned about another business');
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
