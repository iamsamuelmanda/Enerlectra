#!/usr/bin/env node
// pawaPay sandbox end-to-end check. Sandbox only: it refuses to run against
// a live (production) connection and only ever calls api.sandbox.pawapay.io.
//
// Part 1, provider contract (needs PAWAPAY_SANDBOX_API_TOKEN):
//   Uses Enerlectra's own adapter against the real pawaPay sandbox. Verifies
//   the account, sends one deposit per network with the sandbox numbers that
//   complete, one that is declined, and waits for each to reach its final state.
//
// Part 2, through a deployed Enerlectra (optional, needs all of):
//   E2E_APP_URL         e.g. https://app.example.com (no trailing slash)
//   E2E_ACCESS_TOKEN    a signed-in user's access token for that app
//   E2E_ORGANIZATION_ID the organisation that owns the pawaPay connection
//   E2E_CONNECTION_ID   the pawaPay connection id
//   Requests a payment through the app, then waits for pawaPay's callback to
//   mark it paid WITHOUT asking the app to reconcile, so a pass proves the
//   callback URL, the callback handler and the payment list all work.
//
// Secrets come only from the environment (CI masked variables or a local
// shell). Nothing is printed except ids, statuses and pass or fail.
import crypto from 'node:crypto';
import process from 'node:process';
import {
  getPawapayDeposit, initiatePawapayDeposit, verifyPawapayAccount,
} from '../server/src/services/pawapayMobileMoneyAdapter.ts';

const token = process.env.PAWAPAY_SANDBOX_API_TOKEN;
const results = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function record(name, ok, detail = '') { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); }

async function waitForFinal(depositId, limitMs = 180_000) {
  const until = Date.now() + limitMs;
  let last = null;
  while (Date.now() < until) {
    last = await getPawapayDeposit({ token, environment: 'sandbox', depositId });
    if (last.found && last.localStatus !== 'pending') return last;
    await sleep(5000);
  }
  return last;
}

async function providerContract() {
  const { operators } = await verifyPawapayAccount({ token, environment: 'sandbox' });
  record('sandbox token verifies and lists Zambian networks', operators.length > 0, operators.join(','));
  const cases = [
    { operator: 'airtel', phone: '260973456789', expect: 'successful' },
    { operator: 'mtn', phone: '260763456789', expect: 'successful' },
    { operator: 'zamtel', phone: '260953456700', expect: 'successful' },
    { operator: 'airtel', phone: '260973456039', expect: 'failed', failureCode: 'PAYMENT_NOT_APPROVED' },
  ].filter(item => operators.includes(item.operator));
  for (const item of cases) {
    const depositId = crypto.randomUUID();
    const started = await initiatePawapayDeposit({ token, environment: 'sandbox', depositId, amountZmw: 1, phone: item.phone, operator: item.operator });
    record(`${item.operator} ${item.expect} deposit accepted`, started.initiationStatus === 'ACCEPTED', depositId);
    if (started.initiationStatus !== 'ACCEPTED') continue;
    const final = await waitForFinal(depositId);
    const ok = final?.localStatus === item.expect && (!item.failureCode || final.failureCode === item.failureCode);
    record(`${item.operator} deposit ends ${item.expect}`, ok, `${final?.providerStatus ?? 'no status'}${final?.failureCode ? ' ' + final.failureCode : ''}`);
    if (item.expect === 'successful') record(`${item.operator} amount and currency read back`, final?.amount === '1.00' && final?.currency === 'ZMW');
  }
  const duplicate = crypto.randomUUID();
  await initiatePawapayDeposit({ token, environment: 'sandbox', depositId: duplicate, amountZmw: 1, phone: '260973456789', operator: 'airtel' });
  const again = await initiatePawapayDeposit({ token, environment: 'sandbox', depositId: duplicate, amountZmw: 1, phone: '260973456789', operator: 'airtel' });
  record('the same depositId is not charged twice', again.initiationStatus === 'DUPLICATE_IGNORED');
}

async function throughTheApp() {
  const base = process.env.E2E_APP_URL;
  const headers = { authorization: 'Bearer ' + process.env.E2E_ACCESS_TOKEN, 'x-organization-id': process.env.E2E_ORGANIZATION_ID, 'content-type': 'application/json' };
  const connection = process.env.E2E_CONNECTION_ID;
  const api = async (method, path, body) => {
    const response = await fetch(base + '/api/integrations/connections/' + connection + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const before = await api('GET', '/pawapay/collections');
  if (before.body?.environment !== 'sandbox') { record('connection is a sandbox connection', false, 'refusing to continue'); return; }
  record('connection is a sandbox connection', true);
  const started = await api('POST', '/pawapay/collections', { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' });
  record('payment request accepted by the app', started.status === 201 && started.body?.status === 'pending', `HTTP ${started.status}`);
  if (started.status !== 201) return;
  const reference = started.body.reference;
  const until = Date.now() + 180_000;
  let row = null;
  while (Date.now() < until) {
    const list = await api('GET', '/pawapay/collections');
    row = list.body?.collections?.find(item => item.reference === reference) ?? null;
    if (row && row.status !== 'pending') break;
    await sleep(5000);
  }
  record('callback marked the payment paid in the app (no manual check)', row?.status === 'successful', row ? row.status : 'not listed');
  if (row?.status !== 'successful') {
    const checked = await api('GET', '/pawapay/collections/' + reference);
    record('manual status check reaches the final state', checked.body?.collection?.status === 'successful', checked.body?.providerStatus ?? `HTTP ${checked.status}`);
  }
}

if (!token) { console.error('PAWAPAY_SANDBOX_API_TOKEN is not set. Nothing was run.'); process.exit(2); }
try {
  await providerContract();
  const appVars = ['E2E_APP_URL', 'E2E_ACCESS_TOKEN', 'E2E_ORGANIZATION_ID', 'E2E_CONNECTION_ID'];
  if (appVars.every(name => process.env[name])) await throughTheApp();
  else console.log('SKIP  through-the-app check (set ' + appVars.join(', ') + ' to run it)');
} catch (error) {
  record('run completed', false, error instanceof Error ? error.message : 'unknown error');
}
const failed = results.filter(item => !item.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
