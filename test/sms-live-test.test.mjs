import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const { encryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');
const { smsLiveVerified } = await import('../server/src/services/liveSending.ts');

const ORG = '6c0543a9-8ec4-49e5-890b-3c437ec90bba', CONN = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
class AuthQuery {
  constructor(data) { this.data = data; }
  select() { return this; } eq() { return this; } in() { return this; } is() { return this; } order() { return this; } limit() { return this; }
  maybeSingle() { return Promise.resolve({ data: Array.isArray(this.data) ? this.data[0] ?? null : this.data, error: null }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve({ data: this.data, error: null }).then(r, j); }
}
function authDb(permissions = ['organization.manage']) {
  const rows = {
    actors: { id: 'actor-1', auth_user_id: 'user-1', status: 'ACTIVE' },
    memberships: [{ id: 'm1', organization_id: ORG, role_id: 'r1', status: 'ACTIVE' }],
    organizations: { id: ORG, status: 'ACTIVE' }, membership_roles: [{ role_id: 'r1', roles: { key: 'OWNER' } }],
    role_permissions: permissions.map(key => ({ permissions: { key } })), operating_model_profiles: null,
    organization_capabilities: [], organization_policies: [],
  };
  return { auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, from: t => new AuthQuery(rows[t] ?? []) };
}
class Q {
  constructor(db, table) { this.db = db; this.table = table; this.f = []; this.op = 'select'; }
  select() { return this; } update(v) { this.op = 'update'; this.v = v; return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } limit() { return this; } order() { return this; }
  run() { const hits = (this.db[this.table] ?? []).filter(r => this.f.every(f => f(r)));
    if (this.op === 'update') hits.forEach(r => Object.assign(r, this.v)); return { data: hits, error: null }; }
  maybeSingle() { const { data } = this.run(); return Promise.resolve({ data: data[0] ?? null, error: null }); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
function serviceDb(environment = 'live') {
  const db = { integration_connections: [{ id: CONN, organization_id: ORG, provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE',
    credential_ciphertext: encryptConnectorCredentials({ username: environment === 'live' ? 'solar-co' : 'sandbox', api_key: 'atsk_fake_key_000000000', environment }),
    configuration: { environment } }] };
  return { rows: db, from: t => new Q(db, t) };
}
async function serve(db, fetcher, run, permissions) {
  const app = express(); app.use(express.json());
  app.use('/c', createIntegrationConnectionsRouter(authDb(permissions), db, { fetcher }));
  const server = app.listen(0); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/c/' + CONN + '/sms/live-test';
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  try { await run(post); } finally { server.close(); }
}
function provider() {
  const sent = [];
  return { sent, fetcher: async (url, init) => {
    const form = new URLSearchParams(init.body); sent.push({ to: form.get('to'), message: form.get('message'), url: String(url) });
    return Response.json({ SMSMessageData: { Recipients: [{ number: form.get('to'), statusCode: 101, status: 'Success', cost: 'ZMW 0.2400', messageId: 'ATX1' }] } }, { status: 201 });
  } };
}

test('a code from the company’s own SMS account, typed back, switches that account to live', async () => {
  const db = serviceDb(), p = provider();
  await serve(db, p.fetcher, async post => {
    const started = await post('', { phone: '0971 234 567' });
    assert.equal(started.status, 200);
    assert.equal(started.body.phone, '+26097••• 4567');
    assert.equal(p.sent.length, 1);
    assert.equal(p.sent[0].to, '+260971234567');
    assert.doesNotMatch(p.sent[0].url, /sandbox/, 'Sent through the live account');
    const code = p.sent[0].message.match(/(\d{6})/)[1];
    const row = db.rows.integration_connections[0];
    assert.ok(!JSON.stringify(row.configuration).includes(code), 'Only a digest of the code is stored');
    const wrong = await post('/confirm', { code: code === '111111' ? '222222' : '111111' });
    assert.equal(wrong.body.code, 'SMS_LIVE_TEST_CODE_WRONG');
    assert.equal(row.configuration.live_test.attempts, 1);
    const ok = await post('/confirm', { code });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.live, true);
    assert.equal(smsLiveVerified(row), true);
    assert.equal(row.configuration.live_test, undefined, 'The used code is removed');
    assert.equal(row.configuration.live_verification.phone_last4, '4567');
  });
});

test('too many wrong codes lock the test, an expired code is refused, and a sandbox account cannot go live', async () => {
  const db = serviceDb(), p = provider();
  await serve(db, p.fetcher, async post => {
    await post('', { phone: '0971234567' });
    const code = p.sent[0].message.match(/(\d{6})/)[1];
    const other = code === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await post('/confirm', { code: other });
    assert.equal((await post('/confirm', { code })).body.code, 'SMS_LIVE_TEST_LOCKED', 'Locked even for the right code');
    await post('', { phone: '0971234567' });
    db.rows.integration_connections[0].configuration.live_test.expires_at = new Date(Date.now() - 1000).toISOString();
    const fresh = p.sent.at(-1).message.match(/(\d{6})/)[1];
    assert.equal((await post('/confirm', { code: fresh })).body.code, 'SMS_LIVE_TEST_EXPIRED');
    assert.equal(smsLiveVerified(db.rows.integration_connections[0]), false);
  });
  await serve(serviceDb('sandbox'), provider().fetcher, async post => {
    assert.equal((await post('', { phone: '0971234567' })).body.code, 'SMS_LIVE_ACCOUNT_REQUIRED');
  });
});

test('the platform stop, a bad phone and staff without admin rights cannot start a test', async () => {
  const p = provider();
  process.env.SMS_LIVE_STOP = 'true';
  try { await serve(serviceDb(), p.fetcher, async post => assert.equal((await post('', { phone: '0971234567' })).body.code, 'SMS_LIVE_STOPPED')); }
  finally { delete process.env.SMS_LIVE_STOP; }
  await serve(serviceDb(), p.fetcher, async post => assert.equal((await post('', { phone: '12345' })).body.code, 'SMS_LIVE_TEST_PHONE_INVALID'));
  await serve(serviceDb(), p.fetcher, async post => assert.equal((await post('', { phone: '0971234567' })).status, 403), ['communication.read']);
  assert.equal(p.sent.length, 0);
});

test('the browser never sees the test code digest or the credential fingerprint', async () => {
  const { publicConnectionConfiguration } = await import('../server/src/services/connectionAuthorizationReturn.ts');
  const visible = publicConnectionConfiguration({ environment: 'live', live_test: { code_digest: 'x'.repeat(64) },
    live_verification: { verified_at: 'now', credential_fingerprint: 'y'.repeat(64), phone_last4: '4567' } });
  assert.deepEqual(visible, { environment: 'live', live_verification: { verified_at: 'now', phone_last4: '4567' } });
});
