import assert from 'node:assert/strict';
import test from 'node:test';
import { victronAdapter } from '../server/src/services/equipment/victron.ts';
import { deyeAdapter } from '../server/src/services/equipment/deye.ts';
import { solarmanAdapter } from '../server/src/services/equipment/solarman.ts';
import { equipmentReader } from '../server/src/services/equipment/http.ts';
import { checkedDevices, checkedFaults, EquipmentConnectionError } from '../server/src/services/equipment/contract.ts';
import { EQUIPMENT_ADAPTERS, equipmentConnectionsEnabled } from '../server/src/services/equipment/index.ts';
import { rankParts } from '../server/src/services/equipment/parts.ts';
import { fixEvidence, nextEquipmentAction, readingsFreshness, warrantyAt } from '../server/src/services/equipmentLifecycle.ts';

// Answers follow the makers' published response formats. No real account, serial number or token appears here.
const seconds = iso => Date.parse(iso) / 1000;
const STARTED = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 19) + '.000Z';
const ENDED = new Date(Date.now() - 2 * 3600_000).toISOString().slice(0, 19) + '.000Z';
const LONG_AGO = new Date(Date.now() - 20 * 86400_000).toISOString().slice(0, 19) + '.000Z';
const SINCE = new Date(Date.now() - 86400_000).toISOString();
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const TOKEN = 'made-up-token-for-tests-only';

const makers = {
  victron: {
    adapter: victronAdapter, entered: { token: TOKEN }, device: '101:ve.bus-system:276', model: 'MultiPlus-II 48/5000/70-50', site: 'Chilenje clinic', secrets: [],
    fetcher(calls) { return async (url, init) => {
      const u = new URL(url); calls.push({ method: init.method, path: u.pathname, headers: init.headers, body: init.body });
      if (init.headers['x-authorization'] !== 'Token ' + TOKEN) return json({ success: false, errors: 'Invalid', error_code: 'invalid_token' }, 401);
      if (u.pathname === '/v2/users/me') return json({ success: true, user: { id: 7, name: 'Sun Installers', email: 'x@example.invalid' } });
      if (u.pathname.endsWith('/installations')) return json({ success: true, records: [{ idSite: 101, name: 'Chilenje clinic' }] });
      if (u.pathname.endsWith('/system-overview')) return json({ success: true, records: { devices: [
        { name: 'Gateway', productName: 'Cerbo GX', machineSerialNumber: 'GX-1', lastConnection: seconds(ENDED) },
        { name: 'VE.Bus System', productName: 'MultiPlus-II 48/5000/70-50', instance: 276, productCode: '2628', lastConnection: seconds(ENDED) },
        { name: 'Battery Monitor', productName: 'Pylontech battery', instance: 512, productCode: 'b009', lastConnection: seconds(ENDED) },
        { name: 'Tank', productName: 'Tank sensor', instance: 20 } ] } });
      const alarm = (idAlarm, extra) => ({ idAlarm, idSite: 101, instance: 276, device: 'VE.Bus System', description: 'Overload', nameEnum: 'Alarm', idDataAttribute: 42, type: 'alarm monitor', ...extra });
      return json({ success: true, num_records: 3, records: [ alarm(1, { started: seconds(LONG_AGO), cleared: null, isActive: 1 }),
        alarm(2, { started: seconds(STARTED), cleared: seconds(ENDED), isActive: 0 }), alarm(3, { started: seconds(LONG_AGO), cleared: seconds(LONG_AGO) + 60, isActive: 0 }) ] });
    }; },
  },
  deye: {
    adapter: deyeAdapter, entered: { region: 'eu1', appId: '201911067156002', appSecret: 'made-up-secret', account: 'installer@example.invalid', password: 'made-up-password' },
    device: 'SN-INV-1', model: 'Single-phase hybrid', site: 'Chilenje clinic', secrets: ['made-up-secret', 'made-up-password'],
    fetcher(calls) { return async (url, init) => {
      const u = new URL(url), body = JSON.parse(init.body); calls.push({ method: init.method, path: u.pathname, headers: init.headers, body: init.body });
      const ok = extra => json({ code: '1000000', msg: 'success', success: true, requestId: 'r', ...extra });
      if (u.pathname.endsWith('/account/token')) return body.password?.length === 64 && body.appSecret === 'made-up-secret'
        ? ok({ accessToken: 'Bearer ' + (body.companyId ? 'company-' : 'person-') + TOKEN, expiresIn: '5183999', uid: 3 }) : json({ code: '2101021', msg: 'auth invalid appId', success: false });
      if (!/^Bearer (company|person)-/.test(init.headers.authorization)) return json({ code: '2101019', msg: 'auth invalid token', success: false });
      if (u.pathname.endsWith('/account/info')) return ok({ orgInfoList: [{ companyId: 12, companyName: 'Sun Installers', roleName: 'admin' }] });
      if (u.pathname.endsWith('/station/listWithDevice')) return ok({ stationTotal: 1, stationList: [{ id: 101, name: 'Chilenje clinic', deviceListItems: [
        { deviceSn: 'SN-INV-1', deviceId: 5, deviceType: 'INVERTER', connectStatus: 2, collectionTime: seconds(ENDED), productId: '0_5407_1' },
        { deviceSn: 'SN-LOG-1', deviceType: 'COLLECTOR', connectStatus: 1, collectionTime: seconds(ENDED) },
        { deviceSn: 'SN-BAT-1', deviceType: 'BATTERY', connectStatus: 0 } ] }] });
      const alert = (alertId, extra) => ({ alertId, deviceSn: 'SN-INV-1', alertName: 'Overload', alertCode: '18', protocolName: 'F18', level: 2, impact: 1, ...extra });
      return ok({ total: 3, stationAlertItems: [ alert('1', { status: 1, alertStartTime: seconds(LONG_AGO) }),
        alert('2', { status: 0, alertStartTime: seconds(STARTED), alertEndTime: seconds(ENDED) }), alert('3', { status: 0, alertStartTime: seconds(LONG_AGO), alertEndTime: seconds(LONG_AGO) + 60 }) ] });
    }; },
  },
  solarman: {
    adapter: solarmanAdapter, entered: { appId: '201911067156002', appSecret: 'made-up-secret', account: 'installer@example.invalid', password: 'made-up-password' },
    device: 'SN-INV-1', model: null, made: null, site: 'Chilenje clinic', secrets: ['made-up-secret', 'made-up-password'], noEndTimes: true,
    fetcher(calls, state = 2) { return async (url, init) => {
      const u = new URL(url), body = JSON.parse(init.body); calls.push({ method: init.method, path: u.pathname, headers: init.headers, body: init.body });
      const ok = extra => json({ code: null, msg: null, success: true, requestId: 'r', ...extra });
      if (u.pathname.endsWith('/token')) return body.password?.length === 64 && body.appSecret === 'made-up-secret'
        ? ok({ access_token: (body.orgId ? 'company-' : 'person-') + TOKEN, token_type: 'bearer', expires_in: '5183999', uid: 3 }) : json({ code: '2101025', msg: 'auth failed', success: false });
      if (!/^Bearer (company|person)-/.test(init.headers.authorization)) return json({ code: '2101019', msg: 'auth invalid token', success: false });
      if (u.pathname.endsWith('/info')) return ok({ orgInfoList: [{ companyId: 12, companyName: 'Sun Installers', roleName: 'admin' }] });
      if (u.pathname.endsWith('/station/v1.0/list')) return ok({ total: 1, stationList: [{ id: 101, name: 'Chilenje clinic', networkStatus: 'NORMAL' }] });
      // Seen from real accounts: this answer can leave "success" out.
      if (u.pathname.endsWith('/station/v1.0/device')) return json({ total: 3, deviceListItems: [
        { deviceSn: 'SN-INV-1', deviceId: 5, deviceType: 'INVERTER', connectStatus: 1, collectionTime: seconds(ENDED) },
        { deviceSn: 'SN-LOG-1', deviceId: 6, deviceType: 'COLLECTOR', connectStatus: 1, collectionTime: seconds(ENDED) },
        { deviceSn: 'SN-BAT-1', deviceId: 7, deviceType: 'BATTERY', connectStatus: 0 } ] });
      if (body.deviceSn !== 'SN-INV-1') return ok({ deviceSn: body.deviceSn, total: 0, alertList: [] });
      if (u.pathname.endsWith('/currentData')) return ok({ deviceSn: 'SN-INV-1', deviceState: state, dataList: [] });
      const alert = alertTime => ({ alertId: 2, alertName: 'Overload', addr: 'ERR1', code: '18', level: 2, influence: 1, alertTime });
      return ok({ deviceSn: 'SN-INV-1', deviceType: 'INVERTER', total: 2, alertList: [alert(seconds(STARTED)), alert(seconds(LONG_AGO))] });
    }; },
  },
};
const readerFor = (maker, calls = []) => equipmentReader(maker.adapter, { fetcher: maker.fetcher(calls), wait: async () => {} });

const infoPath = name => name === 'solarman' ? '/account/v1.0/info' : '/v1.0/account/info';

for (const [name, maker] of Object.entries(makers)) {
  test(name + ': the same story gives the same devices and faults as every other maker', async () => {
    const calls = [], reader = readerFor(maker, calls);
    const account = await maker.adapter.authorize(maker.entered, reader);
    assert.equal(account.label, 'Sun Installers');
    assert.ok(account.accountId);
    const devices = checkedDevices(await maker.adapter.listDevices(account.credentials, reader));
    assert.equal(devices.length, 3);
    const inverter = devices.find(d => d.externalId === maker.device);
    assert.deepEqual({ site: inverter.siteName, kind: inverter.kind, maker: inverter.manufacturer, model: inverter.model, at: inverter.lastReportedAt },
      { site: maker.site, kind: 'INVERTER', maker: maker.made === undefined ? maker.adapter.manufacturer : maker.made, model: maker.model, at: ENDED });
    assert.equal(devices.find(d => d.kind === 'BATTERY').manufacturer, null, 'another maker’s battery is not called this maker’s');
    assert.equal(devices.filter(d => d.kind === 'GATEWAY').length, 1);
    const faults = checkedFaults(await maker.adapter.listFaults(account.credentials, devices, SINCE, reader), new Set(devices.map(d => d.externalId)), Date.now());
    if (maker.noEndTimes) {
      assert.deepEqual(faults.map(f => ({ title: f.title, severity: f.severity, startedAt: f.startedAt, clearedAt: f.clearedAt, device: f.deviceExternalId })),
        [{ title: 'Overload', severity: 'HIGH', startedAt: STARTED, clearedAt: null, device: maker.device }], 'the latest fault may be on; the one weeks ago is not claimed to be');
    } else assert.deepEqual(faults.map(f => ({ id: f.externalId, title: f.title, severity: f.severity, startedAt: f.startedAt, clearedAt: f.clearedAt, device: f.deviceExternalId })), [
      { id: '1', title: 'Overload', severity: 'HIGH', startedAt: LONG_AGO, clearedAt: null, device: maker.device },
      { id: '2', title: 'Overload', severity: 'HIGH', startedAt: STARTED, clearedAt: ENDED, device: maker.device },
    ], 'still active however old, or ended since the last look; long over is left out');
    if (!maker.noEndTimes) assert.equal(faults[0].code, faults[1].code, 'the same fault has the same code each time');
    assert.ok(!JSON.stringify([devices, faults]).includes(TOKEN));
    // What is stored can read systems and nothing more: no password, no app secret.
    for (const secret of maker.secrets) assert.ok(!JSON.stringify(account).includes(secret));
    for (const call of calls) assert.ok(maker.adapter.allowedReads.some(rule => rule.method === call.method && rule.path.test(call.path)));
  });

  test(name + ': wrong details are refused plainly, and nothing from the maker leaks into the error', async () => {
    const wrong = { ...maker.entered, token: 'x'.repeat(30), appSecret: 'wrong-secret' };
    await assert.rejects(maker.adapter.authorize(wrong, readerFor(maker)), error => error instanceof EquipmentConnectionError && error.message === 'EQUIPMENT_SIGN_IN_REFUSED');
    await assert.rejects(maker.adapter.authorize({}, readerFor(maker)), { message: 'EQUIPMENT_DETAILS_INVALID' });
    await assert.rejects(maker.adapter.listDevices({ token: 'ended', region: 'eu1', userId: '7' }, readerFor(maker)), { message: 'EQUIPMENT_SIGN_IN_REFUSED' });
  });

  test(name + ': a request that could change equipment never leaves the server', async () => {
    let sent = 0;
    const reader = equipmentReader(maker.adapter, { fetcher: async () => { sent += 1; return json({}); }, wait: async () => {} });
    const origin = maker.adapter.origins[0];
    for (const [method, path] of [['POST', '/v2/installations/101/clear-alarm'], ['POST', '/v2/installations/101/settings'], ['DELETE', '/v2/users/7/accesstokens/1'], ['GET', '/v2/installations/101/../../users/me'],
      ['POST', '/v1.0/order/sys/workMode/update'], ['POST', '/v1.0/strategy/dynamicControl'], ['POST', '/v1.0/station/create'], ['POST', '/v1.0/device/deleteLogger'], ['POST', '/device/v1.0/remoteControl'], ['POST', '/station/v1.0/delete'], ['POST', '/account/v1.0/password-update'], ['POST', '/device/v1.0/register'], ['PUT', '/v1.0/station/listWithDevice']]) {
      await assert.rejects(reader.read({ method, origin, path }), { message: 'EQUIPMENT_READ_NOT_ALLOWED' }, method + ' ' + path);
    }
    for (const other of ['https://example.invalid', 'http://' + new URL(origin).host]) await assert.rejects(reader.read({ method: 'GET', origin: other, path: '/v2/users/me' }), { message: 'EQUIPMENT_READ_NOT_ALLOWED' });
    assert.equal(sent, 0);
  });

  test(name + ': slowing down, outages and unreadable answers each say what happened', async () => {
    const origin = maker.adapter.origins[0], call = name === 'victron' ? { method: 'GET', origin, path: '/v2/users/me' } : { method: 'POST', origin, path: infoPath(name), body: {} };
    const once = response => equipmentReader(maker.adapter, { fetcher: async () => response(), wait: async () => {} }).read(call);
    await assert.rejects(once(() => json({}, 429, { 'retry-after': '90' })), { message: 'EQUIPMENT_RATE_LIMITED', retryAfterMs: 90_000 });
    await assert.rejects(once(() => json({}, 503)), { message: 'EQUIPMENT_UNAVAILABLE' });
    await assert.rejects(once(() => { throw new Error('secret in a network error'); }), { message: 'EQUIPMENT_UNAVAILABLE' });
    await assert.rejects(once(() => new Response('<html>')), { message: 'EQUIPMENT_ANSWER_UNREADABLE' });
    await assert.rejects(once(() => new Response('x'.repeat(5_000_001))), { message: 'EQUIPMENT_ANSWER_UNREADABLE' });
  });

  test(name + ': requests are spaced to the maker’s limit', async () => {
    let clock = 0; const waits = [];
    const reader = equipmentReader(maker.adapter, { fetcher: maker.fetcher([]), now: () => clock, wait: async ms => { waits.push(ms); clock += ms; } });
    const call = name === 'victron' ? { method: 'GET', origin: maker.adapter.origins[0], path: '/v2/users/me', headers: { 'x-authorization': 'Token ' + TOKEN } }
      : { method: 'POST', origin: maker.adapter.origins[0], path: infoPath(name), body: {}, headers: { authorization: 'Bearer person-x' } };
    await Promise.all([reader.read(call), reader.read(call), reader.read(call)]);
    assert.deepEqual(waits, [maker.adapter.minRequestGapMs, maker.adapter.minRequestGapMs]);
  });
}

test('Deye: an account in several companies must say which one, and gets that company’s systems', async () => {
  const bodies = [];
  const fetcher = async (url, init) => { const body = JSON.parse(init.body); if (String(url).includes('/account/token')) bodies.push(body);
    if (String(url).includes('/account/info')) return json({ code: '1000000', success: true, orgInfoList: [{ companyId: 1, companyName: 'First Solar Co' }, { companyId: 2, companyName: 'Second Solar Co' }] });
    return json({ code: '1000000', success: true, accessToken: 'Bearer t', expiresIn: '5183999', stationList: [], stationTotal: 0 }); };
  const reader = () => equipmentReader(deyeAdapter, { fetcher, wait: async () => {} });
  await assert.rejects(deyeAdapter.authorize(makers.deye.entered, reader()), { message: 'EQUIPMENT_COMPANY_NEEDED' });
  await assert.rejects(deyeAdapter.authorize({ ...makers.deye.entered, company: 'Third' }, reader()), { message: 'EQUIPMENT_COMPANY_NEEDED' });
  const account = await deyeAdapter.authorize({ ...makers.deye.entered, company: 'second solar co' }, reader());
  assert.equal(account.accountId, 'eu1:company-2');
  assert.equal(bodies.at(-1).companyId, 2);
  assert.ok(Date.parse(account.signInEndsAt) > Date.now() + 59 * 86400_000);
});

test('SOLARMAN: a fault ends only when the unit itself reports nothing wrong, and the same alarm twice is two occurrences', async () => {
  const devices = [{ externalId: 'SN-INV-1', siteId: '101' }];
  const look = state => solarmanAdapter.listFaults({ token: 'company-x' }, devices, SINCE, equipmentReader(solarmanAdapter, { fetcher: makers.solarman.fetcher([], state), wait: async () => {} }));
  const working = await look(1);
  assert.equal(working.length, 2); assert.ok(working.every(f => f.clearedAt && f.endTimeUnknown && f.details.endTimeNotGiven));
  assert.notEqual(working[0].externalId, working[1].externalId, 'SOLARMAN’s alert number is the kind of alarm, not the occurrence');
  assert.equal(working[0].code, working[1].code);
  for (const state of [2, 3, undefined]) assert.deepEqual((await look(state ?? null)).map(f => f.clearedAt), [null], 'offline or unknown is never called fixed');
});

test('SOLARMAN: using up the allowance waits, a missing permission says so, and an unknown answer is not taken as empty', async () => {
  const answer = body => solarmanAdapter.listDevices({ token: 't' }, equipmentReader(solarmanAdapter, { fetcher: async () => json(body), wait: async () => {} }));
  await assert.rejects(answer({ success: false, code: '2101010' }), { message: 'EQUIPMENT_RATE_LIMITED', retryAfterMs: 12 * 3600_000 });
  await assert.rejects(answer({ success: false, code: '2101023' }), { message: 'EQUIPMENT_ACCESS_DENIED' });
  await assert.rejects(answer({ success: false, code: '3201001' }), { message: 'EQUIPMENT_UNAVAILABLE' });
  await assert.rejects(answer({ success: true }), { message: 'EQUIPMENT_ANSWER_UNREADABLE' });
  assert.deepEqual(await answer({ success: true, total: 0, stationList: null }), [], 'an account with nothing in it still works');
});

test('Victron: one system this person may not open does not hide the others', async () => {
  const base = makers.victron.fetcher([]);
  const fetcher = async (url, init) => { const u = new URL(url);
    if (u.pathname.endsWith('/7/installations')) return json({ success: true, records: [{ idSite: 100, name: 'Private' }, { idSite: 101, name: 'Chilenje clinic' }] });
    if (u.pathname.includes('/installations/100/')) return json({ success: false }, 403);
    return base(url, init); };
  const devices = await victronAdapter.listDevices({ token: TOKEN, userId: '7' }, equipmentReader(victronAdapter, { fetcher, wait: async () => {} }));
  assert.deepEqual([...new Set(devices.map(d => d.siteId))], ['101']);
});

test('the layer is off unless switched on, for everyone or for one preview workspace', () => {
  const before = { ...process.env };
  try {
    delete process.env.EQUIPMENT_CONNECTIONS_ENABLED; delete process.env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID;
    assert.equal(equipmentConnectionsEnabled('a'), false);
    process.env.EQUIPMENT_CONNECTIONS_PREVIEW_ORGANIZATION_ID = 'a';
    assert.equal(equipmentConnectionsEnabled('a'), true); assert.equal(equipmentConnectionsEnabled('b'), false); assert.equal(equipmentConnectionsEnabled(), false);
    process.env.EQUIPMENT_CONNECTIONS_ENABLED = 'true'; assert.equal(equipmentConnectionsEnabled('b'), true);
  } finally { process.env = before; }
  assert.deepEqual(Object.keys(EQUIPMENT_ADAPTERS), ['VICTRON_VRM', 'DEYE_CLOUD', 'SOLARMAN']);
});

test('a fault that comes back after a visit needs a new visit, and a stopped alarm is evidence, not a verdict', () => {
  const fault = { id: 'a', source: 'MONITORING', evidence: 'VERIFIED_TELEMETRY', channel: 'ADAPTER', title: 'Overload', severity: 'HIGH', alertCode: 'X', observedAt: '2026-12-01T08:00:00Z', receivedAt: '2026-12-01T08:01:00Z',
    status: 'OPEN', stale: null, open: true, lastSeenAt: '2026-12-01T08:00:00Z', stoppedAt: '2026-12-02T12:00:00Z', occurrences: 1 };
  const visit = '2026-12-02T11:00:00Z', checked = '2026-12-02T13:00:00Z';
  const input = over => ({ manufacturer: 'Deye', hasCustomer: true, fault, openCaseId: 'c', openVisit: null, lastCompletedVisitAt: visit, openClaimId: null, warranty: warrantyAt([], '2026-12-01'),
    readings: readingsFreshness([fault], true, Date.parse(checked)), nextMaintenanceAt: null, canSeeCases: true, fixEvidence: fixEvidence(fault, visit, checked), ...over });
  assert.equal(fixEvidence(fault, visit, checked).state, 'STOPPED');
  assert.equal(nextEquipmentAction(input()).kind, 'RECORD_RESOLUTION');
  assert.match(nextEquipmentAction(input()).reason, /stopped reporting this fault on 2026-12-02\. Confirm the unit is running/);
  assert.equal(fixEvidence({ ...fault, stoppedAt: null }, visit, checked).state, 'STILL_REPORTED');
  assert.equal(fixEvidence(fault, visit, '2026-12-02T10:00:00Z').state, 'NOT_CHECKED_YET');
  assert.equal(fixEvidence({ ...fault, channel: 'MANUAL' }, visit, checked), null);
  const again = { ...fault, lastSeenAt: '2026-12-03T08:00:00Z', stoppedAt: null, occurrences: 2 };
  assert.equal(nextEquipmentAction(input({ fault: again })).kind, 'ARRANGE_VISIT');
  assert.equal(readingsFreshness([], true, Date.parse(checked), '2026-12-02T12:30:00Z').state, 'LIVE', 'a healthy unit that reports in is live');
});

test('parts come only from this business’s own visits and stock', () => {
  const parts = rankParts({ model: 'SUN-5K', used: [{ visitId: '1', description: 'Fan kit' }, { visitId: '2', description: 'fan  kit' }, { visitId: '2', description: 'DC fuse' }],
    stock: [{ name: 'Fan Kit', unit: 'each', quantity: 3 }, { name: 'SUN-5K display board', unit: 'each', quantity: 0 }, { name: 'Panel 550W', unit: 'each', quantity: 40 }] });
  assert.deepEqual(parts, [
    { name: 'Fan kit', reason: 'Used on 2 earlier visits to this model', inStock: 3, unit: 'each' },
    { name: 'DC fuse', reason: 'Used on 1 earlier visit to this model', inStock: null, unit: null },
    { name: 'SUN-5K display board', reason: 'In your stock list for this model', inStock: 0, unit: 'each' }]);
  assert.deepEqual(rankParts({ model: null, used: [], stock: [{ name: 'Anything', unit: 'each', quantity: 1 }] }), []);
});
