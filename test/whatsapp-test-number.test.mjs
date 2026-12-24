import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
const { decryptConnectorCredentials } = await import('../server/src/services/integrationCredentialVault.ts');
const { createIntegrationConnectionsRouter } = await import('../server/src/routes/integrationConnections.ts');

// Made-up ids and token only; no request leaves the process.
const INTERNAL = '7a1aa3ad-0aa2-4dde-b500-0e6af8faa70f', CUSTOMER_ORG = '6c0543a9-8ec4-49e5-890b-3c437ec90bba';
const TOKEN = 'EAAtesttokenonly0000000000000000';
class AuthQ {
  constructor(data) { this.data = data; }
  select() { return this; } eq() { return this; } in() { return this; } is() { return this; } order() { return this; } limit() { return this; }
  maybeSingle() { return Promise.resolve({ data: Array.isArray(this.data) ? this.data[0] ?? null : this.data, error: null }); }
  single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve({ data: this.data, error: null }).then(r, j); }
}
const authDb = (org) => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, from: t => new AuthQ({
  actors: { id: 'actor-1', auth_user_id: 'user-1', status: 'ACTIVE' }, memberships: [{ id: 'm1', organization_id: org, role_id: 'r1', status: 'ACTIVE' }],
  organizations: { id: org, status: 'ACTIVE' }, membership_roles: [{ role_id: 'r1', roles: { key: 'OWNER' } }],
  role_permissions: [{ permissions: { key: 'organization.manage' } }], operating_model_profiles: null, organization_capabilities: [], organization_policies: [],
}[t] ?? []) });
class Q {
  constructor(db, table) { this.db = db; this.table = table; this.f = []; this.op = 'select'; }
  select() { return this; } insert(v) { this.op = 'insert'; this.v = v; return this; } update(v) { this.op = 'update'; this.v = v; return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } in(c, vs) { this.f.push(r => vs.includes(r[c])); return this; } limit() { return this; } order() { return this; }
  run() {
    const rows = (this.db[this.table] ??= []);
    if (this.op === 'insert') { const row = { id: 'conn-' + rows.length, ...this.v }; rows.push(row); return { data: [row], error: null }; }
    const hits = rows.filter(r => this.f.every(f => f(r)));
    if (this.op === 'update') hits.forEach(r => Object.assign(r, this.v));
    return { data: hits, error: null };
  }
  maybeSingle() { const { data } = this.run(); return Promise.resolve({ data: data[0] ?? null, error: null }); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
function meta() {
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const u = String(url); calls.push({ url: u, method: init.method ?? 'GET' });
    if (init.headers?.authorization !== 'Bearer ' + TOKEN) return Response.json({ error: { message: 'bad token' } }, { status: 401 });
    if (u.includes('/phone_numbers')) return Response.json({ data: [{ id: '1111111111', display_phone_number: '+1 555-190-7089', verified_name: 'Test Number' }] });
    if (u.endsWith('/subscribed_apps')) return Response.json({ success: true });
    if (u.includes('/message_templates') && (init.method ?? 'GET') === 'GET') return Response.json({ data: [] });
    if (u.includes('/message_templates')) return Response.json({ id: 't', status: 'PENDING', category: 'UTILITY' });
    return Response.json({}, { status: 404 });
  };
  return { calls, fetcher };
}
async function serve(org, db, fetcher, run) {
  const app = express(); app.use(express.json());
  app.use('/c', createIntegrationConnectionsRouter(authDb(org), { from: t => new Q(db, t) }, { fetcher }));
  const server = app.listen(0); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/c/whatsapp/developer-connect';
  const call = (method, body) => fetch(base, { method, headers: { authorization: 'Bearer t', 'x-organization-id': org, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  try { await run(call); } finally { server.close(); }
}

test('only Enerlectra’s own workspace can connect the WhatsApp test number', async () => {
  const db = {}, m = meta();
  await serve(CUSTOMER_ORG, db, m.fetcher, async (call) => {
    assert.deepEqual((await call('GET')).body, { available: false });
    assert.equal((await call('POST', { phoneNumberId: '1111111111', wabaId: '2222222222', accessToken: TOKEN })).status, 404);
  });
  assert.equal(m.calls.length, 0, 'Meta is never contacted for a customer workspace');
});

test('the test number is checked with Meta, receives messages, gets the standard templates, and the token is stored encrypted', async () => {
  const db = { integration_connections: [{ id: 'pending', organization_id: INTERNAL, provider_key: 'WHATSAPP_BUSINESS', status: 'ACTIVE', configuration: {} }] }, m = meta();
  await serve(INTERNAL, db, m.fetcher, async (call) => {
    assert.deepEqual((await call('GET')).body, { available: true });
    const wrong = await call('POST', { phoneNumberId: '9999999999', wabaId: '2222222222', accessToken: TOKEN });
    assert.equal(wrong.body.code, 'WHATSAPP_DEVELOPER_NOT_CONFIRMED');
    const ok = await call('POST', { phoneNumberId: '1111111111', wabaId: '2222222222', accessToken: TOKEN });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.number, '+1 555-190-7089');
    assert.ok(!JSON.stringify(ok.body).includes(TOKEN));
  });
  const row = db.integration_connections[0];
  assert.equal(row.id, 'pending', 'The unfinished connection is reused, not duplicated');
  assert.equal(db.integration_connections.length, 1);
  assert.equal(row.configuration.phone_number_id, '1111111111');
  assert.equal(row.configuration.waba_id, '2222222222');
  assert.equal(row.access_scopes.read, true, 'Incoming messages are accepted');
  assert.deepEqual(row.configuration.granted_provider_scopes, ['whatsapp_business_management', 'whatsapp_business_messaging']);
  assert.ok(!row.credential_ciphertext.includes(TOKEN));
  assert.equal(decryptConnectorCredentials(row.credential_ciphertext).access_token, TOKEN);
  assert.ok(m.calls.some(c => c.url.endsWith('/2222222222/subscribed_apps') && c.method === 'POST'), 'Subscribed to the account’s messages');
  assert.equal(Object.keys(row.configuration.message_templates).length, 4, 'The four standard templates are mapped');
});
