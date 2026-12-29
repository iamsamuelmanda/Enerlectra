import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runPaygoTokenWatch, DEFAULT_TOKEN_DEADLINE_MINUTES } from '../server/src/services/paygoTokenWatch.ts';
import { composePaygoPaymentReceived } from '../server/src/services/customerNotices.ts';

test('the token watch asks the database to open cases after the deadline', async () => {
  const calls = [];
  const db = { rpc: async (name, args) => { calls.push([name, args]); return { data: 2, error: null }; } };
  assert.deepEqual(await runPaygoTokenWatch(db, {}), { opened: 2, minutes: DEFAULT_TOKEN_DEADLINE_MINUTES });
  assert.deepEqual(calls[0], ['paygo_watch_unserved_payments', { p_minutes: 15 }]);
  assert.equal((await runPaygoTokenWatch(db, { PAYGO_TOKEN_DEADLINE_MINUTES: '30' })).minutes, 30);
  assert.equal((await runPaygoTokenWatch(db, { PAYGO_TOKEN_DEADLINE_MINUTES: 'soon' })).minutes, 15, 'A bad setting falls back to 15 minutes');
  await assert.rejects(runPaygoTokenWatch({ rpc: async () => ({ data: null, error: { message: 'x' } }) }, {}), /PAYGO_TOKEN_WATCH_FAILED/);
});

test('the customer is told their payment arrived, but not after the token went out', () => {
  const notice = composePaygoPaymentReceived({ customerName: 'Chanda Mulenga', organizationName: 'Renwasol', amount: 100, currency: 'ZMW', tokenSent: false });
  assert.equal(notice.text, 'Hello Chanda Mulenga, this is Renwasol. We have recorded your payment of ZMW 100.00. Token delivery has not been confirmed. Please reply if you need help.');
  assert.deepEqual(notice.templateParameters, ['Chanda Mulenga', 'Renwasol', 'ZMW 100.00']);
  assert.throws(() => composePaygoPaymentReceived({ customerName: 'Chanda', organizationName: 'Renwasol', amount: 100, currency: 'ZMW', tokenSent: true }), /TOKEN_ALREADY_SENT/);
});

test('the watch is wired into the server and can be switched off', async () => {
  const index = await readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  assert.match(index, /startPaygoTokenWatch\(supabase/);
  const service = await readFile(new URL('../server/src/services/paygoTokenWatch.ts', import.meta.url), 'utf8');
  assert.match(service, /PAYGO_TOKEN_WATCH_DISABLED/);
});
