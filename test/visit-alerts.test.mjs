import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import express from 'express';
import test from 'node:test';
import { createEllieNotificationsRouter, canReadVisitAlerts, NOTIFICATION_PREFERENCE_TYPES } from '../server/src/routes/ellieNotifications.ts';
import { phoneAlertsAfterSaving, pushEndpoint, sendPhoneAlerts } from '../server/src/services/visitAlerts.ts';

// Made-up people and visits. No alert leaves this test.
const id = n => 'bbbbbbbb-0000-4000-8000-' + String(n).padStart(12, '0');
const [ORG, OTHER, TECH, MATE, VISIT, MINE, THEIRS, FOREIGN, GONE] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const DEVICE = 'https://fcm.googleapis.com/fcm/send/device-one';
class Q {
  constructor(rows, broken) { this.rows = rows; this.f = []; this.broken = broken; }
  select() { return this; } order() { return this; } limit() { return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } neq(c, v) { this.f.push(r => r[c] !== v); return this; } in(c, v) { this.f.push(r => v.includes(r[c])); return this; }
  is(c, v) { this.f.push(r => (r[c] ?? null) === v); return this; } gte(c, v) { this.f.push(r => Date.parse(r[c]) >= Date.parse(v)); return this; }
  update(v) { this.v = v; return this; } delete() { this.gone = true; return this; }
  upsert(v) { const row = [v].flat()[0], same = this.rows.find(r => r.endpoint === row.endpoint); same ? Object.assign(same, row) : this.rows.push({ id: id(90 + this.rows.length), ...row }); return this; }
  run() {
    if (this.broken) return { data: null, error: this.broken };
    const hits = this.rows.filter(r => this.f.every(f => f(r)));
    if (this.v) hits.forEach(r => Object.assign(r, this.v));
    if (this.gone) hits.forEach(r => this.rows.splice(this.rows.indexOf(r), 1));
    return { data: hits.map(r => ({ ...r })), error: null };
  }
  maybeSingle() { const all = this.run(); return Promise.resolve({ ...all, data: all.data?.[0] ?? null }); } single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
const alert = (aid, extra = {}) => ({ id: aid, organization_id: ORG, visit_id: VISIT, recipient_actor_id: TECH, notification_type: 'VISIT_ASSIGNED', change: 'ASSIGNED', visit_title: 'Check inverter',
  scheduled_start: '2027-01-12T08:00:00+00:00', created_at: new Date().toISOString(), read_at: null, phone_alerted_at: null, ...extra });
function database(permissions, broken) {
  const rows = {
    actors: [{ id: TECH, auth_user_id: 'user-1', status: 'ACTIVE' }], memberships: [{ id: 'm1', organization_id: ORG, status: 'ACTIVE', actor_id: TECH }], organizations: [{ id: ORG, status: 'ACTIVE' }],
    membership_roles: [{ membership_id: 'm1', role_id: 'r1', roles: { key: 'TECHNICIAN' } }], role_permissions: permissions.map(key => ({ role_id: 'r1', permissions: { key } })),
    organization_capabilities: [{ organization_id: ORG, capability_key: 'FIELD_SERVICE', status: 'ENABLED', configuration: {} }],
    visit_notifications: [alert(MINE), alert(THEIRS, { recipient_actor_id: MATE }), alert(FOREIGN, { organization_id: OTHER }), alert(GONE, { change: 'CANCELLED', visit_title: 'Old job', read_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' })],
    actor_push_devices: [], actor_notification_preferences: [],
  };
  return { rows, auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, rpc: async () => ({ data: [], error: null }), from: table => new Q(rows[table] ??= [], table === 'visit_notifications' ? broken : null) };
}
const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' }), jwk = pair.privateKey.export({ format: 'jwk' });
const PUBLIC = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
function flags(t, on = true) {
  const set = { ELLIE_NOTIFICATIONS_ENABLED: 'true', PHONE_ALERT_PUBLIC_KEY: on ? PUBLIC : '', PHONE_ALERT_PRIVATE_KEY: on ? jwk.d : '' };
  const prior = Object.fromEntries(Object.keys(set).map(key => [key, process.env[key]])); Object.assign(process.env, set);
  t.after(() => { for (const key in prior) prior[key] === undefined ? delete process.env[key] : process.env[key] = prior[key]; });
}
async function serve(db, run) {
  const app = express(); app.use(express.json()); app.use('/api', phoneAlertsAfterSaving(db));
  app.use('/api/intelligence/ellie/notifications', createEllieNotificationsRouter(db, db));
  app.patch('/api/capability-operations/x', (_req, res) => res.json({})); app.patch('/api/operations/x', (_req, res) => res.status(409).json({}));
  const server = app.listen(0); await once(server, 'listening');
  const call = (method, path, body) => fetch('http://127.0.0.1:' + server.address().port + '/api' + path, { method, headers: { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
  try { await run(call); } finally { server.close(); }
}
const TECHNICIAN = ['site.read', 'work.read', 'work.execute'], FEED = '/intelligence/ellie/notifications';

test('a technician is told about their own visits only, in plain words, with a way to open them', async t => {
  flags(t); const db = database(TECHNICIAN);
  await serve(db, async call => {
    const { status, body } = await call('GET', FEED);
    assert.equal(status, 200, JSON.stringify(body));
    assert.deepEqual(body.notifications.map(n => [n.id, n.title, n.href ?? null, n.readAt]), [
      [MINE, 'New visit for you: Check inverter', '/workspace/capabilities/FIELD_SERVICE?recordId=' + VISIT, null],
      [GONE, 'Visit cancelled: Old job', null, '2026-01-01T00:00:00Z']]);
    assert.match(body.notifications[0].body, /Tuesday.*12 January.*10:00/, 'Local time');
    assert.equal((await call('POST', FEED + '/' + MINE + '/read', {})).status, 200);
    assert.ok(db.rows.visit_notifications[0].read_at);
    for (const other of [THEIRS, FOREIGN]) assert.equal((await call('POST', FEED + '/' + other + '/read', {})).status, 404);
    db.rows.actor_notification_preferences.push({ organization_id: ORG, actor_id: TECH, notification_type: 'VISIT_ASSIGNED', enabled: false });
    assert.deepEqual((await call('GET', FEED)).body.notifications, [], 'Turned off means off');
  });
  assert.equal(canReadVisitAlerts({ permissions: ['site.read', 'work.read'], operatingContext: { capabilities: ['FIELD_SERVICE'] } }), false);
  assert.equal(canReadVisitAlerts({ permissions: TECHNICIAN, operatingContext: { capabilities: [] } }), false);
});

test('before the database update the other notifications still load', async t => {
  flags(t);
  await serve(database(TECHNICIAN, { code: 'PGRST205', message: 'missing' }), async call => assert.deepEqual((await call('GET', FEED)).body.notifications, []));
});

test('phones ring once per alert, carry nothing about the visit, and a removed phone is forgotten', async t => {
  flags(t); const db = database(TECHNICIAN), calls = [];
  db.rows.actor_push_devices.push({ id: id(20), actor_id: TECH, endpoint: DEVICE }, { id: id(21), actor_id: TECH, endpoint: DEVICE + '-old' }, { id: id(22), actor_id: MATE, endpoint: DEVICE + '-mate' });
  db.rows.actor_notification_preferences.push({ organization_id: ORG, actor_id: MATE, notification_type: 'VISIT_ASSIGNED', enabled: false });
  const push = async (url, options) => { calls.push({ url, options }); return new Response(null, { status: url.endsWith('old') ? 410 : 201 }); };
  assert.equal(await sendPhoneAlerts(db, ORG, push), 1);
  assert.deepEqual(calls.map(c => c.url), [DEVICE, DEVICE + '-old']);
  assert.equal(calls[0].options.body, undefined);
  const [, token, key] = calls[0].options.headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/), [head, claims, signature] = token.split('.');
  assert.equal(key, PUBLIC);
  assert.ok(verify('sha256', Buffer.from(head + '.' + claims), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')), 'Google accepts only a valid signature');
  const claim = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(claim.aud, 'https://fcm.googleapis.com'); assert.doesNotMatch(JSON.stringify(claim), /@/, 'No email address is given out');
  assert.deepEqual(db.rows.actor_push_devices.map(d => d.id), [id(20), id(22)]);
  assert.equal(await sendPhoneAlerts(db, ORG, push), 0, 'Never rings twice');
  assert.equal(db.rows.visit_notifications.find(n => n.id === FOREIGN).phone_alerted_at, null, 'Another company is untouched');
});

test('a phone is turned on for the signed-in person, only at a real delivery service, and off again', async t => {
  flags(t); const db = database(TECHNICIAN);
  db.rows.actor_push_devices.push({ id: id(30), actor_id: MATE, endpoint: DEVICE });
  await serve(db, async call => {
    assert.equal((await call('GET', FEED + '/phone')).body.publicKey, PUBLIC);
    assert.equal((await call('PUT', FEED + '/phone', { endpoint: DEVICE })).status, 200);
    assert.deepEqual(db.rows.actor_push_devices.map(d => d.actor_id), [TECH], 'A shared phone follows whoever is signed in');
    for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.example.test/x', 'https://fcm.googleapis.com:8443/x', '', null]) { assert.equal(pushEndpoint(bad), null); assert.equal((await call('PUT', FEED + '/phone', { endpoint: bad })).status, 400); }
    assert.equal((await call('POST', FEED + '/phone/off', { endpoint: DEVICE })).status, 200);
    assert.equal(db.rows.actor_push_devices.length, 0);
  });
  await serve(database(['site.read']), async call => { assert.equal((await call('GET', FEED + '/phone')).body.publicKey, null); assert.equal((await call('PUT', FEED + '/phone', { endpoint: DEVICE })).status, 403); });
});

test('saving a visit is what rings; a refused save does not; without keys nothing is claimed', async t => {
  flags(t); const db = database(TECHNICIAN);
  await serve(db, async call => {
    await call('PATCH', '/operations/x', {}); await new Promise(done => setTimeout(done, 30));
    assert.equal(db.rows.visit_notifications[0].phone_alerted_at, null);
    await call('PATCH', '/capability-operations/x', {});
    for (let i = 0; i < 50 && !db.rows.visit_notifications[0].phone_alerted_at; i += 1) await new Promise(done => setTimeout(done, 10));
    assert.ok(db.rows.visit_notifications[0].phone_alerted_at);
  });
  process.env.PHONE_ALERT_PRIVATE_KEY = ''; const quiet = database(TECHNICIAN);
  assert.equal(await sendPhoneAlerts(quiet, ORG, () => assert.fail('No keys, no sending')), 0);
  assert.equal(quiet.rows.visit_notifications[0].phone_alerted_at, null);
});

test('the database knows every notification choice the app offers', async () => {
  const sql = await readFile(new URL('../supabase/v2/migrations/288_visit_assignment_alerts.sql', import.meta.url), 'utf8');
  for (const type of NOTIFICATION_PREFERENCE_TYPES) assert.ok(sql.includes("'" + type + "'"), type);
});
