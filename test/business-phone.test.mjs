import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
process.env.PUBLIC_API_BASE_URL = 'https://api.enerlectra.test';
const { encryptConnectorCredentials, decryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
const gateway = await import('../server/src/services/phoneSmsGateway.ts');
const { credentialFingerprint } = await import('../server/src/services/liveSending.ts');
const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');
const { createCustomerSmsRouter } = await import('../server/src/routes/customerSms.ts');
const { createCustomerMessagesRouter } = await import('../server/src/routes/customerMessages.ts');

// Made-up numbers and logins only; no request leaves the process.
const ORG = '6c0543a9-8ec4-49e5-890b-3c437ec90bba', PHONE_CONN = 'd4c3b2a1-6f5e-4b7a-8d9c-5d4c3b2a1f0e';
const CUSTOMER = '4f7c2d0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f', OBLIGATION = '99d076f6-f424-497f-8877-f29c9c5133af';
const ACTOR = '617adf84-3912-4e6c-8739-72654b524e12';
const LOGIN = { username: 'ABCD12', password: 'pass-word-1', signing_key: 'Sg7kQ2xZ' };
const KEY = 'k'.repeat(43);
const IN_HOURS = () => new Date('2026-12-15T08:00:00Z');

class AuthQuery {
  constructor(data) { this.data = data; }
  select() { return this; } eq() { return this; } in() { return this; } is() { return this; } order() { return this; } limit() { return this; }
  maybeSingle() { return Promise.resolve({ data: Array.isArray(this.data) ? this.data[0] ?? null : this.data, error: null }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve({ data: this.data, error: null }).then(r, j); }
}
function authDb(permissions = ['organization.manage', 'communication.send', 'communication.read', 'customer.read', 'customer.write']) {
  const rows = {
    actors: { id: ACTOR, auth_user_id: 'user-1', status: 'ACTIVE' },
    memberships: [{ id: 'm1', organization_id: ORG, role_id: 'r1', status: 'ACTIVE' }],
    organizations: { id: ORG, status: 'ACTIVE' }, membership_roles: [{ role_id: 'r1', roles: { key: 'OWNER' } }],
    role_permissions: permissions.map(key => ({ permissions: { key } })), operating_model_profiles: null,
    organization_capabilities: [{ capability_key: 'COLLECTIONS', status: 'ENABLED', configuration: {} }], organization_policies: [],
  };
  return { auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, from: t => new AuthQuery(rows[t] ?? []) };
}
class Q {
  constructor(db, table) { this.db = db; this.table = table; this.f = []; this.op = 'select'; }
  select() { return this; } insert(v) { this.op = 'insert'; this.v = v; return this; } update(v) { this.op = 'update'; this.v = v; return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } in(c, vs) { this.f.push(r => vs.includes(r[c])); return this; }
  is(c, v) { this.f.push(r => (r[c] ?? null) === v); return this; } not(c, _op, v) { this.f.push(r => (r[c] ?? null) !== v); return this; }
  order() { return this; } limit() { return this; }
  run() {
    const rows = (this.db.tables[this.table] ??= []);
    if (this.op === 'insert') { const row = { id: 'row-' + (++this.db.seq), ...this.v }; rows.push(row); return { data: [row], error: null }; }
    const hits = rows.filter(r => this.f.every(f => f(r)));
    if (this.op === 'update') hits.forEach(r => Object.assign(r, this.v));
    return { data: hits, error: null };
  }
  maybeSingle() { const { data } = this.run(); return Promise.resolve({ data: data[0] ?? null, error: null }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
function serviceDb({ connected = true, live = false } = {}) {
  const ciphertext = encryptConnectorCredentials(LOGIN);
  const db = { seq: 0, received: [], tables: {
    organizations: [{ id: ORG, name: 'Sunrise Solar' }],
    customers: [{ id: CUSTOMER, organization_id: ORG, name: 'Mwila Banda', phone: '0971 234 567', status: 'ACTIVE' }],
    collection_obligations: [{ id: OBLIGATION, organization_id: ORG, customer_id: CUSTOMER, description: 'December instalment', amount_due: 1500, amount_allocated: 250, currency: 'ZMW', due_at: '2026-12-20T00:00:00Z', status: 'PARTIALLY_PAID' }],
    customer_message_opt_outs: [], communication_contacts: [], communication_messages: [],
    integration_connections: [{ id: PHONE_CONN, organization_id: ORG, provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', connector_key: 'business-phone',
      credential_ciphertext: connected ? ciphertext : null, sms_inbound_digest: connected ? createHash('sha256').update(KEY).digest('hex') : null,
      configuration: { environment: 'live', ...(live ? { live_verification: { verified_at: '2026-12-14T10:00:00Z', credential_fingerprint: credentialFingerprint(ciphertext) } } : {}) },
      access_scopes: { read: false, proposed_write: false, execute: false } }],
  } };
  db.rpc = async (fn, args) => {
    if (fn === 'customer_sms_number_matches') return { data: db.tables.customers.filter(c => c.phone.replace(/\D/g, '').slice(-9) === args.p_phone.slice(-9)).map(c => ({ id: c.id })), error: null };
    assert.equal(fn, 'customer_sms_inbound'); db.received.push(args); return { data: 'CUSTOMER', error: null };
  };
  db.from = t => new Q(db, t);
  return db;
}
function phoneService({ status = 202, devices = [{ id: 'dev1', name: 'Tecno Spark (office)', lastSeen: '2026-12-15T07:58:00Z' }] } = {}) {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (init.headers?.authorization !== 'Basic ' + Buffer.from(LOGIN.username + ':' + LOGIN.password).toString('base64')) return new Response('{}', { status: 401 });
    if (String(url).endsWith('/devices')) return Response.json(devices);
    if (String(url).endsWith('/webhooks')) return Response.json({}, { status: 201 });
    if (String(url).endsWith('/settings')) return Response.json({}, { status: 200 });
    if (String(url).endsWith('/messages')) return Response.json({ id: JSON.parse(init.body).id, state: 'Pending' }, { status });
    return new Response('{}', { status: 404 });
  };
  return { calls, fetcher };
}
async function serve(db, fetcher, run) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  app.use('/api/integrations/connections', createIntegrationConnectionsRouter(authDb(), db, { fetcher }));
  app.use('/api/customer-messages', createCustomerSmsRouter(authDb(), db, { now: IN_HOURS, fetcher }));
  app.use('/api/customer-messages', createCustomerMessagesRouter(authDb(), db, { now: IN_HOURS, fetcher }));
  const server = app.listen(0); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api';
  const headers = { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' };
  const call = (method, path, body) => fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  try { await run({ base, call }); } finally { server.close(); }
}
function signed(base, event, payload, { key = LOGIN.signing_key, at = Math.floor(IN_HOURS().getTime() / 1000), urlKey = KEY } = {}) {
  const body = JSON.stringify({ id: 'evt1', webhookId: 'w', deviceId: 'dev1', event, payload });
  const ts = String(at);
  const sig = createHmac('sha256', key).update(body).update(ts).digest('hex');
  return fetch(base + '/customer-messages/phone/incoming?key=' + urlKey, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-timestamp': ts, 'x-signature': sig }, body });
}

test('phone app logins, server addresses and signatures are checked strictly', () => {
  assert.equal(gateway.parsePhoneGatewayCredentials(LOGIN).serverUrl, 'https://api.sms-gate.app/3rdparty/v1');
  assert.throws(() => gateway.parsePhoneGatewayCredentials({ username: 'ab cd', password: 'x' }), /CREDENTIALS_INVALID/);
  assert.throws(() => gateway.parsePhoneGatewayCredentials({ ...LOGIN, sim_number: '4' }), /SIM_INVALID/);
  for (const bad of ['http://sms.example.com', 'https://10.0.0.5', 'https://localhost', 'https://gw.internal', 'https://u:p@sms.example.com'])
    assert.equal(gateway.phoneGatewayServerUrl(bad), null, bad);
  assert.equal(gateway.phoneGatewayServerUrl('https://sms.solar.co.zm/'), 'https://sms.solar.co.zm/3rdparty/v1');
  const body = Buffer.from('{"event":"sms:received"}'), now = 1_800_000_000;
  const sig = createHmac('sha256', 'key123').update(body).update(String(now)).digest('hex');
  assert.equal(gateway.phoneWebhookSignatureValid('key123', body, String(now), sig, now), true);
  assert.equal(gateway.phoneWebhookSignatureValid('key123', body, String(now), sig, now + 301), false, 'An old notification cannot be replayed');
  assert.equal(gateway.phoneWebhookSignatureValid('other1', body, String(now), sig, now), false);
  assert.equal(gateway.phoneWebhookUrl('abc', {}), null, 'No public address, no connection');
});

test('sending uses our message id, so a retry can never send twice; an offline phone is a clear refusal', async () => {
  const credentials = gateway.parsePhoneGatewayCredentials(LOGIN);
  const ok = phoneService();
  const sent = await gateway.sendPhoneGatewaySms({ recipientE164: '+260971234567', text: 'Hello', messageId: 'msg-1', credentials }, ok.fetcher);
  assert.equal(sent.messageId, 'msg-1');
  assert.deepEqual(ok.calls[0].body, { id: 'msg-1', textMessage: { text: 'Hello' }, phoneNumbers: ['+260971234567'], withDeliveryReport: true, ttl: 21600 });
  assert.equal((await gateway.sendPhoneGatewaySms({ recipientE164: '+260971234567', text: 'Hello', messageId: 'msg-1', credentials }, phoneService({ status: 409 }).fetcher)).messageId, 'msg-1');
  await assert.rejects(gateway.sendPhoneGatewaySms({ recipientE164: '+260971234567', text: 'Hello', messageId: 'msg-2', credentials }, phoneService({ status: 503 }).fetcher), /PHONE_OFFLINE/);
  await assert.rejects(gateway.sendPhoneGatewaySms({ recipientE164: '+260971234567', text: 'Hello', messageId: 'msg-3', credentials }, async () => { throw new Error('reset'); }), /OUTCOME_UNKNOWN/);
});

test('connecting checks the login, points the phone’s notifications at Enerlectra and stores the login encrypted', async () => {
  const db = serviceDb({ connected: false }), phone = phoneService();
  await serve(db, phone.fetcher, async ({ call }) => {
    const path = '/integrations/connections/' + PHONE_CONN + '/phone/connect';
    const body = { username: LOGIN.username, password: LOGIN.password, signingKey: LOGIN.signing_key };
    assert.equal((await call('POST', path, body)).body.code, 'PHONE_REPLY_MATCHING_REQUIRED', 'The admin must approve reply matching');
    const wrong = await call('POST', path, { ...body, password: 'nope-nope', matchCustomerReplies: true });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'PHONE_GATEWAY_AUTH_REJECTED');
    const ok = await call('POST', path, { ...body, matchCustomerReplies: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.phone.name, 'Tecno Spark (office)');
    const hooks = phone.calls.filter(c => c.url.endsWith('/webhooks'));
    assert.deepEqual(hooks.map(h => h.body.event), ['sms:received', 'sms:sent', 'sms:delivered', 'sms:failed', 'system:ping']);
    assert.deepEqual(phone.calls.find(c => c.url.endsWith('/settings')).body, { ping: { interval_seconds: 600 } }, 'The phone is asked to check in every 10 minutes');
    const url = new URL(hooks[0].body.url);
    assert.equal(url.origin + url.pathname, 'https://api.enerlectra.test/api/customer-messages/phone/incoming');
    const row = db.tables.integration_connections[0];
    assert.equal(row.sms_inbound_digest, createHash('sha256').update(url.searchParams.get('key')).digest('hex'), 'Only a digest of the key is kept');
    assert.ok(!row.credential_ciphertext.includes(LOGIN.password));
    assert.deepEqual(decryptConnectorCredentials(row.credential_ciphertext), LOGIN);
    assert.equal(row.configuration.inbound_matching_approved_by, ACTOR);
    assert.equal(row.configuration.heartbeat, true);
    assert.equal(row.configuration.keep_unknown_senders, false, 'Texts from unknown numbers are not kept unless the owner chooses');
    assert.equal(row.sync_status, 'CONNECTED');
    assert.ok(!JSON.stringify(ok.body).includes(LOGIN.password));
  });
});

test('a business phone sends only after its live test; then texts and reminders go out through the company SIM', async () => {
  const db = serviceDb(), phone = phoneService();
  const direct = '/customer-messages/customers/' + CUSTOMER + '/sms';
  await serve(db, phone.fetcher, async ({ call }) => {
    const before = await call('GET', direct);
    assert.equal(before.body.canSend, false);
    assert.match(before.body.unavailableReason, /live test/);
    db.tables.integration_connections[0].configuration.live_verification = { verified_at: '2026-12-14T10:00:00Z',
      credential_fingerprint: credentialFingerprint(db.tables.integration_connections[0].credential_ciphertext) };
    assert.equal((await call('GET', direct)).body.canSend, true);
    const sent = await call('POST', direct, { requestId: '0b8c0c55-8a52-4d43-9b8f-1c2d3e4f5a6b', text: 'We will visit tomorrow at 10.' });
    assert.equal(sent.status, 201);
    const message = db.tables.communication_messages.find(m => m.text_body === 'We will visit tomorrow at 10.');
    const send = phone.calls.find(c => c.url.endsWith('/messages'));
    assert.equal(send.body.id, message.id, 'The phone is asked with our own message id');
    assert.deepEqual(send.body.phoneNumbers, ['+260971234567']);
    assert.equal(message.provider_message_id, message.id);
    assert.equal(message.provenance.provider, 'PHONE_SMS_GATEWAY');

    const options = await call('GET', '/customer-messages/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + OBLIGATION);
    assert.equal(options.body.channels.find(c => c.channel === 'SMS').available, true);
    const notice = await call('POST', '/customer-messages/send', { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: OBLIGATION, channel: 'SMS', idempotencyKey: 'reminder-1' });
    assert.equal(notice.status, 201);
    assert.equal(phone.calls.filter(c => c.url.endsWith('/messages')).length, 2, 'The reminder went through the phone too');
  });
});

test('the phone’s notifications must be signed and fresh; customer replies and delivery results are recorded', async () => {
  const db = serviceDb({ live: true }), phone = phoneService();
  db.tables.communication_messages.push({ id: 'out-1', organization_id: ORG, connection_id: PHONE_CONN, provider_message_id: 'out-1',
    channel: 'SMS', direction: 'OUTBOUND', delivery_status: 'SENT', provenance: {} });
  await serve(db, phone.fetcher, async ({ base }) => {
    const reply = { messageId: 'in-7', sender: '+260971234567', recipient: '+260961000000', simNumber: 1, message: 'Thank you, see you then', receivedAt: '2026-12-15T07:59:00Z' };
    assert.equal((await signed(base, 'sms:received', reply, { key: 'not-the-key' })).status, 401);
    assert.equal((await signed(base, 'sms:received', reply, { at: Math.floor(IN_HOURS().getTime() / 1000) - 3600 })).status, 401);
    assert.equal((await signed(base, 'sms:received', reply, { urlKey: 'x'.repeat(43) })).status, 401);
    assert.equal(db.received.length, 0);
    assert.equal((await signed(base, 'sms:received', reply)).status, 200);
    assert.deepEqual({ org: db.received[0].p_org, route: db.received[0].p_route, phone: db.received[0].p_phone, id: db.received[0].p_provider_id, body: db.received[0].p_body },
      { org: ORG, route: 'phone', phone: '+260971234567', id: 'phone-in:in-7', body: 'Thank you, see you then' });
    assert.equal((await signed(base, 'sms:received', { ...reply, messageId: 'in-8', sender: 'MTN MoMo' })).status, 200);
    assert.equal(db.received.length, 1, 'A text from a sender name is not a customer reply');

    assert.equal((await signed(base, 'sms:delivered', { messageId: 'out-1', recipient: '+260971234567', deliveredAt: '2026-12-15T08:00:00Z' })).status, 200);
    assert.equal(db.tables.communication_messages[0].delivery_status, 'DELIVERED');
    assert.equal((await signed(base, 'sms:sent', { messageId: 'out-1' })).status, 200);
    assert.equal(db.tables.communication_messages[0].delivery_status, 'DELIVERED', 'Never moves backwards');
  });
});

test('the shared SMS plumbing: any route posts to one address; the phone’s check-ins keep it marked as alive; silence raises a warning', async () => {
  const db = serviceDb({ live: true }), phone = phoneService();
  const { smsRouteHealth } = await import('../server/src/services/smsInbound.ts');
  await serve(db, phone.fetcher, async ({ base }) => {
    const ping = async (path) => {
      const body = JSON.stringify({ id: 'e', event: 'system:ping', payload: {} }), ts = String(Math.floor(IN_HOURS().getTime() / 1000));
      return fetch(base + path + '?key=' + KEY, { method: 'POST', headers: { 'content-type': 'application/json', 'x-timestamp': ts,
        'x-signature': createHmac('sha256', LOGIN.signing_key).update(body).update(ts).digest('hex') }, body });
    };
    assert.equal((await ping('/customer-messages/sms-in/phone')).status, 200);
    assert.equal(db.tables.integration_connections[0].last_event_at, IN_HOURS().toISOString(), 'A check-in counts as heard from');
    assert.equal((await ping('/customer-messages/sms-in/no-such-route')).status, 404);
    assert.equal(db.received.length, 0, 'A check-in files no message');
  });
  const row = { provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', sync_status: 'CONNECTED', configuration: { heartbeat: true, heartbeat_since: '2026-12-15T07:00:00Z' }, last_event_at: '2026-12-15T08:00:00Z' };
  assert.equal(smsRouteHealth(row, new Date('2026-12-15T08:20:00Z')).state, 'OK');
  assert.deepEqual(smsRouteHealth(row, new Date('2026-12-15T08:45:00Z')), { state: 'SILENT', since: '2026-12-15T08:00:00.000Z' });
  assert.equal(smsRouteHealth({ ...row, configuration: { heartbeat: false } }, new Date('2026-12-16T00:00:00Z')).state, 'UNKNOWN', 'No warning for a route that never checks in');
  assert.equal(smsRouteHealth({ ...row, configuration: { heartbeat: true, heartbeat_since: '2026-12-15T08:40:00Z' } }, new Date('2026-12-15T08:45:00Z')).state, 'OK', 'Reconnecting restarts the clock');
});
