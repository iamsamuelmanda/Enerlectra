import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
const { encryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
const { createCustomerSmsRouter } = await import('../server/src/routes/customerSms.ts');
const { createCustomerMessagesRouter } = await import('../server/src/routes/customerMessages.ts');

// Every phone number here is a made-up test number; no request leaves the process.
const ids = {
  user: 'c33a6234-4f27-4ff4-a3cd-75f6be460904', actor: '617adf84-3912-4e6c-8739-72654b524e12',
  organization: '6c0543a9-8ec4-49e5-890b-3c437ec90bba', membership: '0e5c8429-8234-4194-9d8c-c742220492a3',
  role: '105dc825-a962-46e4-97ce-52e12ecac4a3', customer: '4f7c2d0e-1b2a-4c3d-8e9f-0a1b2c3d4e5f',
  obligation: '99d076f6-f424-497f-8877-f29c9c5133af', claim: '2b8e6c1a-7d3f-4e2b-9a1c-5d6e7f8a9b0c',
  sms: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d', whatsapp: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
};
const SMS_TOKEN = 'delivery-report-token-for-tests-0123456789abcdef';
const IN_HOURS = () => new Date('2026-12-15T08:00:00Z'); // 10:00 in Lusaka
const AFTER_HOURS = () => new Date('2026-12-15T19:30:00Z'); // 21:30 in Lusaka

class AuthQuery {
  constructor(data) { this.data = data; }
  select() { return this; } eq() { return this; } in() { return this; } is() { return this; } order() { return this; } limit() { return this; }
  maybeSingle() { return Promise.resolve({ data: Array.isArray(this.data) ? this.data[0] ?? null : this.data, error: null }); }
  single() { return this.maybeSingle(); }
  then(resolve, reject) { return Promise.resolve({ data: this.data, error: null }).then(resolve, reject); }
}
function authDatabase({ permissions = ['organization.manage', 'communication.send', 'communication.read', 'customer.read', 'customer.write', 'asset.read'], capabilities = ['COLLECTIONS', 'WARRANTY'] } = {}) {
  const rows = {
    actors: { id: ids.actor, auth_user_id: ids.user, status: 'ACTIVE' },
    memberships: [{ id: ids.membership, organization_id: ids.organization, role_id: ids.role, status: 'ACTIVE' }],
    organizations: { id: ids.organization, status: 'ACTIVE' },
    membership_roles: [{ role_id: ids.role, roles: { key: 'OWNER' } }],
    role_permissions: permissions.map((key) => ({ permissions: { key } })),
    operating_model_profiles: null,
    organization_capabilities: capabilities.map((capability_key) => ({ capability_key, status: 'ENABLED', configuration: {} })),
    organization_policies: [],
  };
  return { auth: { getUser: async () => ({ data: { user: { id: ids.user } }, error: null }) }, from: (table) => new AuthQuery(rows[table] ?? []) };
}

/** Small in-memory table store that honours eq / in / is filters. */
class MemoryQuery {
  constructor(db, table) { this.db = db; this.table = table; this.filters = []; this.op = 'select'; }
  select() { return this; }
  insert(value) { this.op = 'insert'; this.value = value; return this; }
  update(value) { this.op = 'update'; this.value = value; return this; }
  eq(column, value) { this.filters.push((row) => row[column] === value); return this; }
  in(column, values) { this.filters.push((row) => values.includes(row[column])); return this; }
  not(column, operator, value) { assert.equal(operator,'is'); this.filters.push(row => (row[column] ?? null) !== value); return this; }
  is(column, value) { this.filters.push((row) => (row[column] ?? null) === value); return this; }
  order() { return this; } limit() { return this; }
  run() {
    const rows = (this.db.tables[this.table] ??= []);
    if (this.op === 'insert') {
      if (this.table === 'communication_messages' && rows.some((row) => row.organization_id === this.value.organization_id && (
        row.idempotency_key === this.value.idempotency_key || (
          ['UNKNOWN', 'QUEUED'].includes(row.delivery_status) && row.direction === 'OUTBOUND' && row.channel === 'SMS' &&
          row.provenance?.source === 'ENERLECTRA_DIRECT_SMS' && this.value.provenance?.source === 'ENERLECTRA_DIRECT_SMS' &&
          row.contact_id === this.value.contact_id
        ) || (
          ['UNKNOWN', 'QUEUED'].includes(row.delivery_status) && row.direction === 'OUTBOUND' && row.channel === this.value.channel &&
          row.provenance?.source === 'ENERLECTRA_CUSTOMER_NOTICE' && this.value.provenance?.source === 'ENERLECTRA_CUSTOMER_NOTICE' &&
          row.provenance.notice_purpose === this.value.provenance.notice_purpose && row.provenance.notice_source_id === this.value.provenance.notice_source_id
        )
      ))) {
        return { data: null, error: { code: '23505' } };
      }
      if (this.table === 'customer_message_opt_outs' && rows.some((row) => row.customer_id === this.value.customer_id && row.channel === this.value.channel && !row.withdrawn_at)) {
        return { data: null, error: { code: '23505' } };
      }
      const row = { id: 'row-' + (++this.db.sequence), ...this.value };
      rows.push(row); this.db.writes.push({ table: this.table, insert: row });
      return { data: [row], error: null };
    }
    const matched = rows.filter((row) => this.filters.every((filter) => filter(row)));
    if (this.op === 'update') {
      for (const row of matched) Object.assign(row, this.value);
      this.db.writes.push({ table: this.table, update: this.value, count: matched.length });
      return { data: matched, error: null };
    }
    if (this.table === 'asset_warranty_coverages') {
      return { data: matched.map((row) => ({ ...row, asset: this.db.tables.assets.find((asset) => asset.id === row.asset_id) })), error: null };
    }
    return { data: matched, error: null };
  }
  maybeSingle() { const { data, error } = this.run(); return Promise.resolve({ data: data?.[0] ?? null, error }); }
  single() { return this.maybeSingle(); }
  then(resolve, reject) { return Promise.resolve(this.run()).then(resolve, reject); }
}

function serviceDatabase({ phone = '0971 234 567', whatsappTemplates = null, optOuts = [] } = {}) {
  const db = { sequence: 0, writes: [] };
  db.tables = {
    organizations: [{ id: ids.organization, name: 'Sunrise Solar' }],
    customers: [{ id: ids.customer, organization_id: ids.organization, name: 'Mwila Banda', phone, status: 'ACTIVE' }],
    collection_obligations: [{ id: ids.obligation, organization_id: ids.organization, customer_id: ids.customer, description: 'December instalment', amount_due: 1500, amount_allocated: 250, currency: 'ZMW', due_at: '2026-12-20T00:00:00Z', status: 'PARTIALLY_PAID' }],
    warranty_claims: [{ id: ids.claim, organization_id: ids.organization, customer_id: ids.customer, title: 'Inverter fault', status: 'APPROVED' }],
    assets: [],
    asset_warranty_coverages: [],
    customer_message_opt_outs: optOuts.map((channel, index) => ({ id: 'opt-' + index, organization_id: ids.organization, customer_id: ids.customer, channel, recorded_at: '2026-12-01T00:00:00Z', withdrawn_at: null })),
    integration_connections: [
      { id: ids.sms, organization_id: ids.organization, provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', connector_key: 'africas_talking',
        credential_ciphertext: encryptConnectorCredentials({ username: 'sandbox', api_key: 'atsk_test_key_0000000000', environment: 'sandbox' }),
        credential_digest: createHash('sha256').update(SMS_TOKEN, 'utf8').digest('hex'),
        configuration: { environment: 'sandbox' }, access_scopes: { read: false, proposed_write: false, execute: false } },
      { id: ids.whatsapp, organization_id: ids.organization, provider_key: 'WHATSAPP_BUSINESS', status: 'ACTIVE', connector_key: 'whatsapp',
        credential_ciphertext: encryptConnectorCredentials({ access_token: 'test-meta-token', phone_number_id: '12345678901', waba_id: '1', verify_token: 'v' }),
        configuration: { phone_number_id: '12345678901', granted_provider_scopes: ['whatsapp_business_messaging'], ...(whatsappTemplates ? { message_templates: whatsappTemplates } : {}) },
        access_scopes: { read: true, proposed_write: false, execute: false } },
    ],
    communication_contacts: [],
    communication_messages: [],
  };
  return { ...db, from: (table) => new MemoryQuery(db, table), get tables() { return db.tables; }, get writes() { return db.writes; } };
}

function providerStub() {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('africastalking')) {
      return Response.json({ SMSMessageData: { Recipients: [{ number: '+260971234567', statusCode: 101, status: 'Success', cost: 'ZMW 0.2400', messageId: 'ATXid_test_' + calls.length }] } }, { status: 201 });
    }
    return Response.json({ messages: [{ id: 'wamid.test-' + calls.length }] });
  };
  return { calls, fetcher };
}

async function withServer(authDb, serviceDb, options, run) {
  const app = express(); app.use(express.json());
  app.use('/api/customer-messages', createCustomerSmsRouter(authDb, serviceDb, options));
  app.use('/api/customer-messages', createCustomerMessagesRouter(authDb, serviceDb, options));
  const server = app.listen(0); await once(server, 'listening');
  try { return await run('http://127.0.0.1:' + server.address().port + '/api/customer-messages'); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
const headers = { authorization: 'Bearer session-token', 'x-organization-id': ids.organization, 'content-type': 'application/json' };
const post = (url, body) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });

test('payment reminder options show the composed text, a masked number and which channels can reach the customer', async () => {
  const serviceDb = serviceDatabase();
  await withServer(authDatabase(), serviceDb, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const response = await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.text, /^Hello Mwila Banda, this is Sunrise Solar\. Your payment of ZMW 1,250\.00/);
    assert.equal(body.customer.phone, '+26097••• 4567');
    assert.equal(body.customer.operator, 'AIRTEL');
    assert.deepEqual(body.channels.find((item) => item.channel === 'SMS'), { channel: 'SMS', available: true, reason: null, mode: 'SMS', environment: 'sandbox' });
    assert.equal(body.channels.find((item) => item.channel === 'WHATSAPP').reason, 'WHATSAPP_OUTBOUND_DISABLED');
    assert.equal(body.withinHours, true);
  });
});

test('an SMS payment reminder goes to the sandbox once per idempotency key and is recorded in history', async () => {
  const serviceDb = serviceDatabase();
  const provider = providerStub();
  await withServer(authDatabase(), serviceDb, { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const request = { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'SMS', idempotencyKey: 'reminder-1' };
    const first = await post(base + '/send', request);
    assert.equal(first.status, 201);
    const sent = await first.json();
    assert.equal(sent.message.delivery_status, 'SENT');
    assert.equal(sent.message.provider_message_id, 'ATXid_test_1');
    assert.equal(sent.environment, 'sandbox');
    const again = await post(base + '/send', request);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).alreadySubmitted, true);
  });
  assert.equal(provider.calls.length, 1, 'the second request must not reach the provider');
  assert.equal(provider.calls[0].url, 'https://api.sandbox.africastalking.com/version1/messaging');
  assert.equal(new URLSearchParams(provider.calls[0].init.body).get('to'), '+260971234567');
  const contact = serviceDb.tables.communication_contacts[0];
  assert.equal(contact.external_contact_id, 'sms:+260971234567');
  assert.equal(contact.customer_id, ids.customer);
  const message = serviceDb.tables.communication_messages[0];
  assert.equal(message.channel, 'SMS');
  assert.equal(message.provenance.notice_purpose, 'COLLECTION_PAYMENT_REMINDER');
  assert.equal(message.provenance.actor_id, ids.actor);
});

test('opt-outs, quiet hours and the test allow-list stop a send before the provider is called', async () => {
  const provider = providerStub();
  const request = { purpose: 'WARRANTY_CLAIM_UPDATE', sourceId: ids.claim, channel: 'SMS', idempotencyKey: 'claim-1' };
  await withServer(authDatabase(), serviceDatabase({ optOuts: ['ALL'] }), { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const response = await post(base + '/send', request);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'CUSTOMER_OPTED_OUT');
  });
  await withServer(authDatabase(), serviceDatabase(), { now: AFTER_HOURS, fetcher: provider.fetcher }, async (base) => {
    const response = await post(base + '/send', request);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'CUSTOMER_NOTICE_OUTSIDE_HOURS');
  });
  process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS = '+260960000001';
  try {
    await withServer(authDatabase(), serviceDatabase(), { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
      const response = await post(base + '/send', request);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'CUSTOMER_MESSAGING_RECIPIENT_NOT_ALLOWED');
    });
  } finally { delete process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS; }
  assert.equal(provider.calls.length, 0);
});

test('payment reminders need financial authority and every notice needs communication.send', async () => {
  const provider = providerStub();
  const request = { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'SMS', idempotencyKey: 'reminder-2' };
  await withServer(authDatabase({ permissions: ['communication.send', 'customer.read'] }), serviceDatabase(), { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const response = await post(base + '/send', request);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'MISSING_FINANCIAL_AUTHORITY');
  });
  await withServer(authDatabase({ permissions: ['organization.manage', 'customer.read'] }), serviceDatabase(), { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const response = await post(base + '/send', request);
    assert.equal(response.status, 403);
  });
  await withServer(authDatabase({ capabilities: ['COLLECTIONS'] }), serviceDatabase(), { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const response = await post(base + '/send', { ...request, purpose: 'WARRANTY_CLAIM_UPDATE', sourceId: ids.claim });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'CAPABILITY_NOT_ENABLED');
  });
  assert.equal(provider.calls.length, 0);
});

test('WhatsApp warranty notices use the mapped approved template outside the 24-hour window', async () => {
  const serviceDb = serviceDatabase({ whatsappTemplates: { WARRANTY_CLAIM_UPDATE: { name: 'enerlectra_warranty_claim_update', language: 'en' } } });
  const provider = providerStub();
  await withServer(authDatabase(), serviceDb, { now: IN_HOURS, fetcher: provider.fetcher, testWhatsAppEnabled: true }, async (base) => {
    const response = await post(base + '/send', { purpose: 'WARRANTY_CLAIM_UPDATE', sourceId: ids.claim, channel: 'WHATSAPP', idempotencyKey: 'claim-wa-1' });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).message.message_type, 'template');
  });
  assert.equal(provider.calls.length, 1);
  assert.match(provider.calls[0].url, /\/v24\.0\/12345678901\/messages$/);
  const body = JSON.parse(provider.calls[0].init.body);
  assert.equal(body.to, '260971234567');
  assert.equal(body.template.name, 'enerlectra_warranty_claim_update');
  assert.deepEqual(body.template.components[0].parameters.map((item) => item.text), ['Mwila Banda', 'Sunrise Solar', 'Inverter fault', 'has been approved']);
  assert.equal(serviceDb.tables.communication_contacts[0].external_contact_id, 'wa:260971234567');
});

test('opt-outs are recorded per channel and only withdrawn by staff who can edit customers', async () => {
  const serviceDb = serviceDatabase();
  await withServer(authDatabase(), serviceDb, { now: IN_HOURS }, async (base) => {
    const created = await post(base + '/opt-outs', { customerId: ids.customer, channel: 'SMS', reason: 'Asked by phone' });
    assert.equal(created.status, 201);
    const { optOut } = await created.json();
    const options = await (await fetch(base + '/options?purpose=WARRANTY_CLAIM_UPDATE&sourceId=' + ids.claim, { headers })).json();
    assert.equal(options.channels.find((item) => item.channel === 'SMS').reason, 'CUSTOMER_OPTED_OUT');
    const withdrawn = await post(base + '/opt-outs/' + 'a0000000-0000-4000-8000-000000000000' + '/withdraw', {});
    assert.equal(withdrawn.status, 404);
    assert.ok(optOut.id);
  });
  await withServer(authDatabase({ permissions: ['communication.send', 'customer.read'] }), serviceDb, { now: IN_HOURS }, async (base) => {
    const response = await post(base + '/opt-outs/a0000000-0000-4000-8000-000000000000/withdraw', {});
    assert.equal(response.status, 403);
  });
});

test("Africa's Talking delivery reports update the matching message and never move it backwards", async () => {
  const serviceDb = serviceDatabase();
  serviceDb.tables.communication_messages.push({ id: 'message-1', organization_id: ids.organization, connection_id: ids.sms, channel: 'SMS', direction: 'OUTBOUND', provider_message_id: 'ATXid_42', delivery_status: 'SENT', provenance: {} });
  await withServer(authDatabase(), serviceDb, {}, async (base) => {
    const report = (token, status) => fetch(base + '/sms/delivery-reports/' + token, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id: 'ATXid_42', status, phoneNumber: '+260971234567', networkCode: '64502' }).toString(),
    });
    assert.equal((await report('wrong-token-that-is-long-enough-0123456789', 'Success')).status, 401);
    assert.equal((await report(SMS_TOKEN, 'Success')).status, 200);
    assert.equal(serviceDb.tables.communication_messages[0].delivery_status, 'DELIVERED');
    const late = await report(SMS_TOKEN, 'Sent');
    assert.equal((await late.json()).unchanged, true);
  });
  assert.equal(serviceDb.tables.communication_messages[0].delivery_status, 'DELIVERED');
  assert.equal(serviceDb.tables.communication_messages[0].provenance.delivery_report.status, 'Success');
});

test('an unconfirmed SMS will not send again with the same or a new key', async () => {
  const db = serviceDatabase();
  let attempts = 0;
  const fetcher = async () => { attempts++; throw new Error('simulated lost response'); };
  const request = { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'SMS', idempotencyKey: 'lost-response-1' };
  await withServer(authDatabase(), db, { now: IN_HOURS, fetcher }, async (base) => {
    const first = await post(base + '/send', request);
    assert.equal(first.status, 202);
    assert.equal((await first.json()).outcomeUnknown, true);
    const repeat = await post(base + '/send', request);
    assert.equal(repeat.status, 200);
    const replay = await repeat.json();
    assert.equal(replay.outcomeUnknown, true);
    assert.equal(replay.message.delivery_status, 'UNKNOWN');
    const newKey = await post(base + '/send', { ...request, idempotencyKey: 'lost-response-2' });
    assert.equal(newKey.status, 409);
    assert.equal((await newKey.json()).code, 'CUSTOMER_NOTICE_ATTEMPT_UNRESOLVED');
  });
  assert.equal(attempts, 1);
  assert.equal(db.tables.communication_messages.length, 1);
});

test('a live SMS account sends only after its own live test, and WhatsApp is disabled on the hosted path', async () => {
  const db = serviceDatabase({ whatsappTemplates: { WARRANTY_CLAIM_UPDATE: { name: 'enerlectra_warranty_claim_update', language: 'en' } } });
  db.tables.integration_connections.find(row => row.provider_key === 'AFRICAS_TALKING_SMS').configuration.environment = 'live';
  const provider = providerStub();
  await withServer(authDatabase(), db, { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    for (const [channel, code] of [['SMS', 'SMS_LIVE_TEST_REQUIRED'], ['WHATSAPP', 'WHATSAPP_OUTBOUND_DISABLED']]) {
      const response = await post(base + '/send', { purpose: 'WARRANTY_CLAIM_UPDATE', sourceId: ids.claim, channel, idempotencyKey: 'default-off-' + channel });
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, code);
    }
  });
  assert.equal(provider.calls.length, 0);
});

const REPLY_CODE = '12345';
const SIMULATOR_PHONE = '+260971234567';
const INCOMING_KEY = 'a'.repeat(43);
const directPath = '/customers/' + ids.customer + '/sms';
function directDb({ environment = 'sandbox', ...options } = {}) {
  const db = serviceDatabase(options);
  const connection = db.tables.integration_connections[0];
  connection.sms_inbound_digest = createHash('sha256').update(INCOMING_KEY).digest('hex');
  connection.configuration = { environment, reply_shortcode: REPLY_CODE };
  connection.credential_ciphertext = encryptConnectorCredentials({
    environment, username: environment === 'sandbox' ? 'sandbox' : 'solar-co', api_key: 'fake-test-key-only-0000', reply_shortcode: REPLY_CODE,
  });
  const incoming = [];
  db.rpc = async (func, args) => {
    if (func === 'customer_sms_number_matches') {
      return { data: db.tables.customers.filter(row => row.organization_id === args.p_org &&
        row.phone.replace(/\D/g,'').slice(-9) === args.p_phone.slice(-9)).map(row => ({id:row.id})), error:null };
    }
    assert.equal(func, 'customer_sms_receive');
    incoming.push(args);
    const contact = db.tables.communication_contacts.find(row => row.organization_id === args.p_org &&
      row.connection_id === args.p_connection && row.external_contact_id === `sms-thread:${args.p_environment}:${args.p_route}:${args.p_phone}`);
    if (contact && !db.tables.communication_messages.some(row => row.provider_message_id === args.p_provider_id && row.connection_id === args.p_connection)) {
      db.tables.communication_messages.push({
        id: randomUUID(), organization_id: args.p_org, connection_id: args.p_connection, contact_id: contact.id,
        provider_message_id: args.p_provider_id, direction:'INBOUND', channel:'SMS', delivery_status:'RECEIVED', text_body:args.p_body,
      });
    }
    return { data: true, error: null };
  };
  return { db, incoming };
}
function callback(base, key = INCOMING_KEY, fields = {}) {
  return fetch(base + '/sms/incoming?key=' + key, {
    method:'POST', body:new URLSearchParams({ from: SIMULATOR_PHONE, to: REPLY_CODE, id:'test-inbound-001', text:'Thanks, please call me.', ...fields }),
  });
}

test('customer record sends once from its reply shortcode; callback appears in the same conversation', async () => {
  const {db, incoming} = directDb();
  const provider = providerStub();
  await withServer(authDatabase(), db, { now: IN_HOURS, fetcher:provider.fetcher }, async base => {
    const setup = await (await fetch(base + directPath, {headers})).json();
    assert.equal(setup.canSend, true);
    assert.equal(setup.replyShortcode, REPLY_CODE);
    const send = {requestId:randomUUID(),text:'Can we visit tomorrow?'};
    assert.equal((await post(base+directPath, send)).status, 201);
    assert.equal((await post(base+directPath, send)).status, 200);
    assert.equal((await post(base+directPath, {...send,text:'different text'})).status, 409);
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0].url, 'https://api.sandbox.africastalking.com/version1/messaging');
    assert.equal(new URLSearchParams(provider.calls[0].init.body).get('from'), REPLY_CODE);
    assert.equal(new URLSearchParams(provider.calls[0].init.body).get('to'), SIMULATOR_PHONE);
    assert.equal((await callback(base, 'b'.repeat(43))).status,401);
    assert.equal((await callback(base, INCOMING_KEY, {to:'99999'})).status,400);
    assert.equal(incoming.length,0);
    assert.equal((await callback(base, INCOMING_KEY,{organizationId:randomUUID()})).status,200);
    assert.equal((await callback(base)).status,200);
    assert.equal(incoming[0].p_org,ids.organization);
    assert.equal(incoming[0].p_connection,ids.sms);
    const thread = await (await fetch(base + directPath, {headers})).json();
    assert.deepEqual(thread.messages.map(m=>m.direction).sort(),['INBOUND','OUTBOUND']);
    assert.ok(thread.messages.some(m=>m.text_body==='Thanks, please call me.'));
    assert.equal(JSON.stringify(thread).includes('sms_inbound_digest'), false);
  });
});

test('shared phone, opt-out, foreign record, and live default produce no provider send', async () => {
  const provider = providerStub();
  const { db } = directDb();
  const send = {requestId:randomUUID(),text:'Follow-up'};
  const otherId = randomUUID();
  db.tables.customers.push({ ...db.tables.customers[0], id:otherId, organization_id: randomUUID() });
  await withServer(authDatabase(), db, { now:IN_HOURS, fetcher:provider.fetcher }, async base => {
    assert.equal((await post(base+'/customers/'+otherId+'/sms',send)).status,404);
    db.tables.customers.push({...db.tables.customers[0], id:randomUUID(), phone:SIMULATOR_PHONE});
    assert.equal((await post(base+directPath,send)).status,409);
    db.tables.customers.pop();
    db.tables.customer_message_opt_outs.push({organization_id:ids.organization,customer_id:ids.customer,channel:'SMS'});
    assert.equal((await post(base+directPath,send)).status,409);
  });
  await withServer(authDatabase(), directDb({environment:'live'}).db, {now:IN_HOURS,fetcher:provider.fetcher}, async base => {
    assert.equal((await post(base+directPath,send)).status,409);
  });
  assert.equal(provider.calls.length,0);
});

test('viewer reads but cannot send or rotate the callback; owner rotation revokes the old address', async () => {
  const { db } = directDb();
  const provider = providerStub();
  await withServer(authDatabase({permissions:['customer.read','communication.read']}),db,{fetcher:provider.fetcher},async base => {
    assert.equal((await fetch(base+directPath,{headers})).status,200);
    assert.equal((await post(base+directPath,{requestId:randomUUID(),text:'No'})).status,403);
    assert.equal((await post(base+'/sms/incoming-endpoint/'+ids.sms,{})).status,403);
  });
  await withServer(authDatabase(),db,{fetcher:provider.fetcher},async base => {
    const rotate = await post(base+'/sms/incoming-endpoint/'+ids.sms,{});
    assert.equal(rotate.status,200);
    const key = new URL((await rotate.json()).path,base).searchParams.get('key');
    assert.equal((await callback(base)).status,401);
    assert.equal((await callback(base,key)).status,200);
  });
  assert.equal(provider.calls.length,0);
});

test('a provider timeout is unconfirmed and a fresh request key cannot send another text', async () => {
  const { db } = directDb();
  let calls=0;
  await withServer(authDatabase(),db,{now:IN_HOURS,fetcher:async()=>{calls++;throw new Error('timeout');}},async base => {
    const payload={requestId:randomUUID(),text:'Text'};
    const unknown=await post(base+directPath,payload);
    assert.equal(unknown.status,202);
    assert.equal((await unknown.json()).message.delivery_status,'UNKNOWN');
    assert.equal((await post(base+directPath,payload)).status,200);
    assert.equal((await post(base+directPath,{...payload,requestId:randomUUID()})).status,409);
  });
  assert.equal(calls,1);
});

test('with nothing connected, staff send from their own phone and the message is kept in history once', async () => {
  const serviceDb = serviceDatabase();
  serviceDb.tables.integration_connections.length = 0; // no SMS or WhatsApp account connected
  const provider = providerStub();
  await withServer(authDatabase(), serviceDb, { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
    const options = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
    assert.ok(options.channels.every((item) => !item.available), 'No automatic channel without a connection');
    assert.equal(options.fromPhone.available, true);
    const text = encodeURIComponent(options.text);
    assert.equal(options.fromPhone.whatsappUrl, 'https://wa.me/260971234567?text=' + text);
    assert.equal(options.fromPhone.smsUrl, 'sms:+260971234567?body=' + text);

    const request = { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'WHATSAPP', idempotencyKey: 'phone-1' };
    const first = await post(base + '/sent-from-phone', request);
    assert.equal(first.status, 201);
    const again = await post(base + '/sent-from-phone', request);
    assert.equal((await again.json()).alreadySubmitted, true);
    const saved = serviceDb.tables.communication_messages;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].connection_id, null);
    assert.equal(saved[0].delivery_status, 'SENT');
    assert.equal(saved[0].text_body, options.text);
    assert.equal(saved[0].provenance.send_mode, 'STAFF_PHONE');
    assert.equal(saved[0].provenance.actor_id, ids.actor);
    assert.equal(serviceDb.tables.communication_contacts[0].customer_id, ids.customer);
    assert.equal(provider.calls.length, 0, 'Nothing goes through a provider');
  });
});

test('phone links respect opt-outs and need a phone number', async () => {
  const optedOutOfWhatsApp = serviceDatabase({ optOuts: ['WHATSAPP'] });
  await withServer(authDatabase(), optedOutOfWhatsApp, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const options = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
    assert.equal(options.fromPhone.whatsappUrl, null);
    assert.match(options.fromPhone.smsUrl, /^sms:\+260971234567\?body=/);
    const refused = await post(base + '/sent-from-phone', { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'WHATSAPP', idempotencyKey: 'phone-2' });
    assert.equal(refused.status, 409);
    assert.equal(optedOutOfWhatsApp.tables.communication_messages.length, 0);
  });
  const allOut = serviceDatabase({ optOuts: ['ALL'] });
  await withServer(authDatabase(), allOut, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const options = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
    assert.deepEqual(options.fromPhone, { available: false, reason: 'CUSTOMER_OPTED_OUT', whatsappUrl: null, smsUrl: null });
  });
  const noPhone = serviceDatabase({ phone: null });
  await withServer(authDatabase(), noPhone, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const options = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
    assert.equal(options.fromPhone.reason, 'CUSTOMER_PHONE_MISSING');
  });
  const viewer = serviceDatabase();
  await withServer(authDatabase({ permissions: ['communication.read', 'customer.read'] }), viewer, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const refused = await post(base + '/sent-from-phone', { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'SMS', idempotencyKey: 'phone-3' });
    assert.equal(refused.status, 403, 'Only people who may message customers can record a send');
  });
});

test('a PAYGo customer waiting for a token can be told their payment arrived, from the staff phone', async () => {
  const serviceDb = serviceDatabase();
  serviceDb.tables.integration_connections.length = 0;
  serviceDb.tables.paygo_accounts = [{ id: 'acc-1', organization_id: ids.organization, customer_id: ids.customer }];
  serviceDb.tables.paygo_payments = [{ id: ids.claim, organization_id: ids.organization, account_id: 'acc-1', amount: 100, currency: 'ZMW' }];
  serviceDb.tables.paygo_tokens = [];
  const auth = authDatabase({ capabilities: ['PAYGO'], permissions: ['communication.send', 'communication.read', 'customer.read'] });
  await withServer(auth, serviceDb, { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const response = await fetch(base + '/options?purpose=PAYGO_PAYMENT_RECEIVED&sourceId=' + ids.claim, { headers });
    assert.equal(response.status, 200);
    const options = await response.json();
    assert.equal(options.text, 'Hello Mwila Banda, this is Sunrise Solar. We have recorded your payment of ZMW 100.00. Token delivery has not been confirmed. Please reply if you need help.');
    assert.equal(options.fromPhone.available, true);
    const saved = await post(base + '/sent-from-phone', { purpose: 'PAYGO_PAYMENT_RECEIVED', sourceId: ids.claim, channel: 'SMS', idempotencyKey: 'paid-1' });
    assert.equal(saved.status, 201);
    serviceDb.tables.paygo_tokens.push({ id: 't1', organization_id: ids.organization, payment_id: ids.claim, delivery_status: 'SENT' });
    const late = await fetch(base + '/options?purpose=PAYGO_PAYMENT_RECEIVED&sourceId=' + ids.claim, { headers });
    assert.equal(late.status >= 400, true, 'Once the token is sent, the holding message is no longer offered');
    serviceDb.tables.paygo_tokens=[];
    serviceDb.tables.paygo_payments[0].payment_check_id='payment-check';
    serviceDb.tables.payment_reconciliation_cases=[{id:'payment-check',organization_id:ids.organization,details:{statementEvidence:{status:'REVERSED'}}}];
    const reversed=await fetch(base+'/options?purpose=PAYGO_PAYMENT_RECEIVED&sourceId='+ids.claim,{headers});
    assert.equal(reversed.status,409);assert.equal((await reversed.json()).code,'CUSTOMER_NOTICE_PAYMENT_NOT_CURRENT');

  });
  await withServer(authDatabase({ capabilities: ['COLLECTIONS'] }), serviceDatabase(), { now: IN_HOURS, fetcher: providerStub().fetcher }, async (base) => {
    const refused = await fetch(base + '/options?purpose=PAYGO_PAYMENT_RECEIVED&sourceId=' + ids.claim, { headers });
    assert.equal(refused.status, 409, 'Only workspaces with PAYGo turned on');
  });
});

test('once the company passes its live test, live SMS reaches real customers; the platform stop and new credentials stop it again', async () => {
  const { credentialFingerprint } = await import('../server/src/services/liveSending.ts');
  const db = serviceDatabase();
  const sms = db.tables.integration_connections.find(row => row.provider_key === 'AFRICAS_TALKING_SMS');
  sms.credential_ciphertext = encryptConnectorCredentials({ username: 'solar-co', api_key: 'atsk_live_key_00000000000', environment: 'live' });
  sms.configuration = { environment: 'live', live_verification: { verified_at: '2026-12-16T09:00:00Z', method: 'SMS_CODE_TO_OWN_PHONE', credential_fingerprint: credentialFingerprint(sms.credential_ciphertext) } };
  const provider = providerStub();
  const previous = process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS;
  process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS = '+260970000000'; // a test list does not limit a verified account
  try {
    await withServer(authDatabase(), db, { now: IN_HOURS, fetcher: provider.fetcher }, async (base) => {
      const sent = await post(base + '/send', { purpose: 'COLLECTION_PAYMENT_REMINDER', sourceId: ids.obligation, channel: 'SMS', idempotencyKey: 'verified-live-1' });
      assert.equal(sent.status, 201);
      assert.equal((await sent.json()).environment, 'live');
      assert.equal(provider.calls.length, 1);
      process.env.SMS_LIVE_STOP = 'true';
      const stopped = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
      assert.equal(stopped.channels.find(c => c.channel === 'SMS').reason, 'SMS_LIVE_STOPPED');
      delete process.env.SMS_LIVE_STOP;
      sms.credential_ciphertext = encryptConnectorCredentials({ username: 'solar-co', api_key: 'atsk_live_key_11111111111', environment: 'live' });
      const changed = await (await fetch(base + '/options?purpose=COLLECTION_PAYMENT_REMINDER&sourceId=' + ids.obligation, { headers })).json();
      assert.equal(changed.channels.find(c => c.channel === 'SMS').reason, 'SMS_LIVE_TEST_REQUIRED', 'New account details need a new test');
    });
  } finally {
    delete process.env.SMS_LIVE_STOP;
    if (previous === undefined) delete process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS; else process.env.CUSTOMER_MESSAGING_ALLOWED_RECIPIENTS = previous;
  }
});

test('hosted customer updates use only a single verified chat, current preview and explicit send; a later job state gets a new notice',async()=>{
  const db=serviceDatabase();const provider=providerStub();
  const job='b1111111-0000-4000-8000-000000000010',site='b1111111-0000-4000-8000-000000000011',contact='b1111111-0000-4000-8000-000000000012';
  db.tables.installation_orders=[{id:job,organization_id:ids.organization,customer_id:ids.customer,site_id:site,status:'INSTALLED',title:'PRIVATE INTERNAL COST',outcome:'PRIVATE NOTES'}];
  db.tables.sites=[{id:site,organization_id:ids.organization,customer_id:ids.customer}];
  db.tables.communication_contacts=[{id:contact,organization_id:ids.organization,connection_id:ids.whatsapp,channel:'WHATSAPP',external_contact_id:'wa:260971234567',customer_id:ids.customer,verification_status:'VERIFIED'}];
  db.tables.communication_messages=[{id:'incoming',organization_id:ids.organization,connection_id:ids.whatsapp,contact_id:contact,channel:'WHATSAPP',direction:'INBOUND',occurred_at:'2026-12-15T07:00:00Z'}];
  const permissions=['communication.read','communication.send','customer.read','site.read','work.read','work.assign'];
  await withServer(authDatabase({permissions,capabilities:['INSTALLATION']}),db,{now:IN_HOURS,fetcher:provider.fetcher},async base=>{
    const purpose='INSTALLATION_STATUS_UPDATE';const preview=async()=>{const r=await fetch(base+'/options?purpose='+purpose+'&sourceId='+job,{headers});assert.equal(r.status,200);return r.json();};
    const a=await preview();assert.match(a.text,/recorded as complete/);assert.match(a.text,/Testing and handover are separate/);assert.doesNotMatch(a.text,/PRIVATE/);
    assert.equal(a.channels.find(c=>c.channel==='WHATSAPP').mode,'WHATSAPP_TEXT');
    assert.equal(provider.calls.length,0);
    const send=v=>post(base+'/send',{purpose,sourceId:job,channel:'WHATSAPP',expectedVersion:v,idempotencyKey:'notice:'+v+':WHATSAPP'});
    assert.equal((await send('stale')).status,409);assert.equal(provider.calls.length,0);
    const sent=await send(a.version);assert.equal(sent.status,201);assert.equal((await sent.json()).message.delivery_status,'SENT');
    assert.equal((await send(a.version)).status,200);assert.equal(provider.calls.length,1);
    const b=JSON.parse(provider.calls[0].init.body);assert.equal(b.type,'text');assert.equal(b.text.body,a.text);assert.equal(b.to,'260971234567');
    db.tables.installation_orders[0].status='ON_HOLD';
    const changed=await preview();assert.notEqual(changed.version,a.version);
    assert.equal((await send(a.version)).status,409);
    assert.equal((await send(changed.version)).status,201);assert.equal(provider.calls.length,2);
    db.tables.communication_contacts.push({...db.tables.communication_contacts[0],id:'second',external_contact_id:'wa:260971111111'});
    const ambiguous=await preview();assert.equal(ambiguous.channels.find(c=>c.channel==='WHATSAPP').available,false);
    assert.equal((await send(ambiguous.version)).status,409);assert.equal(provider.calls.length,2);
    db.tables.communication_contacts.pop();db.tables.customer_message_opt_outs.push({organization_id:ids.organization,customer_id:ids.customer,channel:'WHATSAPP',withdrawn_at:null});
    const opted=await preview();assert.equal(opted.channels.find(c=>c.channel==='WHATSAPP').available,false);assert.equal((await send(opted.version)).status,409);assert.equal(provider.calls.length,2);
    db.tables.customer_message_opt_outs=[];db.tables.communication_messages[0].occurred_at='2026-12-13T07:00:00Z';
    const closed=await preview();assert.equal(closed.channels.find(c=>c.channel==='WHATSAPP').available,false);
    assert.equal(provider.calls.length,2);
  });
  await withServer(authDatabase({permissions:permissions.filter(p=>p!=='work.assign'),capabilities:['INSTALLATION']}),db,{now:IN_HOURS,fetcher:provider.fetcher},async base=>{
    assert.equal((await fetch(base+'/options?purpose=INSTALLATION_STATUS_UPDATE&sourceId='+job,{headers})).status,403);
  });
});

test('commissioning and field-visit previews use the customer of the verified record, never outcomes or internal costs',async()=>{
 const db=serviceDatabase();const site='b1111111-0000-4000-8000-000000000015',job='b1111111-0000-4000-8000-000000000016',run='b1111111-0000-4000-8000-000000000017',visit='b1111111-0000-4000-8000-000000000018';
 db.tables.sites=[{id:site,organization_id:ids.organization,customer_id:ids.customer}];
 db.tables.installation_orders=[{id:job,organization_id:ids.organization,customer_id:ids.customer,site_id:site,status:'INSTALLED'}];
 db.tables.commissioning_runs=[{id:run,organization_id:ids.organization,site_id:site,installation_order_id:job,status:'PASSED',outcome:'INTERNAL'}];
 db.tables.field_service_orders=[{id:visit,organization_id:ids.organization,customer_id:ids.customer,site_id:site,status:'COMPLETED',outcome:'UNVERIFIED REPAIR CLAIM'}];
 const auth=authDatabase({permissions:['communication.read','communication.send','customer.read','site.read','work.read','work.assign'],capabilities:['COMMISSIONING','FIELD_SERVICE']});
 await withServer(auth,db,{now:IN_HOURS,fetcher:providerStub().fetcher},async base=>{
   const get=(purpose,sourceId)=>fetch(base+'/options?purpose='+purpose+'&sourceId='+sourceId,{headers});
   const commission=await get('COMMISSIONING_STATUS_UPDATE',run);assert.equal(commission.status,200);assert.match((await commission.json()).text,/Acceptance is still pending/);
   const service=await get('SERVICE_VISIT_STATUS_UPDATE',visit);assert.equal(service.status,200);const text=(await service.json()).text;assert.match(text,/problem remains/);assert.doesNotMatch(text,/UNVERIFIED REPAIR CLAIM/);
   db.tables.installation_orders[0].customer_id='a1111111-0000-4000-8000-000000000019';
   assert.equal((await get('COMMISSIONING_STATUS_UPDATE',run)).status,409);
   db.tables.field_service_orders[0].customer_id='a1111111-0000-4000-8000-000000000019';
   assert.equal((await get('SERVICE_VISIT_STATUS_UPDATE',visit)).status,409);
 });
});

test('verified customer status check is attached to one explicitly sent business notice, never another provider call on replay',async()=>{
 const db=serviceDatabase(),provider=providerStub();
 const contact='c1111111-0000-4000-8000-000000000001',link='c1111111-0000-4000-8000-000000000002';
 db.tables.communication_contacts=[{id:contact,organization_id:ids.organization,connection_id:ids.whatsapp,channel:'WHATSAPP',external_contact_id:'wa:260971234567',customer_id:ids.customer,verification_status:'VERIFIED'}];
 db.tables.communication_messages=[{id:'inbound',organization_id:ids.organization,connection_id:ids.whatsapp,contact_id:contact,channel:'WHATSAPP',direction:'INBOUND',occurred_at:'2026-12-15T07:00:00Z'}];
 let issued=0;
 db.rpc=async(name,args)=>{
   if(name==='issue_customer_status_check'){
     assert.equal(args.p_org,ids.organization);assert.equal(args.p_actor,ids.actor);assert.match(args.p_hash,/^[a-f0-9]{64}$/);
     const queue=db.tables.communication_messages.find(m=>m.id===args.p_message);
     assert.equal(queue.delivery_status,'QUEUED');assert.equal(queue.provenance.include_status_link,true);assert.equal(provider.calls.length,0);
     db.tables.customer_status_check_links=[{id:link,organization_id:ids.organization,customer_id:ids.customer,purpose:'WARRANTY_CLAIM_UPDATE',source_id:ids.claim,token_hash:args.p_hash,revoked_at:null}];
     issued++;return {data:{id:link,expiresAt:'2026-12-22T08:00:00Z'},error:null};
   }
   if(name==='revoke_customer_status_checks'){
     assert.equal(args.p_org,ids.organization);assert.equal(args.p_source,ids.claim);db.tables.customer_status_check_links[0].revoked_at=IN_HOURS().toISOString();
     return {data:1,error:null};
   }
   throw Error('Unexpected RPC');
 };
 await withServer(authDatabase(),db,{now:IN_HOURS,fetcher:provider.fetcher},async base=>{
   const preview=await (await fetch(base+'/options?purpose=WARRANTY_CLAIM_UPDATE&sourceId='+ids.claim,{headers})).json();
   assert.equal(preview.canShareStatus,true);assert.equal(preview.hasStatusLink,false);assert.equal(issued,0);
   const body={purpose:'WARRANTY_CLAIM_UPDATE',sourceId:ids.claim,channel:'WHATSAPP',expectedVersion:preview.version,idempotencyKey:'notice:'+preview.version+':WHATSAPP:status',includeStatusLink:true};
   const res=await post(base+'/send',body);assert.equal(res.status,201,JSON.stringify(await res.clone().json()));
   const sent=JSON.parse(provider.calls[0].init.body);
   const token=sent.text.body.match(/https:\/\/app\.enerlectra\.com\/customer-update#([A-Za-z0-9_-]{43})$/)?.[1];assert.ok(token);
   assert.equal(db.tables.customer_status_check_links[0].token_hash,createHash('sha256').update(token).digest('hex'));
   assert.equal(db.tables.communication_messages.at(-1).text_body,sent.text.body);
   assert.equal((await post(base+'/send',body)).status,200);assert.equal(provider.calls.length,1);assert.equal(issued,1);
   assert.equal((await post(base+'/status-links/revoke',{purpose:body.purpose,sourceId:body.sourceId})).status,200);
   const revoked=await (await fetch(base+'/options?purpose=WARRANTY_CLAIM_UPDATE&sourceId='+ids.claim,{headers})).json();assert.equal(revoked.hasStatusLink,false);
 });
});

test('public customer status route returns only coarse status, never private fields or raw tokens',async()=>{
 const {createPublicCustomerStatusRouter}=await import('../server/src/routes/publicCustomerStatus.ts');
 const token='x'.repeat(43);
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{title:'Installation status',status:'Handover recorded',detail:null,checkedAt:'2026-12-15T08:00:00Z',expiresAt:'2026-12-22T08:00:00Z',customerId:'HIDDEN',notes:'SECRET',amount:123},error:null};}};
 const app=express();app.use(express.json());app.use('/api/public/customer-status',createPublicCustomerStatusRouter(db));
 const server=app.listen(0);await once(server,'listening');
 try{
   const url='http://127.0.0.1:'+server.address().port+'/api/public/customer-status/resolve';
   const r=await post(url,{token});
   assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('referrer-policy'),'no-referrer');
   assert.deepEqual(Object.keys(await r.json()).sort(),['checkedAt','detail','expiresAt','status','title']);
   assert.deepEqual(calls,[{name:'resolve_customer_status_check',args:{p_token_hash:createHash('sha256').update(token).digest('hex')}}]);
   assert.equal((await post(url,{token,customerId:'other'})).status,404);assert.equal(calls.length,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
});
