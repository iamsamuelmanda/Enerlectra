import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { ORGANIZATION_CAPABILITY_KEYS } from '../server/src/services/organizationCapabilityRegistry.ts';
import { createEquipmentConnectionsRouter } from '../server/src/routes/equipmentConnections.ts';
import { checkConnection, checkDueConnections } from '../server/src/services/equipment/checker.ts';
import { victronAdapter } from '../server/src/services/equipment/victron.ts';
import { deyeAdapter } from '../server/src/services/equipment/deye.ts';
import { solarmanAdapter } from '../server/src/services/equipment/solarman.ts';
import { equipmentReader } from '../server/src/services/equipment/http.ts';
import { canRunProtectedPaymentCandidate } from './helpers/protected-payment-ci.mjs';
import { assertTestDatabase } from './support/test-database.mjs';

const protectedCandidate = canRunProtectedPaymentCandidate(process.env);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const sec = ms => Math.floor(ms / 1000);

// The makers' own published answer formats, from a made-up system. No maker is contacted.
function victron(state) {
  return async (url, init) => {
    const path = new URL(url).pathname; state.requests += 1;
    if (state.refuse) return json({}, state.refuse);
    if (state.ended || init.headers['x-authorization'] !== 'Token ' + state.secret) return json({ success: false, error_code: 'invalid_token' }, 401);
    if (path.endsWith('/users/me')) return json({ success: true, user: { id: state.account, name: 'CI installer' } });
    if (path.endsWith('/installations')) return json({ success: true, records: state.empty ? [] : [{ idSite: 101, name: 'Synthetic shop' }] });
    if (path.endsWith('/system-overview')) return json({ success: true, records: { devices: [{ name: 'Gateway', productName: 'Cerbo GX', lastConnection: sec(Date.now()) },
      { name: 'VE.Bus System', productName: 'MultiPlus-II', instance: 276, lastConnection: sec(Date.now()) }] } });
    return state.faults.length ? json({ success: true, records: state.faults.map(f => ({ idAlarm: f.id, idSite: 101, instance: 276, device: 'VE.Bus System', description: 'Overload', nameEnum: 'Alarm', idDataAttribute: 42, started: sec(f.start), cleared: f.end ? sec(f.end) : null, isActive: f.end ? 0 : 1 })) })
      : json({ success: false, error_code: 'no_results_found' });
  };
}
function deye(state) {
  return async (url, init) => {
    const path = new URL(url).pathname; state.requests += 1;
    if (state.refuse) return json({}, state.refuse);
    const ok = extra => json({ code: '1000000', success: true, ...extra });
    if (path.endsWith('/account/token')) return ok({ accessToken: 'Bearer ' + state.secret, expiresIn: '5183999', uid: state.account });
    if (state.ended || init.headers.authorization !== 'Bearer ' + state.secret) return json({ code: '2101019', success: false });
    if (path.endsWith('/account/info')) return ok({ orgInfoList: [] });
    if (path.endsWith('/listWithDevice')) return state.empty ? ok({ stationTotal: 0, stationList: [] }) : ok({ stationTotal: 1, stationList: [{ id: 101, name: 'Synthetic shop', deviceListItems: [
      { deviceSn: state.serial, deviceType: 'INVERTER', connectStatus: 1, collectionTime: sec(Date.now()) }, { deviceSn: 'LOG-' + state.serial, deviceType: 'COLLECTOR', connectStatus: 1 }] }] });
    return ok({ total: state.faults.length, stationAlertItems: state.faults.map(f => ({ alertId: String(f.id), deviceSn: state.serial, alertName: 'Overload', alertCode: '18', level: 2, impact: 1, status: f.end ? 0 : 1, alertStartTime: sec(f.start), alertEndTime: f.end ? sec(f.end) : null })) });
  };
}

function solarman(state) {
  return async (url, init) => {
    const path = new URL(url).pathname, body = JSON.parse(init.body); state.requests += 1;
    if (state.refuse) return json({}, state.refuse);
    const ok = extra => json({ code: null, success: true, ...extra });
    if (path.endsWith('/token')) return ok({ access_token: state.secret, expires_in: '5183999', uid: state.account });
    if (state.ended || init.headers.authorization !== 'Bearer ' + state.secret) return json({ code: '2101019', success: false });
    if (path.endsWith('/info')) return ok({ orgInfoList: [] });
    if (path.endsWith('/station/v1.0/list')) return state.empty ? ok({ total: 0, stationList: [] }) : ok({ total: 1, stationList: [{ id: 101, name: 'Synthetic shop' }] });
    if (path.endsWith('/station/v1.0/device')) return ok({ total: 2, deviceListItems: [{ deviceSn: state.serial, deviceType: 'INVERTER', collectionTime: sec(Date.now()) }, { deviceSn: 'LOG-' + state.serial, deviceType: 'COLLECTOR' }] });
    if (path.endsWith('/currentData')) return ok({ deviceState: state.faults.some(f => !f.end) ? 2 : 1 });
    const mine = body.deviceSn === state.serial ? state.faults : [];
    return ok({ total: mine.length, alertList: mine.map(f => ({ alertId: 2, alertName: 'Overload', addr: 'ERR1', code: '18', level: 2, influence: 1, alertTime: sec(f.start) })) });
  };
}

test('signed-in Peekaboo: three makers’ systems feed one equipment record from sign-in to a checked repair', { skip: !protectedCandidate, timeout: 900_000 }, async () => {
  const local = process.env.ONBOARDING_TEST_API_URL, url = process.env.SUPABASE_TEST_URL;
  assertTestDatabase(url); assert.equal(local, 'http://127.0.0.1:4173');
  const plain = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, plain), session = createClient(url, process.env.SUPABASE_TEST_ANON_KEY, plain);
  const ok = async q => { const r = await q; assert.ifError(r.error); return r.data; };
  const run = randomUUID(), short = run.slice(0, 8), users = [], orgs = [];
  const saved = { key: process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY, on: process.env.EQUIPMENT_CONNECTIONS_ENABLED };
  process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString('base64'); process.env.EQUIPMENT_CONNECTIONS_ENABLED = 'true';
  // Test-only provider keys, so a running server never picks these accounts up and contacts a maker.
  const systems = {
    victron: { state: { requests: 0, ended: false, faults: [], account: 7, secret: 'ci-victron-' + run, serial: 'HQ-' + short }, make: victron, maker: 'Victron Energy', entered: s => ({ token: s.secret }),
      adapter: { ...victronAdapter, providerKey: 'CI_VICTRON_' + short, minRequestGapMs: 0 } },
    deye: { state: { requests: 0, ended: false, faults: [], account: 8, secret: 'ci-deye-' + run, serial: 'DY-' + short }, make: deye, maker: 'Deye', entered: () => ({ region: 'eu1', appId: '201911067156002', appSecret: 'ci-app-secret', account: 'ci@example.invalid', password: 'ci-password' }),
      adapter: { ...deyeAdapter, providerKey: 'CI_DEYE_' + short, minRequestGapMs: 0 } },
    solarman: { state: { requests: 0, ended: false, faults: [], account: 9, secret: 'ci-solarman-' + run, serial: 'SM-' + short }, make: solarman, maker: 'SOLARMAN', entered: () => ({ appId: '201911067156002', appSecret: 'ci-app-secret', account: 'ci@example.invalid', password: 'ci-password' }),
      adapter: { ...solarmanAdapter, providerKey: 'CI_SOLARMAN_' + short, minRequestGapMs: 0 } },
  };
  const readers = new Map(Object.values(systems).map(s => [s.adapter.providerKey, equipmentReader(s.adapter, { fetcher: s.make(s.state) })]));
  const adapters = Object.fromEntries(Object.values(systems).map(s => [s.adapter.providerKey, s.adapter]));
  const app = express(); app.use(express.json());
  app.use('/api/integrations/equipment', createEquipmentConnectionsRouter(createClient(url, process.env.SUPABASE_TEST_SERVICE_ROLE_KEY, plain), admin, { adapters, reader: a => readers.get(a.providerKey) }));
  const listening = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const mine = 'http://127.0.0.1:' + listening.address().port;
  async function req(base, who, org, path, method = 'GET', data, statuses = [200]) {
    const response = await fetch(base + '/api' + path, { method, headers: { Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json', ...(org ? { 'X-Organization-ID': org } : {}) }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    const body = await response.json();
    assert.ok(statuses.includes(response.status), method + ' ' + path + ': HTTP ' + response.status + ' ' + (body.code ?? ''));
    return body;
  }
  async function person(name) {
    const identity = { email: 'enerlectra-makers-ci-' + name + '-' + run + '@example.invalid', password: 'CI!SyntheticAa9-' + run };
    const { user } = await ok(admin.auth.admin.createUser({ ...identity, email_confirm: true })); users.push(user.id);
    return { ...identity, token: (await ok(session.auth.signInWithPassword(identity))).session.access_token, id: user.id };
  }
  async function business(who, name) {
    const id = (await req(local, who, null, '/onboarding/organizations', 'POST', { name, intent: 'OWNER' }, [201])).organization.id; orgs.push(id); return id;
  }
  // One account's turn, taken the way the background checker takes it but only for this test's accounts.
  const due = async connectionId => { await ok(admin.from('equipment_connection_checks').update({ next_check_at: new Date(Date.now() - 1000).toISOString() }).eq('connection_id', connectionId)); };
  async function check(system, connectionId) {
    await due(connectionId);
    const [row] = await ok(admin.rpc('claim_equipment_connections', { p_provider_keys: [system.adapter.providerKey], p_limit: 1, p_lease_seconds: 60 }));
    assert.ok(row, 'the account is due');
    return checkConnection(admin, row, system.adapter, { reader: readers.get(system.adapter.providerKey) });
  }
  try {
    const owner = await person('owner'), technician = await person('tech'), stranger = await person('other');
    const org = await business(owner, 'CI Synthetic Makers ' + run), otherOrg = await business(stranger, 'CI Synthetic Makers Other ' + run);
    const as = (path, method, data, statuses) => req(local, owner, org, path, method, data, statuses);
    const tech = (path, method, data, statuses) => req(local, technician, org, path, method, data, statuses);
    const maker = (path, method, data, statuses, who = owner, where = org) => req(mine, who, where, '/integrations/equipment' + path, method, data, statuses);
    const enabled = new Set(['CUSTOMER_MANAGEMENT', 'CUSTOMER_SUPPORT', 'SITE_MANAGEMENT', 'MONITORING', 'WARRANTY', 'FIELD_SERVICE', 'STOCK']);
    await as('/organization/context', 'PUT', { profileName: 'CI synthetic makers', profileConfiguration: {}, capabilities: ORGANIZATION_CAPABILITY_KEYS.map(key => ({ key, status: enabled.has(key) ? 'ENABLED' : 'DISABLED', configuration: {} })) });
    const invited = await as('/organization/members/invitations', 'POST', { email: technician.email, roleKey: 'TECHNICIAN' }, [201]);
    await req(local, technician, null, '/organization/members/invitations/accept', 'POST', { token: invited.invitation.token });
    const techActor = (await ok(admin.from('actors').select('id').eq('auth_user_id', technician.id).single())).id;
    const { customer } = await as('/resources/customers', 'POST', { name: 'Synthetic makers customer' }, [201]);
    const { site } = await as('/resources/sites', 'POST', { name: 'Synthetic shop', customerId: customer.id }, [201]);

    for (const [name, system] of Object.entries(systems)) {
      const { state, adapter } = system, form = '/' + adapter.providerKey;
      const unit = (await as('/resources/assets', 'POST', { assetType: 'Inverter', manufacturer: name === 'victron' ? 'Victron' : name === 'deye' ? 'Deye' : 'Sunsynk', model: 'CI-' + name, serialNumber: state.serial, customerId: customer.id, siteId: site.id, installedAt: '2026-03-01T08:00:00Z' }, [201])).asset;
      await as('/capability-operations/warranty/coverages', 'POST', { assetId: unit.id, policyReference: name + '-' + short, coverageType: 'Manufacturer', startsOn: '2026-01-01', endsOn: '2031-01-01', evidenceReference: 'CI synthetic certificate' }, [201]);
      const life = () => as('/resources/assets/' + unit.id + '/lifecycle');
      const alerts = () => ok(admin.from('monitoring_alerts').select('*').eq('organization_id', org).eq('source_connection_id', connectionId).order('created_at'));

      // Sign in: owner only, nothing secret comes back or is stored readable.
      state.faults = [{ id: 1, start: Date.now() - 3 * 3600_000 }, { id: 0, start: Date.now() - 9 * 86400_000, end: Date.now() - 9 * 86400_000 + 60_000 }];
      await maker(form + '/sign-in', 'POST', system.entered(state), [403], technician);
      assert.equal((await maker(form, 'GET')).connection, null);
      const signedIn = await maker(form + '/sign-in', 'POST', system.entered(state));
      const connectionId = signedIn.connectionId;
      const row = await ok(admin.from('integration_connections').select('*').eq('id', connectionId).single());
      for (const secret of [state.secret, 'ci-password', 'ci-app-secret']) assert.ok(!JSON.stringify([signedIn, row]).includes(secret), 'no secret is readable');
      assert.deepEqual(row.access_scopes, { read: true, proposed_write: false, execute: false });

      // First check: devices, and only what is wrong now.
      assert.deepEqual(await check(system, connectionId), { code: null, created: 1, changed: 0, closed: true });
      let view = await maker(form, 'GET');
      assert.equal(view.connection.problem, null); assert.ok(view.connection.lastCheckedAt); assert.equal(view.deviceCount, 2);
      const device = view.devices.find(d => d.kind === 'INVERTER');
      if (name !== 'victron') assert.equal(device.equipment.id, unit.id, 'the same serial number matches by itself');
      else {
        assert.equal(device.equipment, null, 'Victron gives no serial number here, so a person says which unit it is');
        assert.equal((await life()).reports.length, 0);
        const wrongMaker = (await as('/resources/assets', 'POST', { assetType: 'Inverter', manufacturer: 'Growatt', customerId: customer.id, siteId: site.id }, [201])).asset;
        assert.equal((await maker('/devices/' + device.id + '/equipment', 'PUT', { assetId: wrongMaker.id }, [409])).code, 'EQUIPMENT_LINK_MAKER_MISMATCH');
        await maker('/devices/' + device.id + '/equipment', 'PUT', { assetId: unit.id }, [404], stranger, otherOrg);
        assert.equal((await maker('/devices/' + device.id + '/equipment', 'PUT', { assetId: unit.id })).faultsLinked, 1, 'the fault already received moves with it');
      }
      // Looking again changes nothing.
      assert.deepEqual(await check(system, connectionId), { code: null, created: 0, changed: 0, closed: true });

      // Every maker's fault takes the same path: warranty, case, technician, parts, visit.
      let now = await life();
      assert.deepEqual({ title: now.openFault.title, severity: now.openFault.severity, evidence: now.openFault.evidence, channel: now.openFault.channel, warranty: now.warranty.state, readings: now.readings.state, next: now.nextAction.kind },
        { title: 'Overload', severity: 'HIGH', evidence: 'VERIFIED_TELEMETRY', channel: 'ADAPTER', warranty: 'COVERED', readings: 'LIVE', next: 'OPEN_CASE' });
      const alertId = now.openFault.id;
      const { case: opened } = await as('/capability-operations/monitoring/records/' + alertId + '/case', 'POST', {}, [201]);
      now = await life();
      assert.equal(now.nextAction.kind, 'ARRANGE_VISIT'); assert.equal(now.suggestedTechnician.actorId, techActor); assert.deepEqual(now.possibleParts, []);
      const start = Date.now() + 3600_000;
      const { visit } = await as('/capability-operations/service-cases/CUSTOMER_SUPPORT/' + opened.id + '/visits', 'POST', { id: randomUUID(), purpose: 'Repair: Overload', assignedTo: techActor, scheduledStart: new Date(start).toISOString(), scheduledEnd: new Date(start + 7200_000).toISOString() });
      const outcome = '/capability-operations/FIELD_SERVICE/records/' + visit.id + '/outcome';
      await as(outcome, 'PATCH', { status: 'DISPATCHED', outcome: 'CI dispatched', evidence: [{ type: 'SERVICE_NOTE', reference: 'CI dispatch' }] });
      for (const status of ['ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS']) await tech(outcome, 'PATCH', { status, outcome: 'CI technician ' + status, evidence: [{ type: 'TECHNICIAN_ATTESTATION', reference: 'CI ' + status }] });
      const reports = '/capability-operations/field-service/' + visit.id + '/reports';
      const report = { id: randomUUID(), workSummary: 'Replaced the fan.', materialsDisposition: 'RECORDED', materials: [{ description: 'Fan kit', quantity: 1, unit: 'each' }], acknowledgement: { status: 'UNAVAILABLE', note: 'Synthetic customer not present.' }, evidence: [{ type: 'SERVICE_NOTE', reference: 'CI visit report' }] };
      await tech(reports, 'POST', report); await tech(reports + '/complete', 'POST', { reportId: report.id });

      // Verify: first not checked, then still reported, then stopped. None of these closes the fault.
      assert.equal((await life()).fixEvidence.state, 'NOT_CHECKED_YET');
      await check(system, connectionId);
      assert.equal((await life()).fixEvidence.state, 'STILL_REPORTED');
      state.faults = [{ id: 1, start: state.faults[0].start, end: Date.now() }];
      assert.equal((await check(system, connectionId)).changed, 1);
      now = await life();
      assert.equal(now.fixEvidence.state, 'STOPPED'); assert.equal(now.openFault.id, alertId, 'a stopped alarm does not close the fault');
      assert.match(now.nextAction.reason, /Confirm the unit is running/);

      // It comes back: the same record, counted again, and a new visit with the part used last time.
      state.faults = [{ id: 2, start: Date.now() + 1000 }, ...state.faults];
      await new Promise(resolve => setTimeout(resolve, 1100));
      assert.deepEqual(await check(system, connectionId), { code: null, created: 0, changed: 1, closed: true });
      now = await life();
      assert.equal(now.openFault.id, alertId); assert.equal(now.openFault.occurrences, 2); assert.equal(now.nextAction.kind, 'ARRANGE_VISIT');
      assert.deepEqual(now.possibleParts, [{ name: 'Fan kit', reason: 'Used on 1 earlier visit to this model', inStock: null, unit: null }]);
      assert.equal((await alerts()).length, 1);

      // Two servers never check one account at once, and a stale turn cannot close a newer one.
      await due(connectionId);
      const claim = () => ok(admin.rpc('claim_equipment_connections', { p_provider_keys: [adapter.providerKey], p_limit: 5, p_lease_seconds: 60 }));
      const turns = (await Promise.all([claim(), claim(), claim()])).flat();
      assert.equal(turns.length, 1);
      const finish = lease => ok(admin.rpc('finish_equipment_check', { p_connection_id: connectionId, p_lease_token: lease, p_credential_used: turns[0].credential_ciphertext, p_error_code: null, p_next_check_at: new Date().toISOString(), p_faults_since: null, p_devices_checked: false, p_sign_in_ended: false }));
      assert.equal(await finish(randomUUID()), false); assert.equal(await finish(turns[0].lease_token), true);

      // The maker ends the sign-in: say so, stop asking, and signing in again keeps the match.
      state.ended = true;
      assert.equal((await check(system, connectionId)).code, 'EQUIPMENT_SIGN_IN_REFUSED');
      view = await maker(form, 'GET');
      assert.equal(view.connection.needsSignIn, true); assert.match(view.connection.problem, /sign in again/);
      const asked = state.requests; await due(connectionId);
      assert.equal(await checkDueConnections(admin, { [adapter.providerKey]: adapter }), 0); assert.equal(state.requests, asked);
      state.ended = false;
      assert.equal((await maker(form + '/sign-in', 'POST', system.entered(state))).connectionId, connectionId);
      assert.equal((await check(system, connectionId)).code, null);
      assert.equal((await maker(form, 'GET')).devices.find(d => d.kind === 'INVERTER').equipment.id, unit.id);
      // A different account cannot quietly replace this one.
      state.account += 100;
      assert.equal((await maker(form + '/sign-in', 'POST', system.entered(state), [409])).code, 'EQUIPMENT_ACCOUNT_DIFFERENT');
      assert.equal((await maker(form, 'GET', undefined, [200], stranger, otherOrg)).connection, null, 'another business sees nothing');
      const unreadable = await createClient(url, process.env.SUPABASE_TEST_ANON_KEY, { ...plain, global: { headers: { Authorization: 'Bearer ' + owner.token } } }).from('equipment_connection_devices').select('id').limit(1);
      assert.ok(unreadable.error, 'the browser cannot read these tables directly');

      // Disconnecting stops the checks.
      await as('/integrations/connections/' + connectionId + '/status', 'PUT', { status: 'REVOKED' });
      await due(connectionId);
      assert.equal((await claim()).length, 0);
      const disconnected = await ok(admin.from('integration_connections').select('status,credential_ciphertext').eq('id', connectionId).single());
      assert.deepEqual(disconnected, { status: 'REVOKED', credential_ciphertext: null }, 'the saved sign-in is deleted, not only switched off');
      assert.deepEqual((({ connection, devices, deviceCount }) => ({ connection, devices, deviceCount }))(await maker(form, 'GET')), { connection: null, devices: [], deviceCount: 0 });
      assert.equal((await alerts()).length, 1, 'faults already on the equipment stay');

      // Another business connects its own account, which has nothing in it: connected, checked, no equipment, no error.
      const theirs = (path, method, data, statuses) => maker(path, method, data, statuses, stranger, otherOrg);
      const older = async (table, column, id, hours) => ok(admin.from(table).update({ [column]: new Date(Date.now() - hours * 3600_000).toISOString() }).eq('connection_id', id));
      state.empty = true;
      const other = (await theirs(form + '/sign-in', 'POST', system.entered(state))).connectionId;
      assert.notEqual(other, connectionId);
      assert.deepEqual(await check(system, other), { code: null, created: 0, changed: 0, closed: true });
      view = await theirs(form, 'GET');
      assert.equal(view.connection.problem, null); assert.equal(view.connection.needsSignIn, false); assert.ok(view.connection.lastCheckedAt);
      assert.equal(view.deviceCount, 0); assert.deepEqual(view.devices, []);
      assert.equal((await ok(admin.from('monitoring_alerts').select('id').eq('organization_id', otherOrg).eq('source_connection_id', other))).length, 0);

      // A system added later appears by itself, with the fault it already has.
      state.empty = false; await older('equipment_connection_checks', 'devices_checked_at', other, 2);
      assert.deepEqual(await check(system, other), { code: null, created: 1, changed: 1, closed: true });
      assert.equal((await theirs(form, 'GET')).deviceCount, 2);
      const found = await ok(admin.from('monitoring_alerts').select('source_occurrences,source_cleared_at').eq('organization_id', otherOrg).eq('source_connection_id', other));
      assert.deepEqual(found, [{ source_occurrences: 2, source_cleared_at: null }], 'an alarm that stopped and came back is one fault, still open');

      // The maker is down, then asks for fewer requests: say so, keep the equipment and sign-in, wait longer each time, then recover.
      const schedule = () => ok(admin.from('equipment_connection_checks').select('failure_count,next_check_at').eq('connection_id', other).single());
      for (const [refuse, code, failures] of [[503, 'EQUIPMENT_UNAVAILABLE', 1], [429, 'EQUIPMENT_RATE_LIMITED', 2]]) {
        state.refuse = refuse;
        assert.deepEqual(await check(system, other), { code, created: 0, changed: 0, closed: true });
        view = await theirs(form, 'GET');
        assert.match(view.connection.problem, /did not finish. Enerlectra keeps trying/); assert.equal(view.connection.needsSignIn, false); assert.equal(view.deviceCount, 2);
        const planned = await schedule();
        assert.equal(planned.failure_count, failures); assert.ok(Date.parse(planned.next_check_at) > Date.now() + (failures * 15 - 2) * 60_000, 'the wait grows');
      }
      state.refuse = 0;
      assert.equal((await check(system, other)).code, null);
      assert.equal((await theirs(form, 'GET')).connection.problem, null); assert.equal((await schedule()).failure_count, 0);

      // Nobody can touch another business's connection.
      await as('/integrations/connections/' + other + '/status', 'PUT', { status: 'REVOKED' }, [404]);

      // Connecting the same account again after disconnecting picks up where it left off, beside the other business's.
      state.account -= 100;
      assert.equal((await maker(form + '/sign-in', 'POST', system.entered(state))).connectionId, connectionId);
      assert.equal((await check(system, connectionId)).code, null);
      view = await maker(form, 'GET');
      assert.equal(view.devices.find(d => d.kind === 'INVERTER').equipment.id, unit.id, 'the match is kept'); assert.equal((await alerts()).length, 1, 'no repeated fault');
      const both = await ok(admin.from('integration_connections').select('organization_id,credential_ciphertext').in('id', [connectionId, other]));
      assert.equal(new Set(both.map(c => c.organization_id)).size, 2); assert.equal(new Set(both.map(c => c.credential_ciphertext)).size, 2);
      const seen = new Set(view.devices.map(d => d.id));
      assert.ok((await theirs(form, 'GET')).devices.every(d => !seen.has(d.id)), 'each business has its own devices');

      // Systems taken out of the maker's account are no longer shown.
      state.empty = true;
      await older('equipment_connection_checks', 'devices_checked_at', other, 2); await older('equipment_connection_devices', 'last_seen_at', other, 2);
      assert.equal((await check(system, other)).code, null);
      assert.equal((await theirs(form, 'GET')).deviceCount, 0);
      state.empty = false;
    }
    const shapes = await ok(admin.from('monitoring_alerts').select('source_channel,evidence_class,identity_status,title,severity,status,source_occurrences,details').eq('organization_id', org).eq('source_channel', 'ADAPTER').order('created_at'));
    assert.equal(shapes.length, 3);
    const comparable = ({ details, ...rest }) => ({ ...rest, identity_status: undefined, keys: ['deviceId', 'deviceName', 'siteName'].every(key => key in details) });
    for (const other of shapes.slice(1)) assert.deepEqual(comparable(shapes[0]), comparable(other), 'every maker produced the same equipment event');
  } finally {
    await new Promise(resolve => listening.close(resolve));
    for (const [name, value] of [['BYOC_CREDENTIAL_ENCRYPTION_KEY', saved.key], ['EQUIPMENT_CONNECTIONS_ENABLED', saved.on]]) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    const problems = [];
    for (const id of orgs) {
      if ((await admin.from('integration_connections').update({ status: 'REVOKED', credential_ciphertext: null }).eq('organization_id', id)).error) problems.push('close connections');
      if ((await admin.from('organizations').update({ status: 'ARCHIVED' }).eq('id', id)).error) problems.push('archive business');
    }
    for (const id of users) if ((await admin.auth.admin.deleteUser(id)).error) problems.push('remove sign-in');
    if (problems.length) console.error('clean-up incomplete: ' + problems.join(', '));
  }
});
