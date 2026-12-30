import { endAfterMove } from '../client/src/lib/calendar-days.ts';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import test from 'node:test';
import { encryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';
import { calendarEventId, GOOGLE_CALENDAR_SCOPE, googleCalendarEnabled, parseEventInput } from '../server/src/services/googleCalendar.ts';
import { followJobOnCalendar } from '../server/src/services/calendarJobs.ts';
import { createGoogleCalendarRouter } from '../server/src/routes/googleCalendar.ts';
import { createCapabilityOperationsRouter } from '../server/src/routes/capabilityOperations.ts';

// Made-up business, sites and events only. Google is a stand-in; nothing leaves this test.
const id = n => 'aaaaaaaa-0000-4000-8000-' + String(n).padStart(12, '0');
const [ORG, OTHER, CONNECTION, VISIT, INSTALL, SITE, CANCELLED, FOREIGN, ATTEMPT] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const KEYS = ['FIELD_SERVICE', 'INSTALLATION'];
class Q {
  constructor(rows,table) { this.rows = rows; this.table=table; this.f = []; }
  select() { return this; } order() { return this; } limit() { return this; } range() { return this; } is() { return this; }
  update(v) { this.v = v; return this; } insert(v) { if(this.table==='audit_records')this.rows.push({...v,occurred_at:new Date().toISOString()}); return this; }
  eq(c, v) { this.f.push(r => r[c] === v); return this; } in(c, v) { this.f.push(r => v.includes(r[c])); return this; }
  gte(c, v) { this.f.push(r => r[c] >= v); return this; } lt(c, v) { this.f.push(r => r[c] < v); return this; }
  not(c, _op, v) { this.f.push(r => !v.slice(1, -1).split(',').includes(r[c])); return this; }
  run() { const hits = this.rows.filter(r => this.f.every(f => f(r))); if (this.v) hits.forEach(r => Object.assign(r, this.v)); return { data: hits.map(r => ({ ...r })), error: null, count: hits.length }; }
  maybeSingle() { const all = this.run(); return Promise.resolve({ ...all, data: all.data[0] ?? null }); } single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
const visit = (vid, extra = {}) => ({ id: vid, organization_id: ORG, title: 'Check inverter', status: 'OPEN', site_id: SITE, assigned_to: null, owner_id: null, customer_id: null,
  scheduled_start: '2027-01-12T08:00:00+00:00', scheduled_end: '2027-01-12T10:00:00+00:00', updated_at: 'v1', ...extra });
function database(permissions, { scopes = [GOOGLE_CALENDAR_SCOPE] } = {}) {
  const connection = (cid, org) => ({ id: cid, organization_id: org, provider_key: 'GOOGLE_WORKSPACE', status: 'ACTIVE', access_scopes: { read: true },
    configuration: { provider_identity: { subject: 's' }, granted_provider_scopes: scopes }, credential_ciphertext: encryptConnectorCredentials({ access_token: 'token-' + org, expires_at: Date.now() + 3600000 }) });
  const rows = {
    actors: [{ id: 'actor-1', auth_user_id: 'user-1', status: 'ACTIVE' }], memberships: [{ id: 'm1', organization_id: ORG, status: 'ACTIVE', actor_id: 'actor-1' }],
    organizations: [{ id: ORG, status: 'ACTIVE' }], membership_roles: [{ membership_id: 'm1', role_id: 'r1', roles: { key: 'OWNER' } }],
    role_permissions: permissions.map(key => ({ role_id: 'r1', permissions: { key } })),
    operating_model_profiles: [], organization_policies: [], organization_capabilities: KEYS.map(key => ({ organization_id: ORG, capability_key: key, status: 'ENABLED', configuration: {} })),
    integration_connections: [connection(CONNECTION, ORG), connection(id(20), OTHER)],
    field_service_orders: [visit(VISIT), visit(CANCELLED, { status: 'CANCELLED' }), visit(FOREIGN, { organization_id: OTHER, title: 'Another company' })],
    installation_orders: [{ id: INSTALL, organization_id: ORG, title: 'Install 5 kVA', status: 'OPEN', site_id: SITE, due_at: '2027-01-13T22:30:00+00:00' }],
    maintenance_plans: [], sites: [{ id: SITE, organization_id: ORG, name: 'Kabwe shop', address: 'Plot 4, Kabwe' }],
  };
  return { rows, auth: { getUser: async () => ({ data: { user: { id: 'user-1' } }, error: null }) }, from: table => new Q(rows[table] ??= [],table), rpc: async () => ({ data: null, error: null }) };
}
const reply = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });
function google(events = {}) {
  const calls = [];
  const fetcher = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === '127.0.0.1') return real(input, options);
    assert.equal(url.origin + url.pathname.split('/events')[0], 'https://www.googleapis.com/calendar/v3/calendars/primary', 'Only this account’s own calendar');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer token-' + ORG);
    const method = options.method, eventId = decodeURIComponent(url.pathname.split('/events/')[1] ?? ''), body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, eventId, body, query: Object.fromEntries(url.searchParams), etag: new Headers(options.headers).get('if-match') });
    if (method !== 'GET') { assert.equal(url.searchParams.get('sendUpdates'), 'none', 'Nobody is emailed'); assert.equal(body?.attendees, undefined); }
    if (method === 'GET' && !eventId) return reply(200, { items: Object.values(events) });
    if (method === 'POST') { if (events[body.id]) return reply(409, {}); events[body.id] = { status: 'confirmed', etag: 'e1', ...body }; return reply(200, events[body.id]); }
    if (!events[eventId]) return reply(404, {});
    if (method === 'PATCH') { Object.assign(events[eventId], body); return reply(200, events[eventId]); }
    if (method === 'DELETE') { events[eventId].status = 'cancelled'; return reply(204); }
    return reply(200, events[eventId]);
  };
  return { events, calls, fetcher };
}
const real = globalThis.fetch;
const OWNER = ['work.assign', 'work.execute', 'work.read', 'site.read'];
async function serve(t, permissions, events, run, options) {
  const prior = { flag: process.env.PLATFORM_GOOGLE_CALENDAR_ENABLED, key: process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY };
  process.env.PLATFORM_GOOGLE_CALENDAR_ENABLED = 'true'; process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString('base64');
  const db = database(permissions, options), outside = google(events);
  t.mock.method(globalThis, 'fetch', outside.fetcher);
  const app = express(); app.use(express.json());
  app.use('/api/calendar', createGoogleCalendarRouter(db)); app.use('/api/capability-operations', createCapabilityOperationsRouter(db, db));
  const server = app.listen(0); await once(server, 'listening');
  const call = (method, path, body) => real('http://127.0.0.1:' + server.address().port + '/api' + path, { method, headers: { authorization: 'Bearer t', 'x-organization-id': ORG, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  try { await run({ call, db, ...outside }); }
  finally { server.close(); for (const [name, value] of [['PLATFORM_GOOGLE_CALENDAR_ENABLED', prior.flag], ['BYOC_CREDENTIAL_ENCRYPTION_KEY', prior.key]]) value === undefined ? delete process.env[name] : process.env[name] = value; }
}
const range = '/calendar?from=2027-01-01T00:00:00Z&to=2027-02-01T00:00:00Z&timeZone=Africa/Lusaka';
const timed = (eventId, extra = {}) => ({ id: eventId, status: 'confirmed', etag: 'e1', summary: 'Supplier call', start: { dateTime: '2027-01-12T12:00:00Z' }, end: { dateTime: '2027-01-12T13:00:00Z' }, ...extra });

test('one calendar: Google events beside this company’s planned jobs, and a visit already added shows once', async t => {
  const jobId = calendarEventId('job', VISIT);
  await serve(t, OWNER, { call1: timed('call1'), private1: timed('private1', { summary: 'Doctor', location: 'Clinic', visibility: 'private' }),
    [jobId]: timed(jobId, { summary: 'Site visit: Check inverter', start: { dateTime: '2027-01-12T10:00:00+02:00' }, end: { dateTime: '2027-01-12T12:00:00+02:00' } }),
    guests1: timed('guests1', { attendees: [{ email: 'someone@example.test' }] }), day1: timed('day1', { start: { date: '2027-01-20' }, end: { date: '2027-01-21' } }) }, async ({ call, db }) => {
    const { status, body } = await call('GET', range);
    assert.equal(status, 200);
    assert.deepEqual(body.jobs.map(job => [job.capability, job.title, job.start, job.google]), [
      ['FIELD_SERVICE', 'Check inverter', '2027-01-12T08:00:00.000Z', 'ADDED'], ['INSTALLATION', 'Install 5 kVA', '2027-01-14', 'NOT_ADDED']], 'Own jobs only, on the local day, no cancelled visit');
    assert.deepEqual(body.events.map(event => event.id), ['call1', 'private1', 'guests1', 'day1'], 'The visit isn’t listed a second time');
    const hidden = body.events.find(event => event.id === 'private1');
    assert.deepEqual([hidden.title, hidden.location, hidden.canEdit], ['Busy', '', false]);
    assert.equal(body.events.find(event => event.id === 'guests1').canEdit, false);
    assert.deepEqual([body.events[3].start, body.events[3].end], ['2027-01-20', '2027-01-20'], 'A one-day event is one day');
    db.rows.field_service_orders[0].scheduled_start = '2027-01-12T09:00:00+00:00';
    assert.equal((await call('GET', range)).body.jobs[0].google, 'DIFFERENT_TIME');
    assert.equal((await call('GET', '/calendar?from=2027-01-01T00:00:00Z&to=2028-01-01T00:00:00Z')).status, 400);
  });
});

test('adding, changing and deleting an event; pressing Save twice adds one; locked events stay as they are', async t => {
  await serve(t, OWNER, { guests1: timed('guests1', { attendees: [{}] }), foreign1: timed('foreign1', { organizer: { self: false } }) }, async ({ call, events, calls }) => {
    const draft = { title: 'Team meeting', allDay: false, start: '2027-01-15T07:00:00Z', end: '2027-01-15T08:00:00Z', location: 'Office', notes: '' };
    for (let i = 0; i < 2; i += 1) assert.equal((await call('POST', '/calendar/events', { ...draft, attemptId: ATTEMPT })).status, 201);
    const made = calendarEventId('new', ATTEMPT);
    assert.deepEqual(Object.keys(events), ['guests1', 'foreign1', made]);
    assert.match(made, /^[a-v0-9]{5,1024}$/, 'Google accepts this id');
    assert.equal((await call('PATCH', '/calendar/events/' + made, { ...draft, allDay: true, start: '2027-01-15', end: '2027-01-16' })).status, 200);
    assert.deepEqual([events[made].start.date, events[made].start.dateTime, events[made].end.date], ['2027-01-15', null, '2027-01-17']);
    assert.equal(calls.at(-1).etag, 'e1', 'Never writes over a change made in Google meanwhile');
    for (const locked of ['guests1', 'foreign1']) {
      assert.equal((await call('PATCH', '/calendar/events/' + locked, draft)).body.code, 'CALENDAR_EVENT_LOCKED');
      assert.equal((await call('POST', '/calendar/events/' + locked + '/delete', {})).body.code, 'CALENDAR_EVENT_LOCKED');
    }
    assert.equal((await call('POST', '/calendar/events', { ...draft, end: draft.start, attemptId: ATTEMPT })).status, 400);
    assert.equal((await call('POST', '/calendar/events/' + made + '/delete', {})).status, 200);
    assert.equal(events[made].status, 'cancelled');
  });
});

test('Calendar working evidence records only successful authorized mutations without event content', async t => {
  const { googleSubjectEvidence } = await import('../server/src/services/googleActionEvidence.ts');
  await serve(t, OWNER, {}, async ({ call, db }) => {
    const draft = {title:'Private fixture title',allDay:false,start:'2027-01-15T09:00:00Z',end:'2027-01-15T10:00:00Z',notes:'Private fixture notes',location:'Private fixture location'};
    const evidence=()=> (db.rows.audit_records??[]).filter(row=>row.action==='GOOGLE_CALENDAR_ACTION_COMPLETED');
    assert.equal((await call('GET',range)).status,200);assert.equal(evidence().length,0);
    assert.equal((await call('POST','/calendar/events',{...draft,attemptId:ATTEMPT,connection:id(20)})).status,404);
    assert.equal((await call('POST','/calendar/events',{...draft,attemptId:ATTEMPT,end:draft.start})).status,400);
    assert.equal(evidence().length,0);
    const created=await call('POST','/calendar/events',{...draft,attemptId:ATTEMPT,connection:CONNECTION});
    assert.equal(created.status,201);
    const eventId=created.body.event.id;
    assert.equal((await call('PATCH','/calendar/events/'+eventId,{...draft,connection:CONNECTION,title:'Edited fixture'})).status,200);
    assert.equal((await call('POST','/calendar/events/'+eventId+'/delete',{connection:CONNECTION})).status,200);
    assert.equal((await call('PATCH','/calendar/events/'+eventId,{...draft,connection:CONNECTION})).status,404,'a provider-refused mutation must not record success');
    assert.equal((await call('POST','/calendar/jobs/FIELD_SERVICE/'+VISIT,{connection:CONNECTION})).status,200);
    assert.deepEqual(evidence().map(row=>row.metadata.operation),['CREATE','UPDATE','DELETE','ADD_JOB']);
    const hash=googleSubjectEvidence(db.rows.integration_connections[0].configuration);
    for(const row of evidence()){
      assert.equal(row.organization_id,ORG);assert.equal(row.resource_id,CONNECTION);assert.equal(row.actor_id,'actor-1');
      assert.equal(row.resource_type,'INTEGRATION_CONNECTION');assert.equal(row.outcome,'SUCCESS');
      assert.deepEqual(row.metadata,{google_subject_hash:hash,operation:row.metadata.operation});
      assert.doesNotMatch(JSON.stringify(row),/Private fixture|Edited fixture|token-/);
    }
  });
});

test('a visit goes on the calendar once and then follows the visit: moved, renamed, cancelled', async t => {
  await serve(t, OWNER, {}, async ({ call, db, events, calls }) => {
    const eventId = calendarEventId('job', VISIT);
    await followJobOnCalendar(db, ORG, 'FIELD_SERVICE', VISIT);
    assert.deepEqual(events, {}, 'A visit nobody added stays off Google');
    for (let i = 0; i < 2; i += 1) assert.equal((await call('POST', '/calendar/jobs/FIELD_SERVICE/' + VISIT, {})).status, 200);
    assert.deepEqual(Object.keys(events), [eventId]);
    assert.deepEqual([events[eventId].summary, events[eventId].location], ['Site visit: Check inverter', 'Plot 4, Kabwe']);
    assert.equal((await call('GET', '/calendar/status?job=' + VISIT)).body.added, true, 'Opened again, the visit still says it is on the calendar');
    assert.equal((await call('GET', '/calendar/status?job=' + id(99))).body.added, false);
    for (const wrong of [FOREIGN, id(99)]) assert.equal((await call('POST', '/calendar/jobs/FIELD_SERVICE/' + wrong, {})).status, 404);
    assert.equal((await call('POST', '/calendar/jobs/MAINTENANCE/' + VISIT, {})).status, 404, 'Work areas that are off stay off');
    // Saving the visit itself is what moves the event.
    const before = calls.length;
    const saved = await call('PATCH', '/capability-operations/FIELD_SERVICE/records/' + VISIT, { title: 'Replace inverter', scheduledStart: '2027-01-14T06:00:00Z', scheduledEnd: '2027-01-14T07:00:00Z' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    for (let i = 0; i < 100 && events[eventId].summary !== 'Site visit: Replace inverter'; i += 1) await new Promise(done => setTimeout(done, 10));
    assert.deepEqual([events[eventId].summary, events[eventId].start.dateTime], ['Site visit: Replace inverter', '2027-01-14T06:00:00.000Z']);
    assert.ok(calls.length > before);
    db.rows.field_service_orders[0].status = 'CANCELLED';
    await followJobOnCalendar(db, ORG, 'FIELD_SERVICE', VISIT);
    assert.equal(events[eventId].status, 'cancelled');
  });
});

test('only people who plan work see the business calendar, only after it is allowed, and expired access says so', async t => {
  await serve(t, ['work.read', 'work.execute', 'site.read'], {}, async ({ call, calls }) => {
    for (const path of ['/calendar/status', range]) assert.equal((await call('GET', path)).status, 403);
    assert.equal(calls.length, 0);
  });
  t.mock.restoreAll();
  await serve(t, OWNER, {}, async ({ call }) => {
    assert.equal((await call('GET', '/calendar/status')).body.connected, false);
    assert.equal((await call('GET', range)).body.code, 'CALENDAR_NOT_CONNECTED');
  }, { scopes: ['https://www.googleapis.com/auth/gmail.readonly'] });
  t.mock.restoreAll();
  await serve(t, OWNER, {}, async ({ call }) => {
    t.mock.restoreAll();
    t.mock.method(globalThis, 'fetch', async () => reply(403, { error: { errors: [{ reason: 'accessNotConfigured' }] } }));
    assert.equal((await call('GET', range)).body.code, 'CALENDAR_NOT_SWITCHED_ON');
    t.mock.restoreAll();
    t.mock.method(globalThis, 'fetch', async () => reply(401, {}));
    const again = await call('GET', range);
    assert.equal(again.body.code, 'CALENDAR_SIGN_IN_AGAIN');
    assert.doesNotMatch(JSON.stringify(again.body), /token/);
  });
});

test('the calendar is off unless switched on, for everyone or for one trial company', () => {
  const names = ['PLATFORM_GOOGLE_CALENDAR_ENABLED', 'PLATFORM_GOOGLE_CALENDAR_PREVIEW_ORGANIZATION_ID'], prior = names.map(name => process.env[name]);
  names.forEach(name => delete process.env[name]);
  assert.equal(googleCalendarEnabled(ORG), false);
  process.env[names[1]] = ORG;
  assert.deepEqual([googleCalendarEnabled(ORG), googleCalendarEnabled(OTHER)], [true, false]);
  names.forEach((name, i) => prior[i] === undefined ? delete process.env[name] : process.env[name] = prior[i]);
  assert.equal(parseEventInput({ title: 'x', allDay: true, start: '2027-02-30', end: '2027-03-01' }), null, 'No such day');
});

test('moving the start of a visit keeps its length', () => {
  assert.equal(endAfterMove('2026-12-31T10:00', '2026-12-31T14:00', '2026-12-31T11:30'), '2026-12-31T15:30');
  assert.equal(endAfterMove('2026-12-31T10:00', '2027-01-02T09:00', '2026-12-31T11:00'), '2027-01-02T10:00');
  assert.equal(endAfterMove('', '2026-12-31T14:00', ''), '');
  assert.equal(endAfterMove('2026-12-31T10:00', '', '2026-12-31T11:00'), '2026-12-31T11:00');
});
