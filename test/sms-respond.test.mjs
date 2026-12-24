import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
process.env.PUBLIC_API_BASE_URL = 'https://api.enerlectra.test';
const { createCustomerSmsRouter, cleanSuggestedSms } = await import('../server/src/routes/customerSms.ts');

// Made-up numbers and logins only; no request leaves the process.
const ORG = '6c0543a9-8ec4-49e5-890b-3c437ec90bba', PHONE_CONN = 'd4c3b2a1-6f5e-4b7a-8d9c-5d4c3b2a1f0e';
const CUSTOMER = '4f7c2d0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f', OBLIGATION = '99d076f6-f424-497f-8877-f29c9c5133af';
const ACTOR = '617adf84-3912-4e6c-8739-72654b524e12';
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
// No SMS connection at all: the business responds from its own phone.
function serviceDb({ connected = false } = {}) {
  const db = { seq: 0, tables: {
    organizations: [{ id: ORG, name: 'Sunrise Solar' }],
    customers: [{ id: CUSTOMER, organization_id: ORG, name: 'Mwila Banda', phone: '0971 234 567', status: 'ACTIVE' }],
    customer_message_opt_outs: [], communication_contacts: [], communication_messages: [],
    integration_connections: connected ? [{ id: PHONE_CONN, organization_id: ORG, provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE',
      credential_ciphertext: 'x', sms_inbound_digest: 'y', configuration: { environment: 'live' } }] : [],
  } };
  db.rpc = async (fn, args) => {
    assert.equal(fn, 'customer_sms_number_matches');
    return { data: db.tables.customers.filter(c => c.phone.replace(/\D/g, '').slice(-9) === args.p_phone.slice(-9)).map(c => ({ id: c.id })), error: null };
  };
  db.from = t => new Q(db, t);
  return db;
}
async function serve(db, { permissions, suggest } = {}, run) {
  const app = express();
  app.use(express.json());
  app.use('/api/customer-messages', createCustomerSmsRouter(authDb(permissions), db, { now: IN_HOURS, suggest }));
  const server = app.listen(0); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/api/customer-messages/customers/' + CUSTOMER + '/sms';
  const headers = { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' };
  const call = (method, path, body) => fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  try { await run(call); } finally { server.close(); }
}
const REQ = 'a3bb189e-8bf9-4888-9912-ace4e6543002';

test('with nothing connected, staff respond from their own phone and it is recorded once they confirm', async () => {
  const db = serviceDb();
  await serve(db, {}, async (call) => {
    const sent = await call('POST', '/sent-from-phone', { text: 'Hi Mwila, your token is on its way.', requestId: REQ });
    assert.equal(sent.status, 201);
    assert.equal(sent.body.message.sentFromPhone, true);
    assert.equal(db.tables.communication_messages.length, 1);
    const row = db.tables.communication_messages[0];
    assert.equal(row.delivery_status, 'SENT');
    assert.equal(row.connection_id, null);
    assert.equal(row.provenance.send_mode, 'STAFF_PHONE');
    assert.equal(row.provenance.actor_id, ACTOR);
    assert.equal(db.tables.communication_contacts[0].external_contact_id, 'sms:+260971234567', 'Same contact as reminders sent from a phone');

    // Saying yes twice (a retry) records it once.
    const again = await call('POST', '/sent-from-phone', { text: 'Hi Mwila, your token is on its way.', requestId: REQ });
    assert.equal(again.status, 200);
    assert.equal(again.body.alreadyRecorded, true);
    assert.equal(db.tables.communication_messages.length, 1);
    const reused = await call('POST', '/sent-from-phone', { text: 'Something else', requestId: REQ });
    assert.equal(reused.status, 409);
    assert.equal(db.tables.communication_messages[0].contact_id, db.tables.communication_contacts[0].id);
    assert.equal(db.tables.communication_contacts[0].customer_id, CUSTOMER, 'It shows in the customer’s SMS chat');
  });
});

test('phone responses respect opt-outs, shared numbers, permissions and a connected business phone', async () => {
  const optedOut = serviceDb();
  optedOut.tables.customer_message_opt_outs.push({ id: 'o1', organization_id: ORG, customer_id: CUSTOMER, channel: 'SMS', withdrawn_at: null });
  await serve(optedOut, {}, async (call) => {
    const refused = await call('POST', '/sent-from-phone', { text: 'Hello', requestId: REQ });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /opted out/);
  });
  const shared = serviceDb();
  shared.tables.customers.push({ id: 'c2', organization_id: ORG, name: 'Other', phone: '+260971234567', status: 'ACTIVE' });
  await serve(shared, {}, async (call) => assert.match((await call('POST', '/sent-from-phone', { text: 'Hello', requestId: REQ })).body.error, /shared by more than one/));
  await serve(serviceDb(), { permissions: ['customer.read', 'communication.read'] }, async (call) => {
    assert.equal((await call('POST', '/sent-from-phone', { text: 'Hello', requestId: REQ })).status, 403);
  });
  const connected = serviceDb({ connected: true });
  await serve(connected, {}, async (call) => {
    const refused = await call('POST', '/sent-from-phone', { text: 'Hello', requestId: REQ });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /business phone is connected/);
    assert.equal(connected.tables.communication_messages.length, 0);
  });
});

test('Ellie suggests a response from the conversation; it is only text for staff to edit, never sent', async () => {
  const db = serviceDb();
  const asked = [];
  const suggest = async (instruction, context) => { asked.push({ instruction, context }); return 'Reply: "Hi Mwila, thank you. We will visit on [date]."'; };
  await serve(db, { suggest }, async (call) => {
    await call('POST', '/sent-from-phone', { text: 'Your payment of K250 arrived, thank you.', requestId: REQ });
    const result = await call('POST', '/suggest', { note: 'tell him the technician comes tomorrow' });
    assert.equal(result.status, 200);
    assert.equal(result.body.text, 'Hi Mwila, thank you. We will visit on.');
    assert.match(asked[0].context, /Customer: Mwila Banda/);
    assert.match(asked[0].context, /Business: Your payment of K250 arrived/);
    assert.match(asked[0].context, /technician comes tomorrow/);
    assert.match(asked[0].instruction, /never invent/);
    assert.equal(db.tables.communication_messages.length, 1, 'Suggesting sends nothing');
  });
  await serve(serviceDb(), { suggest: async () => { throw new Error('model down'); } }, async (call) => {
    const failed = await call('POST', '/suggest', {});
    assert.equal(failed.status, 503);
    assert.match(failed.body.error, /Write your own/);
  });
  await serve(serviceDb(), { permissions: ['customer.read', 'communication.read'], suggest }, async (call) => {
    assert.equal((await call('POST', '/suggest', {})).status, 403);
  });
});

test('a suggested SMS is cleaned to plain text within one message', () => {
  assert.equal(cleanSuggestedSms('"Hello there"'), 'Hello there');
  assert.equal(cleanSuggestedSms('SMS: Hello [Customer Name], thanks'), 'Hello, thanks');
  assert.ok(cleanSuggestedSms('word '.repeat(200)).length <= 459);
});
