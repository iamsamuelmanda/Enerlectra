// Controlled tests for the pawaPay operator-owned collection flow.
// Evidence state: controlled-tested (synthetic fixtures). pawaPay itself is a
// local fake that follows the v2 API documentation; nothing here reaches the
// real pawaPay sandbox. See scripts/pawapay-sandbox-e2e.mjs for that.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');

const adapter = await import('../server/src/services/pawapayMobileMoneyAdapter.ts');
const { createPawapayConnectionsRouter } = await import('../server/src/routes/pawapayConnections.ts');
const { createPawapayIngressRouter } = await import('../server/src/routes/pawapayIngress.ts');
const { decryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
const { getMarketplaceProvider, listMarketplaceProviders } = await import('../server/src/services/integrationMarketplaceCatalog.ts');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const SANDBOX_TOKEN = 'sandbox-token-for-tests-only-0123456789';

// ---------------------------------------------------------------- fake database
class FakeQuery {
  constructor(db, table) { Object.assign(this, { db, table, mode: 'select', payload: null, options: null, filters: [], wantRows: false, limitN: null, orderBy: null }); }
  select() { this.wantRows = true; return this; }
  insert(row) { this.mode = 'insert'; this.payload = row; return this; }
  upsert(row, options) { this.mode = 'upsert'; this.payload = row; this.options = options; return this; }
  update(values) { this.mode = 'update'; this.payload = values; return this; }
  eq(column, value) { this.filters.push([column, value]); return this; }
  order(column, { ascending }) { this.orderBy = [column, ascending]; return this; }
  limit(n) { this.limitN = n; return this; }
  maybeSingle() { return this.run('maybe'); }
  single() { return this.run('single'); }
  then(resolve, reject) { return this.run('many').then(resolve, reject); }
  matches(row) { return this.filters.every(([c, v]) => row[c] === v); }
  async run(shape) {
    const rows = this.db.tables[this.table] ??= [];
    if (this.db.failNext?.[this.table + ':' + this.mode]) { delete this.db.failNext[this.table + ':' + this.mode]; return { data: null, error: { message: 'injected' } }; }
    let result = [];
    if (this.mode === 'insert') {
      if (rows.some(r => r.organization_id === this.payload.organization_id && r.connector_key === this.payload.connector_key)) return { data: null, error: { code: '23505' } };
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), last_error_code: null, credential_ciphertext: null, ...structuredClone(this.payload) };
      rows.push(row); result = [row];
    } else if (this.mode === 'upsert') {
      const keys = this.options.onConflict.split(',');
      if (rows.some(r => keys.every(k => r[k] === this.payload[k]))) result = [];
      else { const row = { id: crypto.randomUUID(), initiated_at: new Date(Date.now() + rows.length).toISOString(), provider_reference: null, failure_reason: null, completed_at: null, last_reconciled_at: null, provider_payload: {}, ...structuredClone(this.payload) }; rows.push(row); result = [row]; }
    } else if (this.mode === 'update') {
      result = rows.filter(r => this.matches(r));
      for (const row of result) {
        const before = { ...row };
        Object.assign(row, structuredClone(this.payload));
        // Mirrors migration 243: a token or environment change clears verification.
        if (this.table === 'integration_connections' && row.provider_key === 'PAWAPAY_MOBILE_MONEY' &&
            (before.credential_ciphertext !== row.credential_ciphertext || before.configuration?.environment !== row.configuration?.environment)) {
          row.configuration = { ...row.configuration, account_verified: false };
        }
      }
    } else {
      result = rows.filter(r => this.matches(r));
      if (this.orderBy) { const [c, asc] = this.orderBy; result = [...result].sort((a, b) => (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1)); }
      if (this.limitN) result = result.slice(0, this.limitN);
    }
    const data = structuredClone(result);
    if (shape === 'many') return { data: this.wantRows || this.mode === 'select' ? data : null, error: null };
    if (shape === 'single' && data.length !== 1) return { data: null, error: { message: 'not single' } };
    return { data: data[0] ?? null, error: null };
  }
}
function fakeDb() {
  const db = { tables: {}, failNext: {} };
  db.from = table => new FakeQuery(db, table);
  return db;
}

// ---------------------------------------------------------------- fake pawaPay
// Follows the v2 deposit API and the documented Zambian sandbox numbers.
function fakePawapay({ signedRequestsOnly = false } = {}) {
  const FAILURES = { '260973456039': 'PAYMENT_NOT_APPROVED', '260973456049': 'INSUFFICIENT_BALANCE', '260763456029': 'PAYER_NOT_FOUND', '260953456704': 'INSUFFICIENT_BALANCE' };
  const deposits = new Map();
  const calls = [];
  const state = { failInitiationWith500: false, overrideAmount: null };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    calls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, host: u.host, body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.authorization });
    if (init.headers?.authorization !== 'Bearer ' + SANDBOX_TOKEN) return json(401, { failureReason: { failureCode: 'AUTHENTICATION_ERROR' } });
    if (u.pathname === '/v2/active-conf') {
      return json(200, { companyName: 'Test Operator', signatureConfiguration: { signedRequestsOnly, signedCallbacks: false }, countries: [{ country: 'ZMB', providers: [
        { provider: 'MTN_MOMO_ZMB', currencies: [{ currency: 'ZMW' }] }, { provider: 'AIRTEL_OAPI_ZMB', currencies: [{ currency: 'ZMW' }] }, { provider: 'ZAMTEL_ZMB', currencies: [{ currency: 'ZMW' }] },
      ] }] });
    }
    if (u.pathname === '/v2/deposits' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (state.failInitiationWith500) { deposits.set(body.depositId, { ...body, status: 'ACCEPTED' }); return json(500, { status: 'REJECTED', failureReason: { failureCode: 'UNKNOWN_ERROR' } }); }
      if (deposits.has(body.depositId)) return json(200, { depositId: body.depositId, status: 'DUPLICATE_IGNORED' });
      if (!/^260[0-9]{9}$/.test(body.payer.accountDetails.phoneNumber)) return json(400, { depositId: body.depositId, status: 'REJECTED', failureReason: { failureCode: 'INVALID_PHONE_NUMBER' } });
      deposits.set(body.depositId, { ...body, status: 'ACCEPTED', checks: 0 });
      return json(200, { depositId: body.depositId, status: 'ACCEPTED', nextStep: 'FINAL_STATUS', created: new Date().toISOString() });
    }
    const match = u.pathname.match(/^\/v2\/deposits\/([0-9a-f-]+)$/);
    if (match) {
      const d = deposits.get(match[1]);
      if (!d) return json(200, { status: 'NOT_FOUND' });
      const phone = d.payer.accountDetails.phoneNumber;
      // First look: still processing. After that: final, as the sandbox does.
      const status = d.checks++ === 0 ? 'PROCESSING' : FAILURES[phone] ? 'FAILED' : 'COMPLETED';
      return json(200, { status: 'FOUND', data: {
        depositId: d.depositId, status, amount: state.overrideAmount ?? d.amount, currency: d.currency, country: 'ZMB',
        payer: d.payer, created: new Date().toISOString(),
        ...(status === 'COMPLETED' ? { providerTransactionId: 'ptx-' + d.depositId.slice(0, 8) } : {}),
        ...(status === 'FAILED' ? { failureReason: { failureCode: FAILURES[phone], failureMessage: 'sandbox' } } : {}),
      } });
    }
    return json(404, {});
  }
  return { fetchImpl, deposits, calls, state };
}

// ---------------------------------------------------------------- harness
async function harness({ env = {}, pawapay = fakePawapay(), org = ORG } = {}) {
  const db = fakeDb();
  const events = [];
  const fullEnv = { ...env };
  let currentOrg = org;
  const app = express();
  app.use(express.json());
  app.use('/api/integrations', createPawapayIngressRouter(db, { fetchImpl: pawapay.fetchImpl, env: fullEnv, receiveEvent: async (_db, event) => { events.push(event); } }));
  app.use('/api/integrations/connections', createPawapayConnectionsRouter(db, db, {
    fetchImpl: pawapay.fetchImpl, env: fullEnv,
    resolveTenant: async () => ({ organizationId: currentOrg, permissions: ['organization.manage'] }),
  }));
  const server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body) => {
    const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null };
  };
  return { db, events, pawapay, call, close: () => new Promise(resolve => server.close(resolve)), setOrg: value => { currentOrg = value; } };
}
async function connected(h, { allowCollections = true } = {}) {
  const created = await h.call('POST', '/api/integrations/connections/pawapay', { connectorKey: 'pawapay-main', displayName: 'Operator pawaPay', allowCollections });
  assert.equal(created.status, 201);
  const id = created.body.connection.id;
  assert.equal((await h.call('PUT', `/api/integrations/connections/${id}/pawapay/credentials`, { apiToken: SANDBOX_TOKEN, environment: 'sandbox' })).status, 200);
  const verified = await h.call('POST', `/api/integrations/connections/${id}/pawapay/verify`);
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  return id;
}
const pay = (h, id, body) => h.call('POST', `/api/integrations/connections/${id}/pawapay/collections`, body);
const callback = (h, id, body) => h.call('POST', `/api/integrations/mobile-money/pawapay/${id}`, body);

// ---------------------------------------------------------------- adapter
test('depositId is a stable UUIDv4 per tenant, connection and request key', () => {
  const a = adapter.pawapayDepositIdFor(ORG, 'c1', 'K');
  assert.equal(a, adapter.pawapayDepositIdFor(ORG, 'c1', 'k'));
  assert.ok(adapter.isPawapayDepositId(a));
  assert.notEqual(a, adapter.pawapayDepositIdFor(OTHER_ORG, 'c1', 'k'));
  assert.notEqual(a, adapter.pawapayDepositIdFor(ORG, 'c2', 'k'));
});

test('pawaPay deposit states map onto the shared collection states', () => {
  assert.equal(adapter.mapPawapayDepositStatus('COMPLETED'), 'successful');
  assert.equal(adapter.mapPawapayDepositStatus('FAILED'), 'failed');
  assert.equal(adapter.mapPawapayDepositStatus('REJECTED'), 'failed');
  for (const s of ['ACCEPTED', 'PROCESSING', 'IN_RECONCILIATION', 'SUBMITTED', undefined]) assert.equal(adapter.mapPawapayDepositStatus(s), 'pending');
});

test('deposit request follows the v2 contract and uses the sandbox host for sandbox tokens', async () => {
  const p = fakePawapay();
  const depositId = adapter.pawapayDepositIdFor(ORG, 'c1', 'k');
  const result = await adapter.initiatePawapayDeposit({ token: SANDBOX_TOKEN, environment: 'sandbox', depositId, amountZmw: 15, phone: '+260 97 345 6789', operator: 'airtel', fetchImpl: p.fetchImpl });
  assert.equal(result.initiationStatus, 'ACCEPTED');
  assert.equal(p.calls[0].host, 'api.sandbox.pawapay.io');
  assert.equal(p.calls[0].auth, 'Bearer ' + SANDBOX_TOKEN);
  assert.deepEqual(p.calls[0].body, { depositId, amount: '15.00', currency: 'ZMW', payer: { type: 'MMO', accountDetails: { phoneNumber: '260973456789', provider: 'AIRTEL_OAPI_ZMB' } } });
  assert.equal(adapter.pawapayBaseUrl('production'), 'https://api.pawapay.io');
});

test('a rejected token, a 5xx and an account that needs signed requests are each reported plainly', async () => {
  const depositId = adapter.pawapayDepositIdFor(ORG, 'c1', 'x');
  await assert.rejects(adapter.verifyPawapayAccount({ token: 'wrong-token-wrong-token-wrong', environment: 'sandbox', fetchImpl: fakePawapay().fetchImpl }), /PAWAPAY_CREDENTIALS_INVALID/);
  await assert.rejects(adapter.verifyPawapayAccount({ token: SANDBOX_TOKEN, environment: 'sandbox', fetchImpl: fakePawapay({ signedRequestsOnly: true }).fetchImpl }), /PAWAPAY_SIGNED_REQUESTS_REQUIRED/);
  const p = fakePawapay(); p.state.failInitiationWith500 = true;
  const result = await adapter.initiatePawapayDeposit({ token: SANDBOX_TOKEN, environment: 'sandbox', depositId, amountZmw: 1, phone: '260973456789', operator: 'airtel', fetchImpl: p.fetchImpl });
  assert.equal(result.initiationStatus, 'UNKNOWN');
  assert.equal(result.localStatus, 'pending');
});

// ---------------------------------------------------------------- connection setup
test('pawaPay is on for every company unless the platform emergency stop is on, and the catalogue follows it', async () => {
  const h = await harness({ env: { PAWAPAY_STOP: 'true' } });
  try {
    const created = await h.call('POST', '/api/integrations/connections/pawapay', { connectorKey: 'p', displayName: 'p' });
    assert.equal(created.status, 404);
    assert.equal(created.body.code, 'PAWAPAY_CONNECTIONS_NOT_ENABLED');
  } finally { await h.close(); }
  const before = process.env.PAWAPAY_STOP;
  delete process.env.PAWAPAY_STOP;
  assert.ok(listMarketplaceProviders().some(p => p.providerKey === 'PAWAPAY_MOBILE_MONEY'), 'Offered by default');
  process.env.PAWAPAY_STOP = 'true';
  assert.ok(listMarketplaceProviders().every(p => p.providerKey !== 'PAWAPAY_MOBILE_MONEY'), 'Hidden while stopped');
  if (before === undefined) delete process.env.PAWAPAY_STOP; else process.env.PAWAPAY_STOP = before;
  assert.equal(getMarketplaceProvider('PAWAPAY_MOBILE_MONEY').accountCreationByEnerlectra, false);
});

test('the token is stored encrypted, verification lists enabled networks, and a live account needs pawaPay to confirm it', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    const row = h.db.tables.integration_connections[0];
    assert.equal(row.organization_id, ORG);
    assert.equal(row.auth_method, 'API_KEY');
    assert.ok(!row.credential_ciphertext.includes(SANDBOX_TOKEN));
    assert.equal(decryptConnectorCredentials(row.credential_ciphertext).api_token, SANDBOX_TOKEN);
    assert.equal(row.configuration.account_verified, true);
    assert.deepEqual(row.configuration.enabled_operators, ['airtel', 'mtn', 'zamtel']);
    assert.equal(row.sync_status, 'HEALTHY');
    const stopped = await harness({ env: { PAWAPAY_LIVE_STOP: 'true' } });
    try {
      const stoppedId = await connected(stopped);
      const live = await stopped.call('PUT', `/api/integrations/connections/${stoppedId}/pawapay/credentials`, { apiToken: SANDBOX_TOKEN, environment: 'production' });
      assert.equal(live.status, 409, 'The emergency stop for live payments blocks live accounts');
      assert.equal(live.body.code, 'PAWAPAY_PRODUCTION_NOT_ENABLED');
    } finally { await stopped.close(); }
    const live = await h.call('PUT', `/api/integrations/connections/${id}/pawapay/credentials`, { apiToken: SANDBOX_TOKEN, environment: 'production' });
    assert.equal(live.status, 200, 'A company can save its own live account');
    assert.equal(h.db.tables.integration_connections[0].configuration.account_verified, false, 'but must have pawaPay confirm it before requesting money');
    assert.equal((await pay(h, id, { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' })).body.code, 'PAWAPAY_ACCOUNT_NOT_VERIFIED');
    // Saving any token again clears verification until it is checked again.
    await h.call('PUT', `/api/integrations/connections/${id}/pawapay/credentials`, { apiToken: SANDBOX_TOKEN + 'x', environment: 'sandbox' });
    assert.equal(h.db.tables.integration_connections[0].configuration.account_verified, false);
    const bad = await h.call('POST', `/api/integrations/connections/${id}/pawapay/verify`);
    assert.equal(bad.status, 409);
    assert.equal(bad.body.code, 'PAWAPAY_CREDENTIALS_INVALID');
    assert.equal(h.db.tables.integration_connections[0].sync_status, 'ERROR');
    const refused = await pay(h, id, { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' });
    assert.equal(refused.body.code, 'PAWAPAY_ACCOUNT_NOT_VERIFIED');
    assert.equal(h.pawapay.calls.filter(c => c.method === 'POST').length, 0);
  } finally { await h.close(); }
});

test('another organisation cannot see or use the connection', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    h.setOrg(OTHER_ORG);
    assert.equal((await pay(h, id, { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' })).status, 404);
    assert.equal((await h.call('GET', `/api/integrations/connections/${id}/pawapay/collections`)).status, 404);
  } finally { await h.close(); }
});

// ---------------------------------------------------------------- collections
test('end to end against the fake: request, callback, status and the payment list', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    const requestKey = crypto.randomUUID();
    const started = await pay(h, id, { requestKey, amountZmw: 25.5, phone: '0973456789'.replace(/^0/, '260'), operator: 'airtel' });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.status, 'pending');
    assert.equal(started.body.environment, 'sandbox');
    const depositId = started.body.reference;
    assert.equal(h.pawapay.deposits.get(depositId).amount, '25.50');

    // Same request key again: no second deposit is sent.
    const replay = await pay(h, id, { requestKey, amountZmw: 25.5, phone: '260973456789', operator: 'airtel' });
    assert.equal(replay.status, 202);
    assert.equal(h.pawapay.calls.filter(c => c.method === 'POST').length, 1);
    const conflict = await pay(h, id, { requestKey, amountZmw: 30, phone: '260973456789', operator: 'airtel' });
    assert.equal(conflict.body.code, 'MOBILE_MONEY_REQUEST_KEY_CONFLICT');

    // A callback that claims success while pawaPay still says PROCESSING changes nothing.
    assert.equal((await callback(h, id, { depositId, status: 'COMPLETED', amount: '25.50' })).status, 200);
    assert.equal(h.db.tables.integration_mobile_money_collections[0].status, 'pending');
    assert.equal(h.events.length, 0);

    // The next callback: pawaPay now reports COMPLETED, so the payment is recorded.
    assert.equal((await callback(h, id, { depositId })).status, 200);
    const row = h.db.tables.integration_mobile_money_collections[0];
    assert.equal(row.status, 'successful');
    assert.equal(row.provider_reference, 'ptx-' + depositId.slice(0, 8));
    assert.ok(row.completed_at);
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].eventType, 'mobile_money.collection.successful');
    assert.equal(h.events[0].organizationId, ORG);
    assert.equal(h.events[0].sourceEventId, `pawapay:${depositId}:successful`);

    // A repeated callback re-sends the same idempotent event id and keeps the final state.
    assert.equal((await callback(h, id, { depositId })).status, 200);
    assert.equal(h.events[1].sourceEventId, h.events[0].sourceEventId);
    assert.equal(h.db.tables.integration_mobile_money_collections[0].status, 'successful');

    // Status check and the list the app shows.
    const status = await h.call('GET', `/api/integrations/connections/${id}/pawapay/collections/${depositId}`);
    assert.equal(status.body.collection.status, 'successful');
    const list = await h.call('GET', `/api/integrations/connections/${id}/pawapay/collections`);
    assert.equal(list.body.collections.length, 1);
    assert.equal(list.body.collections[0].reference, depositId);
    assert.equal(list.body.collections[0].status, 'successful');
  } finally { await h.close(); }
});

test('a declined payment ends as failed with pawaPay\'s reason, found by reconciling without a callback', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    const started = await pay(h, id, { requestKey: crypto.randomUUID(), amountZmw: 5, phone: '260973456039', operator: 'airtel' });
    const path = `/api/integrations/connections/${id}/pawapay/collections/${started.body.reference}`;
    assert.equal((await h.call('GET', path)).body.collection.status, 'pending');
    const final = await h.call('GET', path);
    assert.equal(final.body.collection.status, 'failed');
    assert.equal(final.body.collection.failure_reason, 'PAYMENT_NOT_APPROVED');
  } finally { await h.close(); }
});

test('a completed report with a different amount is held for review, not recorded as paid', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    const started = await pay(h, id, { requestKey: crypto.randomUUID(), amountZmw: 100, phone: '260763456789', operator: 'mtn' });
    h.pawapay.state.overrideAmount = '1.00';
    await callback(h, id, { depositId: started.body.reference });
    await callback(h, id, { depositId: started.body.reference });
    const row = h.db.tables.integration_mobile_money_collections[0];
    assert.equal(row.status, 'pending');
    assert.equal(row.failure_reason, 'PAWAPAY_AMOUNT_MISMATCH');
    assert.equal(h.events.length, 0);
  } finally { await h.close(); }
});

test('an unknown outcome is kept pending and never resent under a new id', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    h.pawapay.state.failInitiationWith500 = true;
    const requestKey = crypto.randomUUID();
    const started = await pay(h, id, { requestKey, amountZmw: 7, phone: '260953456700', operator: 'zamtel' });
    assert.equal(started.status, 202);
    assert.equal(started.body.confirmationRequired, true);
    h.pawapay.state.failInitiationWith500 = false;
    await pay(h, id, { requestKey, amountZmw: 7, phone: '260953456700', operator: 'zamtel' });
    assert.equal(h.pawapay.calls.filter(c => c.method === 'POST').length, 1);
    const path = `/api/integrations/connections/${id}/pawapay/collections/${started.body.reference}`;
    await h.call('GET', path);
    assert.equal((await h.call('GET', path)).body.collection.status, 'successful');
  } finally { await h.close(); }
});

test('callbacks for another operator\'s deposit, a bad id or an unknown connection record nothing', async () => {
  const h = await harness();
  try {
    const id = await connected(h);
    assert.equal((await callback(h, id, { depositId: crypto.randomUUID() })).status, 404);
    assert.equal((await callback(h, id, { depositId: 'not-a-uuid' })).status, 400);
    assert.equal((await callback(h, crypto.randomUUID(), { depositId: crypto.randomUUID() })).status, 404);
    assert.equal(h.events.length, 0);
  } finally { await h.close(); }
});

test('requests need the explicit payment grant and a supported network, and the platform can pause them', async () => {
  const h = await harness();
  try {
    const id = await connected(h, { allowCollections: false });
    const body = { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' };
    assert.equal((await pay(h, id, body)).body.code, 'CONNECTOR_PROPOSED_WRITE_SCOPE_NOT_GRANTED');
    assert.equal((await pay(h, id, { ...body, amountZmw: 1.234 })).body.code, 'INVALID_MOBILE_MONEY_REQUEST');
    assert.equal((await pay(h, id, { ...body, phone: '0973456789' })).body.code, 'INVALID_ZAMBIAN_MOBILE_NUMBER');
  } finally { await h.close(); }
  const off = await harness({ env: { PAWAPAY_COLLECTION_STOP: 'true' } });
  try {
    const id = await connected(off);
    assert.equal((await pay(off, id, { requestKey: crypto.randomUUID(), amountZmw: 1, phone: '260973456789', operator: 'airtel' })).body.code, 'PAWAPAY_COLLECTION_INITIATION_UNAVAILABLE');
  } finally { await off.close(); }
});

test('migration 243 clears verification whenever the pawaPay token or environment changes', async () => {
  const fs = await import('node:fs/promises');
  const sql = await fs.readFile(new URL('../supabase/v2/migrations/243_pawapay_invalidate_account_on_credential_change.sql', import.meta.url), 'utf8');
  assert.match(sql, /new\.provider_key='PAWAPAY_MOBILE_MONEY'/);
  assert.match(sql, /old\.credential_ciphertext is distinct from new\.credential_ciphertext/);
  assert.match(sql, /\(old\.configuration->>'environment'\) is distinct from \(new\.configuration->>'environment'\)/);
  assert.match(sql, /'\{account_verified\}','false'::jsonb/);
  assert.match(sql, /before update of provider_key,credential_ciphertext,configuration/);
});
