import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createWhatsAppSupportCasesRouter, caseTitleFromMessage } from '../server/src/routes/whatsappSupportCases.ts';
import { sentLocations, pinPreviewUrl } from '../client/src/lib/sent-locations.ts';

const ORG = '00000000-0000-4000-8000-0000000000aa';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000bb';
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CUSTOMER = id(1), CONTACT = id(2), CONNECTION = id(3), MESSAGE = id(4), SITE = id(5), OUT_OK = id(6), OUT_FAILED = id(7), STRANGER = id(8);

// A small in-memory stand-in for the Supabase query builder: only what the router uses.
function fakeDb(tables) {
  const store = { communication_messages: [], communication_contacts: [], customer_support_cases: [], sites: [], ...tables };
  let next = 100;
  const value = (row, key) => key.includes('->>') ? (row[key.split('->>')[0]] ?? {})[key.split('->>')[1]] : row[key];
  const from = name => {
    const rows = store[name];
    const q = { filters: [], op: 'select', patch: null, limit: Infinity, order: null };
    const run = () => {
      if (q.op === 'insert') {
        if (name === 'customer_support_cases' && rows.some(r => r.organization_id === q.patch.organization_id && r.details?.source_message_id && r.details.source_message_id === q.patch.details?.source_message_id))
          return { data: null, error: { code: '23505', message: 'duplicate' } };
        const now = new Date().toISOString();
        const row = { id: id(++next), status: 'OPEN', created_at: now, updated_at: now, ...q.patch };
        rows.push(row); return { data: [row], error: null };
      }
      let hit = rows.filter(r => q.filters.every(f => f(r)));
      if (q.op === 'update') { hit.forEach(r => Object.assign(r, q.patch)); return { data: hit, error: null }; }
      if (q.order) hit = [...hit].sort((a, b) => (a[q.order.key] < b[q.order.key] ? -1 : 1) * (q.order.ascending ? 1 : -1));
      return { data: hit.slice(0, q.limit), error: null };
    };
    const api = {
      select() { return api; },
      insert(row) { q.op = 'insert'; q.patch = row; return api; },
      update(patch) { q.op = 'update'; q.patch = patch; return api; },
      eq(k, v) { q.filters.push(r => value(r, k) === v); return api; },
      gte(k, v) { q.filters.push(r => r[k] != null && r[k] >= v); return api; },
      order(key, opts) { q.order = { key, ascending: opts?.ascending !== false }; return api; },
      limit(n) { q.limit = n; return api; },
      async maybeSingle() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; },
      async single() { const r = run(); return { data: r.data?.[0] ?? null, error: r.error ?? (r.data?.length ? null : { message: 'none' }) }; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); },
    };
    return api;
  };
  return { store, from };
}

const everyone = ['communication.read', 'communication.send', 'customer.read', 'work.execute'];
function tenant(permissions = everyone, capabilities = ['CUSTOMER_SUPPORT'], organizationId = ORG) {
  return { actorId: id(50), organizationId, membershipId: id(51), roles: ['OWNER'], permissions, correlationId: 'c', requestId: 'r', source: 'api',
    operatingContext: { profileId: null, profileName: null, profileConfiguration: {}, capabilities, capabilityConfiguration: {}, policies: {} } };
}
const reported = '2026-12-21T08:00:00.000Z';
function seed() {
  return fakeDb({
    communication_contacts: [{ id: CONTACT, organization_id: ORG, channel: 'WHATSAPP', customer_id: CUSTOMER, verification_status: 'VERIFIED', display_name: 'Mwila Banda', topics: ['FAULT'], external_contact_id: 'wa:260971234567', connection_id: CONNECTION },
      { id: STRANGER, organization_id: ORG, channel: 'WHATSAPP', customer_id: null, verification_status: 'UNVERIFIED', display_name: 'Unknown' }],
    communication_messages: [
      { id: MESSAGE, organization_id: ORG, contact_id: CONTACT, connection_id: CONNECTION, channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'text', text_body: 'TEST: my inverter shows a red light since this morning', occurred_at: reported, delivery_status: 'RECEIVED' },
      { id: id(9), organization_id: ORG, contact_id: STRANGER, connection_id: CONNECTION, channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'text', text_body: 'hello', occurred_at: reported },
      { id: OUT_OK, organization_id: ORG, contact_id: CONTACT, connection_id: CONNECTION, channel: 'WHATSAPP', direction: 'OUTBOUND', message_type: 'text', text_body: 'TEST: a technician is coming at 10:00', occurred_at: '2026-12-21T09:00:00.000Z', delivery_status: 'DELIVERED' },
      { id: OUT_FAILED, organization_id: ORG, contact_id: CONTACT, connection_id: CONNECTION, channel: 'WHATSAPP', direction: 'OUTBOUND', message_type: 'text', text_body: 'TEST: not sent', occurred_at: '2026-12-21T09:05:00.000Z', delivery_status: 'FAILED' },
    ],
    sites: [{ id: SITE, organization_id: ORG, customer_id: CUSTOMER, status: 'ACTIVE' }],
  });
}
async function serve(db, context) {
  const app = express(); app.use(express.json());
  app.use('/api/communications', createWhatsAppSupportCasesRouter(db, { resolve: async () => context }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/communications';
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  return { call, close: () => server.close() };
}

test('a case opened from a WhatsApp fault carries the customer, the site and the original message', async () => {
  const db = seed(); const api = await serve(db, tenant());
  try {
    assert.deepEqual((await api.call('GET', '/messages/' + MESSAGE + '/support-case')).body.case, null);
    const opened = await api.call('POST', '/messages/' + MESSAGE + '/support-case', {});
    assert.equal(opened.status, 201); assert.equal(opened.body.existing, false);
    const [row] = db.store.customer_support_cases;
    assert.equal(row.customer_id, CUSTOMER); assert.equal(row.site_id, SITE, 'One active site: the case starts at it');
    assert.equal(row.category, 'Fault', 'A chat tagged Fault opens a fault case');
    assert.equal(row.details.source_message_id, MESSAGE); assert.equal(row.details.whatsapp.contact_id, CONTACT);
    assert.equal(row.title, 'TEST: my inverter shows a red light since this morning');
    assert.equal(row.created_by, id(50));
    const again = await api.call('POST', '/messages/' + MESSAGE + '/support-case', {});
    assert.equal(again.status, 200); assert.deepEqual([again.body.existing, again.body.caseId], [true, row.id], 'The same message takes staff to its case');
    assert.equal(db.store.customer_support_cases.length, 1);
    assert.equal((await api.call('GET', '/messages/' + MESSAGE + '/support-case')).body.case.id, row.id);
  } finally { api.close(); }
});

test('no case for an unknown sender, another company, a missing permission or Support turned off', async () => {
  const db = seed();
  let api = await serve(db, tenant());
  try {
    const unknown = await api.call('POST', '/messages/' + id(9) + '/support-case', {});
    assert.deepEqual([unknown.status, unknown.body.code], [409, 'WHATSAPP_CASE_CUSTOMER_REQUIRED']);
    assert.equal((await api.call('POST', '/messages/' + OUT_OK + '/support-case', {})).status, 404, 'Only a message the customer sent');
    assert.equal((await api.call('POST', '/messages/' + MESSAGE + '/support-case', { title: 'x', customerId: CUSTOMER })).status, 400, 'The customer comes from the chat, never the request');
  } finally { api.close(); }
  for (const context of [tenant(everyone, ['CUSTOMER_SUPPORT'], OTHER_ORG), tenant(['communication.read', 'customer.read']), tenant(everyone, [])]) {
    api = await serve(db, context);
    try { assert.notEqual((await api.call('POST', '/messages/' + MESSAGE + '/support-case', {})).status, 201); } finally { api.close(); }
  }
  assert.equal(db.store.customer_support_cases.length, 0);
});

test('reopening the case shows the original message and the replies with their delivery status', async () => {
  const db = seed(); const api = await serve(db, tenant());
  try {
    const { body: { caseId } } = await api.call('POST', '/messages/' + MESSAGE + '/support-case', {});
    const thread = await api.call('GET', '/support-cases/' + caseId + '/whatsapp');
    assert.equal(thread.status, 200); assert.equal(thread.body.available, true);
    assert.deepEqual(thread.body.messages.map(m => [m.id, m.direction, m.status, m.original]),
      [[MESSAGE, 'INBOUND', 'RECEIVED', true], [OUT_OK, 'OUTBOUND', 'DELIVERED', false], [OUT_FAILED, 'OUTBOUND', 'FAILED', false]]);
    assert.equal(thread.body.windowEndsAt, '2026-12-22T08:00:00.000Z', 'Replies allowed for 24 hours after their last message');
    assert.equal(thread.body.canReply, true);
    const recorded = await api.call('POST', '/support-cases/' + caseId + '/whatsapp-replies', { messageId: OUT_OK });
    assert.equal(recorded.status, 201);
    const responses = db.store.customer_support_cases[0].details.responses;
    assert.deepEqual([responses.length, responses[0].channel, responses[0].messageId, responses[0].summary], [1, 'WHATSAPP', OUT_OK, 'TEST: a technician is coming at 10:00']);
    assert.equal((await api.call('POST', '/support-cases/' + caseId + '/whatsapp-replies', { messageId: OUT_OK })).body.duplicate, true);
    assert.equal((await api.call('POST', '/support-cases/' + caseId + '/whatsapp-replies', { messageId: OUT_FAILED })).body.code, 'WHATSAPP_CASE_REPLY_NOT_SENT');
    assert.equal((await api.call('POST', '/support-cases/' + caseId + '/whatsapp-replies', { messageId: MESSAGE })).body.code, 'WHATSAPP_CASE_REPLY_MISMATCH', 'Only an outbound message to this customer');
    assert.equal(db.store.customer_support_cases[0].details.responses.length, 1);
  } finally { api.close(); }
});

test('a role that can read but not send sees the messages without a reply box', async () => {
  const db = seed(); let api = await serve(db, tenant());
  let caseId;
  try { caseId = (await api.call('POST', '/messages/' + MESSAGE + '/support-case', {})).body.caseId; } finally { api.close(); }
  api = await serve(db, tenant(['communication.read', 'customer.read']));
  try {
    assert.equal((await api.call('GET', '/support-cases/' + caseId + '/whatsapp')).body.canReply, false);
    assert.equal((await api.call('POST', '/support-cases/' + caseId + '/whatsapp-replies', { messageId: OUT_OK })).status, 403);
  } finally { api.close(); }
});

test('case titles come from what the customer wrote, kept short', () => {
  assert.equal(caseTitleFromMessage('  battery   not charging ', 'Mwila'), 'battery not charging');
  assert.equal(caseTitleFromMessage(null, 'Mwila Banda'), 'WhatsApp message from Mwila Banda');
  assert.ok(caseTitleFromMessage('x'.repeat(300), null).length <= 120);
});

test('only real locations the customer sent are offered as a site pin, newest first', () => {
  const at = n => `2026-12-2${n}T10:00:00.000Z`;
  const rows = [
    { id: 'a', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'location', occurred_at: at(0), content: { latitude: -14.4469, longitude: 28.4464, name: 'Kabwe, near the market' } },
    { id: 'b', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'location', occurred_at: at(1), content: { latitude: -14.45, longitude: 28.45 } },
    { id: 'c', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'location', occurred_at: at(2), content: { latitude: 0, longitude: 0 } },
    { id: 'd', channel: 'WHATSAPP', direction: 'OUTBOUND', message_type: 'location', occurred_at: at(3), content: { latitude: -15, longitude: 28 } },
    { id: 'e', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'text', occurred_at: at(4), content: {} },
    { id: 'f', channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'location', occurred_at: at(5), content: { latitude: 'x', longitude: 28 } },
  ];
  assert.deepEqual(sentLocations(rows).map(item => item.id), ['b', 'a']);
  assert.equal(sentLocations(rows)[1].name, 'Kabwe, near the market');
  assert.equal(pinPreviewUrl(-14.4469, 28.4464), 'https://www.google.com/maps/search/?api=1&query=-14.446900%2C28.446400');
});
