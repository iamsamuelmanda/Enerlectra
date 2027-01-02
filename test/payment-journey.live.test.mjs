// The whole life of a payment, on a real throwaway database with a simulated pawaPay. No provider is contacted,
// no money moves. Runs only on the throwaway stack: it never writes to the shared hosted test project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { createCollectionsRouter } from '../server/src/routes/collections.ts';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';
import { createPawapayConnectionsRouter } from '../server/src/routes/pawapayConnections.ts';
import { createPawapayIngressRouter } from '../server/src/routes/pawapayIngress.ts';
import { createIntegrationIngressRouter } from '../server/src/routes/integrationIngress.ts';
import { runPaymentWatch } from '../server/src/services/providerPayments.ts';
import { encryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';
import { loadNativeOperationalEvidence } from '../server/src/platform/intelligence/native-operational-evidence.ts';
import { SANDBOX_TOKEN, fakePawapay } from './support/fake-pawapay.mjs';
import { ISOLATED_TEST_ORIGIN, assertTestDatabase } from './support/test-database.mjs';

const throwaway = process.env.SUPABASE_TEST_MODE === 'isolated' && process.env.SUPABASE_TEST_URL === ISOLATED_TEST_ORIGIN;
const PAYS = '0973456789', DECLINES = '0973456039';

test('payments: asked, confirmed, settled, reconciled and receipted once, whichever provider or statement reports them', { skip: !throwaway, timeout: 300_000 }, async t => {
  const local = process.env.ONBOARDING_TEST_API_URL, url = process.env.SUPABASE_TEST_URL;
  assertTestDatabase(url); assert.equal(local, 'http://127.0.0.1:4173');
  const plain = { auth: { persistSession: false, autoRefreshToken: false } };
  const service = () => createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, plain);
  const admin = service(), session = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, plain);
  const ok = async query => { const result = await query; assert.ifError(result.error); return result.data; };
  const run = randomUUID(), users = [], orgs = [], savedKey = process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY;
  process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  const pawapay = fakePawapay(), env = { PAWAPAY_ALLOW_PRODUCTION: 'true', PAWAPAY_PRODUCTION_ENABLED: 'true' };
  const options = { fetchImpl: pawapay.fetchImpl, env };
  const app = express();
  // Provider signatures cover the raw body, kept the same way as on the real server.
  app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  app.use('/api/integrations', createIntegrationIngressRouter(admin));
  app.use('/api/integrations', createPawapayIngressRouter(admin, options));
  app.use('/api/integrations/connections', createPawapayConnectionsRouter(service(), admin, options));
  app.use('/api/collections', createCollectionsRouter(service(), admin, options));
  app.use('/api/capability-operations', createCapabilityOperationsRouter(service(), admin));
  const listening = await new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
  const mine = 'http://127.0.0.1:' + listening.address().port;
  const request = async (base, who, org, method, path, data, expected = [200]) => {
    const response = await fetch(base + '/api' + path, { method, headers: { ...(who ? { Authorization: 'Bearer ' + who.token } : {}), 'Content-Type': 'application/json', ...(org ? { 'X-Organization-ID': org } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const text = await response.text(); let body = null; try { body = JSON.parse(text); } catch { /* a bare status */ }
    assert.ok([].concat(expected).includes(response.status), method + ' ' + path + ': HTTP ' + response.status + ' ' + text.slice(0, 200));
    return body;
  };
  const person = async name => {
    const identity = { email: 'enerlectra-payments-ci-' + name + '-' + run + '@example.invalid', password: 'CI!SyntheticAa9-' + run };
    const { user } = await ok(admin.auth.admin.createUser({ ...identity, email_confirm: true })); users.push(user.id);
    return { ...identity, token: (await ok(session.auth.signInWithPassword(identity))).session.access_token };
  };
  const business = async (who, name) => {
    const id = (await request(local, who, null, 'POST', '/onboarding/organizations', { name, intent: 'OWNER' }, 201)).organization.id; orgs.push(id);
    const on = new Set(['CUSTOMER_MANAGEMENT', 'COLLECTIONS', 'PAYMENT_RECONCILIATION', 'CUSTOMER_SUPPORT', 'SALES']);
    await request(local, who, id, 'PUT', '/organization/context', { profileName: 'CI payments', profileConfiguration: {}, capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({ key, status: on.has(key) ? 'ENABLED' : 'DISABLED', configuration: {} })) });
    return id;
  };
  try {
    const owner = await person('owner'), finance = await person('finance'), stranger = await person('other');
    const org = await business(owner, 'CI Payments ' + run), otherOrg = await business(stranger, 'CI Payments Other ' + run);
    const invited = await request(local, owner, org, 'POST', '/organization/members/invitations', { email: finance.email, roleKey: 'FINANCE' }, 201);
    await request(local, finance, null, 'POST', '/organization/members/invitations/accept', { token: invited.invitation.token });
    const as = (method, path, data, expected) => request(mine, finance, org, method, path, data, expected);
    const { customer } = await request(local, owner, org, 'POST', '/resources/customers', { name: 'Synthetic payer', phone: PAYS }, 201);
    const connect = async (who, where) => {
      const { connection } = await request(mine, who, where, 'POST', '/integrations/connections/pawapay', { connectorKey: 'pawapay', displayName: 'CI pawaPay', allowCollections: true }, 201);
      await request(mine, who, where, 'PUT', '/integrations/connections/' + connection.id + '/pawapay/credentials', { apiToken: SANDBOX_TOKEN, environment: 'sandbox' });
      await request(mine, who, where, 'POST', '/integrations/connections/' + connection.id + '/pawapay/verify', {});
      return connection.id;
    };
    const account = await connect(owner, org);
    // The provider is simulated either way. "Live" here means the records must be treated as real money.
    const live = () => ok(admin.from('integration_mobile_money_collections').update({ environment: 'production' }).eq('organization_id', org).eq('environment', 'sandbox'));
    const owe = async amountDue => (await as('POST', '/collections/obligations', { customerId: customer.id, description: 'CI invoice ' + amountDue, amountDue, currency: 'ZMW' }, 201)).obligation.id;
    const owed = id => ok(admin.from('collection_obligations').select('amount_allocated,status').eq('id', id).single());
    const view = id => as('GET', '/collections/payment-options?obligationId=' + id);
    const ask = (id, amount, extra = {}, expected = 202) => as('POST', '/collections/obligations/' + id + '/payment-requests', { requestKey: randomUUID(), connectionId: account, amount, phone: PAYS, operator: 'airtel', ...extra }, expected);
    const check = (attemptId, expected) => as('POST', '/collections/payment-requests/' + attemptId + '/check', {}, expected);
    const checks = filter => { let query = admin.from('payment_reconciliation_cases').select('*').eq('organization_id', org); for (const [key, value] of Object.entries(filter)) query = query.eq(key, value); return ok(query); };
    const reference = async attemptId => (await ok(admin.from('collection_attempts').select('provider_reference').eq('id', attemptId).single())).provider_reference;
    const callback = (depositId, connection = account, expected = 200) => request(mine, null, null, 'POST', '/integrations/mobile-money/pawapay/' + connection, { depositId, status: 'COMPLETED', amount: '999999' }, expected);
    const statement = rows => as('POST', '/capability-operations/payment-reconciliation/import', { batchId: randomUUID(), fileName: 'ci-statement.csv', rows });
    const findings = async id => (await as('GET', '/capability-operations/PAYMENT_RECONCILIATION/records?recordId=' + id)).records[0].findings.map(item => item.code);
    const paid = async (id, amount, extra) => { const { request: sent } = await ask(id, amount, extra); await live(); const ref = await reference(sent.attemptId); await callback(ref); await callback(ref); return { attemptId: sent.attemptId, ref }; };

    await t.test('an invoice: what the customer approves on their phone comes off that invoice', async () => {
      const sales = (method, path, data, expected) => request(local, owner, org, method, '/sales' + path, data, expected);
      const raised = (await sales('POST', '/invoices', { id: randomUUID(), customerId: customer.id, lines: [{ description: 'CI battery', quantity: 1, unitPrice: 300, taxRate: 0 }] }, 201)).invoice;
      const now = async () => { const { invoice } = await sales('GET', '/invoices/' + raised.id); return [Number(invoice.paid), Number(invoice.outstanding), invoice.paymentStatus]; };
      const id = (await sales('GET', '/invoices/' + raised.id)).invoice.collection_obligation_id;
      const { request: sent } = await ask(id, 100);
      assert.deepEqual(await now(), [0, 300, 'UNPAID'], 'asking is not being paid');
      await live(); const ref = await reference(sent.attemptId); await callback(ref); await callback(ref); await callback(ref);
      assert.deepEqual(await now(), [100, 200, 'PART_PAID']);
      await paid(id, 200);
      assert.deepEqual(await now(), [300, 0, 'PAID']);
      assert.deepEqual([(await view(id)).amountLeft, (await view(id)).options.length], [0, 0], 'nobody is asked again for a paid invoice');
    });
    await t.test('pending, then confirmed: a repeated or forged notification changes nothing', async () => {
      const id = await owe(500), options = await view(id);
      assert.deepEqual(options.options.map(item => [item.connectionId, item.testMoney]), [[account, true]]);
      assert.equal(options.amountLeft, 500); assert.equal(options.phone, PAYS);
      const requestKey = randomUUID(), before = pawapay.deposits.size;
      const [first, second] = await Promise.all([ask(id, 200, { requestKey }, [200, 202]), ask(id, 200, { requestKey }, [200, 202])]);
      assert.equal(first.request.attemptId, second.request.attemptId, 'pressing twice is one request');
      assert.equal(pawapay.deposits.size, before + 1);
      assert.equal((await ask(id, 100, {}, 409)).code, 'PAYMENT_REQUEST_ALREADY_WAITING');
      await live();
      const ref = await reference(first.request.attemptId);
      await callback(ref); // The provider is still processing, whatever the message claims.
      assert.deepEqual(await owed(id), { amount_allocated: 0, status: 'OPEN' });
      await Promise.all([callback(ref), callback(ref), check(first.request.attemptId)]);
      await callback(ref);
      assert.deepEqual(await owed(id), { amount_allocated: 200, status: 'PARTIALLY_PAID' }, 'counted once, at the real amount');
      const [made, ...more] = await checks({ collection_obligation_id: id });
      assert.equal(more.length, 0); assert.equal(made.customer_id, customer.id); assert.equal(made.status, 'OPEN', 'paid is not settled');
      assert.equal((await view(id)).requests[0].status, 'SUCCEEDED');
      assert.equal((await as('POST', '/capability-operations/payment-reconciliation/records/' + made.id + '/apply', {})).allocation.idempotent, true);
      assert.equal((await owed(id)).amount_allocated, 200);

      // Settlement: the provider keeps its fee, and the customer does not owe it.
      const row = { providerTransactionReference: made.provider_transaction_reference, transactionAmount: 200, currency: 'ZMW', feeAmount: 5 };
      assert.equal((await statement([row])).verified, 1); assert.equal((await statement([row])).skipped, 1);
      const [settled] = await checks({ id: made.id });
      assert.deepEqual([settled.status, Number(settled.settlement_amount), Number(settled.provider_fee_amount)], ['MATCHED', 195, 5]);
      assert.equal((await owed(id)).amount_allocated, 200); assert.deepEqual(await findings(made.id), []);
      const { records } = await as('GET', '/capability-operations/customers/' + customer.id + '/payments');
      const receipt = records.find(item => item.id === made.id);
      assert.deepEqual([receipt.confirmedByProvider, receipt.testMoney, receipt.applied], [true, false, true]);
      await as('POST', '/capability-operations/customers/' + customer.id + '/payments/' + made.id + '/receipts', { channel: 'STAFF_SHARE', requestId: randomUUID() }, [200, 201]);

      // Reversal: reported, noticed, then corrected by a person, once.
      const { providerTransactionReference, transactionAmount, currency } = row;
      assert.equal((await statement([{ providerTransactionReference, transactionAmount, currency, transactionStatus: 'REVERSED' }])).reversed, 1);
      assert.equal((await owed(id)).amount_allocated, 200, 'a file never changes a balance'); assert.deepEqual(await findings(made.id), ['REVERSED']);
      const undo = () => as('POST', '/capability-operations/payment-reconciliation/records/' + made.id + '/reverse-allocation', { note: 'CI reversal checked with provider' });
      await undo(); await undo();
      assert.deepEqual(await owed(id), { amount_allocated: 0, status: 'OPEN' }); assert.deepEqual(await findings(made.id), []);
      const events = await ok(admin.from('collection_events').select('event_type').eq('obligation_id', id));
      assert.equal(events.filter(item => item.event_type === 'PAYMENT_REVERSED').length, 1);
      assert.equal((await view(id)).requests.find(item => item.status === 'SUCCEEDED').reversed, true, 'a reversed payment no longer reads as paid');
      // A name another business already uses is explained, not reported as a failure code.
      const taken = await admin.from('organizations').select('name').eq('id', org).single();
      const again = await fetch(local + '/api/onboarding/organizations', { method: 'POST', headers: { authorization: 'Bearer ' + stranger.token, 'content-type': 'application/json' }, body: JSON.stringify({ name: taken.data.name, intent: 'OWNER' }) });
      assert.equal(again.status, 409); assert.equal((await again.json()).code, 'ORGANIZATION_NAME_TAKEN');
    });

    await t.test('failed: nothing is owed less, the reason is kept, and the customer can be asked again', async () => {
      const id = await owe(80), { request: sent } = await ask(id, 80, { phone: DECLINES });
      const ref = await reference(sent.attemptId);
      await callback(ref); await callback(ref);
      const [latest] = (await view(id)).requests;
      assert.deepEqual([latest.status, latest.failureReason], ['FAILED', 'PAYMENT_NOT_APPROVED']);
      assert.equal((await owed(id)).amount_allocated, 0); assert.equal((await checks({ collection_obligation_id: id })).length, 0);
      await ask(id, 80);
    });

    await t.test('test money never reduces a balance or becomes a receipt', async () => {
      const id = await owe(90), { request: sent } = await ask(id, 90), ref = await reference(sent.attemptId);
      await callback(ref); await callback(ref);
      assert.equal((await owed(id)).amount_allocated, 0);
      const [made] = await checks({ collection_obligation_id: id });
      assert.match(made.title, /^Test payment/); assert.deepEqual(await findings(made.id), ['TEST_MONEY']);
      await admin.from('payment_reconciliation_cases').update({ status: 'MATCHED', settlement_amount: 90 }).eq('id', made.id);
      assert.equal((await as('POST', '/capability-operations/payment-reconciliation/records/' + made.id + '/apply', {}, 409)).code, 'PAYMENT_APPLY_TEST_MONEY');
      await as('POST', '/capability-operations/customers/' + customer.id + '/payments/' + made.id + '/receipts', { channel: 'STAFF_SHARE', requestId: randomUUID() }, 409);
      // Finished while the database change was arriving, before requests were labelled: the account says it was a test.
      const early = await owe(40), { request: old } = await ask(early, 40), oldRef = await reference(old.attemptId);
      await ok(admin.from('integration_mobile_money_collections').update({ environment: null, status: 'successful', completed_at: new Date().toISOString(), initiated_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq('reference', oldRef));
      await runPaymentWatch(admin, { ...options, limit: 200 });
      assert.deepEqual(await owed(early), { amount_allocated: 0, status: 'OPEN' });
      assert.match((await checks({ collection_obligation_id: early }))[0].title, /^Test payment/);
    });

    await t.test('duplicates: a staff note or statement line and the provider’s answer are one payment', async () => {
      const id = await owe(300), { request: sent } = await ask(id, 120); await live();
      const ref = await reference(sent.attemptId), network = 'ptx-' + ref.slice(0, 8);
      await request(mine, owner, org, 'POST', '/capability-operations/customers/' + customer.id + '/payments', { requestId: randomUUID(), obligationId: id, amount: 120, currency: 'ZMW', paidAt: new Date(Date.now() - 60_000).toISOString(), method: 'MOBILE_MONEY', providerKey: 'airtel', merchantReference: 'CI-MERCHANT', paymentReference: network }, [200, 201]);
      await callback(ref); await callback(ref);
      const made = await checks({ collection_obligation_id: id });
      assert.equal(made.length, 1); assert.ok(made[0].details.staffRecording && made[0].details.providerConfirmation);
      assert.equal((await owed(id)).amount_allocated, 120);
      const early = await owe(60), { request: other } = await ask(early, 60); await live();
      const otherRef = await reference(other.attemptId), otherNetwork = 'ptx-' + otherRef.slice(0, 8);
      assert.equal((await statement([{ providerTransactionReference: otherNetwork, transactionAmount: 60, currency: 'ZMW' }])).imported, 1);
      await callback(otherRef); await callback(otherRef);
      assert.equal((await checks({ provider_transaction_reference: otherNetwork })).length, 1);
      assert.deepEqual(await owed(early), { amount_allocated: 60, status: 'PAID' });
    });

    await t.test('mobile money typed in small letters or with spaces is still the one payment', async () => {
      const typed = network => network.toUpperCase().replace('-', ' - ');
      const id = await owe(300), { request: sent } = await ask(id, 110); await live();
      const ref = await reference(sent.attemptId), network = 'ptx-' + ref.slice(0, 8);
      await request(mine, owner, org, 'POST', '/capability-operations/customers/' + customer.id + '/payments', { requestId: randomUUID(), obligationId: id, amount: 110, currency: 'ZMW', paidAt: new Date(Date.now() - 60_000).toISOString(), method: 'MOBILE_MONEY', providerKey: 'airtel', merchantReference: 'CI-MERCHANT-2', paymentReference: typed(network) }, [200, 201]);
      const again = await request(mine, owner, org, 'POST', '/capability-operations/customers/' + customer.id + '/payments', { requestId: randomUUID(), obligationId: id, amount: 110, currency: 'ZMW', paidAt: new Date(Date.now() - 60_000).toISOString(), method: 'MOBILE_MONEY', providerKey: 'airtel', merchantReference: 'CI-MERCHANT-2', paymentReference: network }, 409);
      assert.equal(again.code, 'STAFF_PAYMENT_REFERENCE_CONFLICT', 'noting it again is refused, however it is typed');
      await callback(ref); await callback(ref);
      const made = await checks({ collection_obligation_id: id });
      assert.equal(made.length, 1); assert.ok(made[0].details.staffRecording && made[0].details.providerConfirmation);
      assert.equal((await owed(id)).amount_allocated, 110);
      const other = await owe(45), { request: second } = await ask(other, 45); await live();
      const otherRef = await reference(second.attemptId), otherNetwork = 'ptx-' + otherRef.slice(0, 8);
      const line = await statement([{ providerTransactionReference: typed(otherNetwork), transactionAmount: 45, currency: 'ZMW' }]); assert.equal(line.imported, 1, JSON.stringify(line));
      await callback(otherRef); await callback(otherRef);
      assert.equal((await checks({ collection_obligation_id: other })).length, 1); assert.deepEqual(await owed(other), { amount_allocated: 45, status: 'PAID' });
      assert.equal((await statement([{ providerTransactionReference: otherNetwork, transactionAmount: 45, currency: 'ZMW' }])).imported, 0, 'the same line typed another way adds nothing');
    });

    await t.test('paid another way first: the money is kept for a person to resolve', async () => {
      const id = await owe(70), { request: sent } = await ask(id, 70); await live();
      const { attempt } = await as('POST', '/collections/obligations/' + id + '/attempts', { amountRequested: 70, currency: 'ZMW', channel: 'CASH', idempotencyKey: randomUUID() }, [200, 201]);
      await as('POST', '/collections/obligations/' + id + '/confirm-payment', { attemptId: attempt.id, paymentReference: 'CASH-' + run, amount: 70, currency: 'ZMW', confirmedAt: new Date().toISOString() }, [200, 201]);
      const ref = await reference(sent.attemptId); await callback(ref); await callback(ref);
      assert.equal((await owed(id)).amount_allocated, 70);
      const [made] = await checks({ collection_obligation_id: id });
      assert.ok((await findings(made.id)).includes('PAID_TOO_MUCH'));
      assert.equal((await view(id)).requests[0].status, 'REVIEW_REQUIRED');
    });

    await t.test('short settlement is explained, then matched with the fee', async () => {
      const id = await owe(100), { ref } = await paid(id, 100), [made] = await checks({ collection_obligation_id: id });
      const network = 'ptx-' + ref.slice(0, 8);
      assert.equal((await statement([{ providerTransactionReference: network, transactionAmount: 100, currency: 'ZMW', settlementReference: 'SET-1', settlementAmount: 97 }])).review, 1);
      const again = settlementAmount => statement([{ providerTransactionReference: network, transactionAmount: 100, currency: 'ZMW', settlementReference: 'SET-1', settlementAmount }]);
      assert.equal((await again(97)).skipped, 1, 'the same line again changes nothing');
      assert.equal((await again(90)).review, 1, 'a statement that disagrees is never passed off as a duplicate');
      assert.deepEqual(await findings(made.id), ['SETTLED_SHORT']);
      const review = feeAmount => ({ decision: 'MATCHED', settlementReference: 'SET-1', settlementAmount: 97, feeAmount, currency: 'ZMW', note: 'CI review', evidenceReference: 'CI statement' });
      await as('POST', '/capability-operations/payment-reconciliation/records/' + made.id + '/reconcile', review(2), 422);
      await as('POST', '/capability-operations/payment-reconciliation/records/' + made.id + '/reconcile', review(3), [200, 201]);
      assert.deepEqual(await findings(made.id), []);
      // Statement lines may carry the number Enerlectra gave the provider instead of the network's own.
      const other = await owe(40), second = await paid(other, 40);
      assert.equal((await statement([{ providerTransactionReference: second.ref, transactionAmount: 40, currency: 'ZMW' }])).verified, 1);
      assert.equal((await statement([{ providerTransactionReference: second.ref, transactionAmount: 41, currency: 'ZMW' }])).review, 1);
    });

    await t.test('a lost notification is found by the background check; an unknown request can be stopped', async () => {
      const id = await owe(30), { request: sent } = await ask(id, 30); await live();
      const ref = await reference(sent.attemptId), later = () => Date.now() + 6 * 60_000;
      const ours = { ...options, limit: 100 };
      await ok(admin.from('integration_mobile_money_collections').update({ last_reconciled_at: null, initiated_at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq('reference', ref));
      await runPaymentWatch(admin, ours); await runPaymentWatch(admin, { ...ours, now: later() });
      assert.deepEqual(await owed(id), { amount_allocated: 30, status: 'PAID' });
      const lost = await owe(20), { request: gone } = await ask(lost, 20), goneRef = await reference(gone.attemptId), saved = pawapay.deposits.get(goneRef);
      pawapay.deposits.delete(goneRef);
      assert.equal((await as('POST', '/collections/payment-requests/' + gone.attemptId + '/stop-waiting', {}, 409)).code, 'PAYMENT_STILL_WAITING');
      await ok(admin.from('integration_mobile_money_collections').update({ environment: 'production', initiated_at: new Date(Date.now() - 20 * 60_000).toISOString() }).eq('reference', goneRef));
      assert.equal((await check(gone.attemptId)).request.canStopWaiting, true);
      await as('POST', '/collections/payment-requests/' + gone.attemptId + '/stop-waiting', {});
      // It turns up paid after all: never lost, never silently applied.
      pawapay.deposits.set(goneRef, saved); await callback(goneRef); await callback(goneRef);
      assert.equal((await checks({ collection_obligation_id: lost })).length, 1);
    });

    await t.test('each business reaches only its own account, requests and payments', async () => {
      const id = await owe(50), { request: sent } = await ask(id, 50), ref = await reference(sent.attemptId);
      const theirs = await connect(stranger, otherOrg);
      const other = (method, path, data, expected) => request(mine, stranger, otherOrg, method, path, data, expected);
      await other('GET', '/collections/payment-options?obligationId=' + id, undefined, 404);
      // A page asks for all its amounts owed together: the same answers as one at a time, and never another business's.
      const second = await owe(20), together = ids => '/collections/payment-options?obligationIds=' + ids.join(',');
      const { views } = await as('GET', together([id, second]));
      assert.deepEqual(views, { [id]: await view(id), [second]: await view(second) });
      assert.equal(views[id].requests.length, 1); assert.equal(views[second].requests.length, 0, 'a request stays with its own amount');
      assert.deepEqual((await other('GET', together([id, second]))).views, {});
      await as('GET', together(Array.from({ length: 21 }, () => randomUUID())), undefined, 400);
      await as('GET', together([id, 'x']), undefined, 400);
      await other('POST', '/collections/payment-requests/' + sent.attemptId + '/check', {}, 404);
      await other('POST', '/collections/obligations/' + id + '/payment-requests', { requestKey: randomUUID(), connectionId: theirs, amount: 50, phone: PAYS, operator: 'airtel' }, 404);
      const [mineOwed] = [await owe(15)];
      await ask(mineOwed, 15, { connectionId: theirs }, 409);
      await callback(ref, theirs, 404);
      await request(mine, stranger, org, 'GET', '/collections/payment-options?obligationId=' + id, undefined, [401, 403]);
      const direct = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, { ...plain, global: { headers: { Authorization: 'Bearer ' + finance.token } } });
      assert.ok((await direct.rpc('post_provider_collection', { p_org: org, p_connection: account, p_reference: ref, p_environment: 'production', p_test_balance: true })).error, 'a signed-in browser cannot post a payment itself');
      assert.ok((await direct.rpc('reserve_payment_request', { p_org: org, p_obligation: id, p_actor: randomUUID(), p_connection: account, p_reference: 'x', p_amount: 1, p_phone: '260973456789', p_operator: 'airtel', p_environment: 'sandbox' })).error);
    });

    await t.test('Lenco feeds the same path: unsigned, wrong-amount and late messages change nothing', async () => {
      const secret = 'ci-lenco-' + run, id = await owe(65), lenco = await ok(admin.from('integration_connections').insert({ organization_id: org, connector_key: 'ci-lenco', provider_key: 'LENCO_MOBILE_MONEY', display_name: 'CI Lenco', status: 'ACTIVE',
        access_scopes: { read: true }, configuration: { environment: 'production' }, credential_ciphertext: encryptConnectorCredentials({ api_token: secret, secret_key: secret }) }).select('id').single());
      const ref = 'ci-lenco-' + run.slice(0, 8), actor = (await ok(admin.from('collection_obligations').select('created_by').eq('id', id).single())).created_by;
      await ok(admin.rpc('reserve_payment_request', { p_org: org, p_obligation: id, p_actor: actor, p_connection: lenco.id, p_reference: ref, p_amount: 65, p_phone: '260973456789', p_operator: 'airtel', p_environment: 'production' }));
      const send = async (status, amount, sign = true) => {
        const body = JSON.stringify({ event: 'collection.' + status, data: { reference: ref, status, amount, currency: 'ZMW', lencoReference: 'LEN-' + run.slice(0, 8), completedAt: new Date().toISOString() } });
        const key = createHash('sha256').update(secret).digest('hex');
        return (await fetch(mine + '/api/integrations/mobile-money/lenco', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lenco-signature': sign ? createHmac('sha512', key).update(body).digest('hex') : 'bad' }, body })).status;
      };
      assert.equal(await send('successful', '65.00', false), 401);
      await send('successful', '6.50'); assert.equal((await owed(id)).amount_allocated, 0);
      assert.equal(await send('successful', '65.00'), 200); assert.equal(await send('successful', '65.00'), 200); await send('failed', '65.00');
      assert.deepEqual(await owed(id), { amount_allocated: 65, status: 'PAID' });
      assert.equal((await checks({ collection_obligation_id: id })).length, 1);
    });

    await t.test('Ellie sees what is proven and what is not', async () => {
      const { evidence } = await loadNativeOperationalEvidence(admin, org, ['payments.manage', 'customer.read'], ['PAYMENT_RECONCILIATION', 'COLLECTIONS']);
      const payments = evidence.filter(item => item.metadata.sourceKey === 'PAYMENT_RECONCILIATION');
      assert.ok(payments.length); assert.ok(payments.every(item => /Never say a payment succeeded/.test(item.metadata.paymentInterpretation)));
      assert.ok(payments.some(item => item.metadata.confirmedByProvider === true));
      const all = await checks({});
      for (const item of payments) if (all.find(row => row.id === item.metadata.recordId)?.details.providerConfirmation?.testMoney) assert.equal(item.metadata.confirmedByProvider, false);
      assert.ok(evidence.some(item => item.metadata.sourceKey === 'COLLECTIONS'), 'the finance role is enough');
    });
  } finally {
    await new Promise(resolve => listening.close(resolve));
    if (savedKey === undefined) delete process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY; else process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = savedKey;
    // The database is thrown away with the stack. Stop these sign-ins now all the same.
    for (const id of users) await admin.auth.admin.updateUserById(id, { ban_duration: '876000h' });
  }
});
