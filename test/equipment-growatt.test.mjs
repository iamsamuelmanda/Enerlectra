import assert from 'node:assert/strict';
import test from 'node:test';
import { growattAdapter } from '../server/src/services/equipment/growatt.ts';
import { equipmentReader } from '../server/src/services/equipment/http.ts';
import { checkedDevices, checkedFaults } from '../server/src/services/equipment/contract.ts';
import { currentReadings } from '../server/src/services/equipment/checker.ts';
import { faultMeaning, sameMeaning, sameTime } from '../server/src/services/equipment/sameFault.ts';

// Answers follow Growatt's published ShineServer API examples. No real account, serial number or token appears here.
const TOKEN = 'madeuptokenfortestsonly000000001';
const HOUR = 3600_000, AHEAD = 8 * HOUR;
const text = ms => new Date(ms + AHEAD).toISOString().slice(0, 19).replace('T', ' ');
const answer = (data, error_code = 0) => new Response(JSON.stringify({ data, error_code, error_msg: '' }));
/** One made-up plant. `units` is what each unit says about itself; `alarms` is Growatt's list for one unit. */
function growatt({ units = {}, alarms = {}, plants = [{ plant_id: 101, name: 'Chilenje clinic', user_id: 33 }], devices, on } = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    const u = new URL(url), form = new URLSearchParams(init.body ?? ''), path = u.pathname;
    calls.push({ method: init.method, origin: u.origin, path, query: u.searchParams, form, headers: init.headers });
    const special = on?.({ path, form, query: u.searchParams, calls }); if (special) return special;
    if (init.headers.token !== TOKEN) return answer('', 10011);
    if (path === '/v1/plant/list') return answer({ count: plants.length, plants: plants.slice(0, Number(u.searchParams.get('perpage'))) });
    if (path === '/v1/device/list') return answer({ count: devices?.length ?? 5, devices: devices ?? [
      { device_sn: 'INV0000001', type: 1, model: 'MIC 3000', lost: false, manufacturer: 'Growatt', datalogger_sn: 'LOG1', last_update_time: '2026-12-30 10:00:00', status: 1 },
      { device_sn: 'SPF0000001', type: 2, model: 'SPF 5000 ES', lost: true, manufacturer: 'Growatt', datalogger_sn: 'LOG1' },
      { device_sn: 'TLX0000001', type: 7, model: 'MIN 5000', lost: 0, manufacturer: 'Growatt', datalogger_sn: 'LOG2' },
      { device_sn: 'AMMETER', type: 3, datalogger_sn: 'LOG1', lost: false }, { device_sn: 'AMMETER', type: 3, datalogger_sn: 'LOG2', lost: false } ] });
    if (path.endsWith('storage_last_data')) { const sn = form.get('storage_sn'); return units[sn] ? new Response(JSON.stringify({ dataloggerSn: 'LOG1', data: units[sn], error_code: 0, error_msg: '' })) : answer('', 10002); }
    if (/s_data$/.test(path) && !path.includes('alarm')) { const names = [...form.entries()].find(([k]) => k !== 'pageNum')[1].split(',');
      return answer(Object.fromEntries(names.filter(n => units[n]).map(n => [n, { [n]: units[n] }]))); }
    if (path.includes('alarm')) {
      const from = init.method === 'GET' ? u.searchParams : form, sn = [...from.entries()].find(([k]) => k.endsWith('_sn'))[1];
      const list = (alarms[sn] ?? []).filter(a => a.start_time.startsWith(from.get('date')));
      return answer({ count: list.length, alarms: list });
    }
    throw new Error('unexpected ' + path);
  };
  return { calls, reader: equipmentReader(growattAdapter, { fetcher, wait: async () => {} }) };
}
const signIn = { region: 'world', token: TOKEN };
const said = (status, ms, extra = {}) => ({ status, time: text(ms), calendar: { timeInMillis: ms }, lost: true, ...extra });
const alarm = (code, message, ms) => ({ alarm_code: code, alarm_message: message, start_time: text(ms) + '.0', end_time: text(ms) + '.0', status: 1 });
async function look(world, before = new Map()) {
  const devices = checkedDevices(await growattAdapter.listDevices(signIn, world.reader));
  const readings = currentReadings(await growattAdapter.readNow(signIn, devices, world.reader), before, Date.now());
  const faults = checkedFaults(await growattAdapter.listFaults(signIn, devices, '', world.reader, readings), new Set(devices.map(d => d.externalId)), Date.now());
  return { devices, readings, faults };
}

test('sign-in checks the token in the chosen region, keeps nothing readable, and accepts an empty account', async () => {
  const world = growatt({ plants: [] });
  const account = await growattAdapter.authorize({ region: 'us', token: ' ' + TOKEN + ' ' }, world.reader);
  assert.equal(world.calls[0].origin, 'https://openapi-us.growatt.com');
  assert.ok(!(account.accountId + account.label).includes(TOKEN));
  assert.deepEqual(await growattAdapter.listDevices(account.credentials, world.reader), []);
  await assert.rejects(growattAdapter.authorize({ region: 'world', token: 'x'.repeat(32) }, world.reader), { message: 'EQUIPMENT_SIGN_IN_REFUSED' });
  for (const wrong of [{}, { region: 'elsewhere', token: TOKEN }, { region: 'constructor', token: TOKEN }, { region: 'world', token: 'has spaces in the middle of it' }]) await assert.rejects(growattAdapter.authorize(wrong, world.reader), { message: 'EQUIPMENT_DETAILS_INVALID' });
});

test('equipment: identity, site and connection state; shared placeholder names stay separate units', async () => {
  const world = growatt(), devices = checkedDevices(await growattAdapter.listDevices(signIn, world.reader));
  const brief = devices.map(d => [d.externalId, d.kind, d.serialNumber, d.online]);
  assert.deepEqual(brief, [['1:INV0000001', 'INVERTER', 'INV0000001', true], ['logger:LOG1', 'GATEWAY', 'LOG1', null], ['2:SPF0000001', 'INVERTER', 'SPF0000001', false],
    ['7:TLX0000001', 'INVERTER', 'TLX0000001', true], ['logger:LOG2', 'GATEWAY', 'LOG2', null], ['part:LOG1:AMMETER', 'METER', null, null], ['part:LOG2:AMMETER', 'METER', null, null]]
    .sort((a, b) => brief.findIndex(x => x[0] === a[0]) - brief.findIndex(x => x[0] === b[0])));
  assert.ok(devices.every(d => d.siteId === '101' && d.siteName === 'Chilenje clinic'));
  assert.ok(devices.every(d => d.lastReportedAt === null), 'a time without a time zone is not passed on');
  for (const call of world.calls) { assert.equal(call.headers.token, TOKEN); assert.ok(!String(call.query).includes(TOKEN), 'the token is never in an address'); }
});

test('a count without the units is Growatt failing, not an empty site', async () => {
  const world = growatt({ on: ({ path }) => path === '/v1/device/list' ? answer({ count: 1, devices: [] }) : null });
  await assert.rejects(growattAdapter.listDevices(signIn, world.reader), { message: 'EQUIPMENT_ANSWER_UNREADABLE' });
});

test('one plant this account may not open does not hide the others', async () => {
  const world = growatt({ plants: [{ plant_id: 100, name: 'Private' }, { plant_id: 101, name: 'Chilenje clinic' }], on: ({ path, query }) => path === '/v1/device/list' && query.get('plant_id') === '100' ? answer('', 10011) : null });
  assert.deepEqual([...new Set((await growattAdapter.listDevices(signIn, world.reader)).map(d => d.siteId))], ['101']);
});

test('readings: true time, state and figures, for every family', async () => {
  const at = Math.floor(Date.now() / 1000) * 1000 - 5 * 60_000;
  const { readings, faults } = await look(growatt({ units: {
    INV0000001: said(1, at, { pac: '1200.55', powerToday: 4.2, faultType: 0, warnCode: 0 }),
    SPF0000001: { status: 2, statusText: 'Discharge', time: text(at), calendar: { timeInMillis: at }, capacity: 64, errorCode: -1, faultCode: -1, warnCode: 0, eacToday: '3.1' },
    TLX0000001: said(0, at) } }));
  assert.deepEqual(readings.map(r => [r.deviceExternalId, r.state, r.reportedAt, r.powerWatts, r.batteryPercent, r.energyTodayKwh]), [
    ['1:INV0000001', 'WORKING', new Date(at).toISOString(), 1200.55, null, 4.2], ['2:SPF0000001', 'WORKING', new Date(at).toISOString(), null, 64, 3.1], ['7:TLX0000001', 'IDLE', new Date(at).toISOString(), null, null, null]]
    .sort((a, b) => readings.findIndex(r => r.deviceExternalId === a[0]) - readings.findIndex(r => r.deviceExternalId === b[0])));
  assert.ok(readings.every(r => r.clockAheadMs === AHEAD));
  assert.deepEqual(faults, []);
});

test('where Growatt’s own pages disagree about a status, only a fault code makes it a fault and only power makes it working', async () => {
  const at = Date.now() - 60_000, sn = ['a', 'b', 'c', 'd', 'e', 'f'];
  const said2 = [{ status: undefined, pac: 755 }, { status: undefined, pac: 0 }, { status: undefined, faultType: 302 }, { status: 2 }, { status: 2, faultType: 302 }, { status: 2, pac: 300 }];
  const devices = sn.map(s => ({ externalId: '4:' + s, serialNumber: s, kind: 'INVERTER' }));
  const world = growatt({ units: Object.fromEntries(sn.map((s, i) => [s, said(undefined, at, said2[i])])) });
  assert.deepEqual((await growattAdapter.readNow(signIn, devices, world.reader)).map(r => r.state), ['WORKING', 'UNKNOWN', 'FAULT', 'UNKNOWN', 'FAULT', 'WORKING']);
});

test('no reading, an old reading, a future reading or a unit Growatt does not know is never a fault', async () => {
  const old = Date.now() - 3 * HOUR;
  for (const units of [{}, { INV0000001: {} }, { INV0000001: { lost: true } }, { INV0000001: said(1, old) }, { INV0000001: said(3, old) }, { INV0000001: said(3, Date.now() + 2 * HOUR) }]) {
    const { readings, faults } = await look(growatt({ units }));
    assert.deepEqual(faults, []); assert.ok(readings.every(r => r.state === 'UNKNOWN'), 'and it is not called working either');
  }
  // An old alarm on a silent unit that had been working for hours since then is not why it is silent.
  assert.deepEqual((await look(growatt({ units: { INV0000001: said(1, old) }, alarms: { INV0000001: [alarm(302, 'Overload', old - 2 * HOUR)] } }))).faults, []);
});

test('a fault: the current alarm once however often it is repeated, at its true time, with no invented end', async () => {
  const at = Math.floor(Date.now() / 1000) * 1000 - 60_000;
  const { faults } = await look(growatt({ units: { INV0000001: said(3, at), SPF0000001: { ...said(1, at), warnCode: 4 } },
    alarms: { INV0000001: [alarm(302, 'Overload', at - 600_000), alarm(302, 'Overload', at), alarm(99, 'Old news', at - 5 * HOUR)], SPF0000001: [alarm('7-114-5', '', at)] } }));
  const inverter = faults.find(f => f.deviceExternalId === '1:INV0000001'), storage = faults.find(f => f.deviceExternalId === '2:SPF0000001');
  assert.equal(faults.length, 2);
  assert.deepEqual([inverter.code, inverter.title, inverter.severity, inverter.startedAt, inverter.clearedAt, inverter.endTimeUnknown], ['GROWATT-302', 'Overload', 'HIGH', new Date(at).toISOString(), null, true]);
  assert.deepEqual([storage.code, storage.title, storage.severity], ['GROWATT-7-114-5', 'Growatt alarm 7-114-5', 'MEDIUM']);
});

test('a unit in fault with no alarm listed, or a list we may not open, is still one unnamed fault', async () => {
  const at = Date.now() - 60_000;
  for (const on of [undefined, ({ path }) => path.includes('alarm') ? answer('', 10011) : null]) {
    const { faults } = await look(growatt({ units: { INV0000001: said(3, at) }, on }));
    assert.deepEqual(faults.map(f => [f.code, f.unnamed]), [['GROWATT-FAULT', true]]);
  }
});

test('the utility being off is recorded without asking anyone to repair the unit', async () => {
  const at = Date.now() - 60_000;
  const { faults } = await look(growatt({ units: { INV0000001: said(3, at) }, alarms: { INV0000001: [alarm(300, 'No AC Connection', at)] } }));
  assert.equal(faults[0].severity, 'INFO');
});

test('Growatt asking us to slow down keeps what was read; from the start, or with a cancelled token, it says so', async () => {
  const at = Date.now() - 60_000, units = { INV0000001: said(1, at), SPF0000001: said(1, at), TLX0000001: said(1, at) };
  let n = 0;
  const partly = growatt({ units, on: ({ path }) => path.endsWith('_data') && ++n > 1 ? answer('', 10012) : null });
  const devices = await growattAdapter.listDevices(signIn, partly.reader);
  assert.equal((await growattAdapter.readNow(signIn, devices, partly.reader)).length, 1);
  await assert.rejects(growattAdapter.readNow(signIn, devices, growatt({ on: () => answer('', 10012) }).reader), { message: 'EQUIPMENT_RATE_LIMITED', retryAfterMs: 5 * 60_000 });
  await assert.rejects(growattAdapter.readNow(signIn, devices, growatt({ on: () => answer('', 10011) }).reader), { message: 'EQUIPMENT_SIGN_IN_REFUSED' });
  await assert.rejects(growattAdapter.listDevices(signIn, growatt({ on: () => answer('', 10001) }).reader), { message: 'EQUIPMENT_UNAVAILABLE' });
});

test('many units are read together, a hundred at a time', async () => {
  const devices = Array.from({ length: 150 }, (_, i) => ({ externalId: '5:MIX' + i, siteId: '1', siteName: null, manufacturer: 'Growatt', model: null, serialNumber: 'MIX' + i, kind: 'INVERTER', online: true, lastReportedAt: null }));
  const world = growatt({ units: Object.fromEntries(devices.map(d => [d.serialNumber, said(5, Date.now())])) });
  assert.equal((await growattAdapter.readNow(signIn, devices, world.reader)).length, 150);
  assert.equal(world.calls.length, 2);
});

test('a request that could change a system never leaves the server', async () => {
  let sent = 0;
  const reader = equipmentReader(growattAdapter, { fetcher: async () => { sent += 1; return answer({}); }, wait: async () => {} });
  for (const path of ['/v1/tlxSet', '/v1/storageSet', '/v1/inverterSet', '/v1/mixSet', '/v1/plant/add', '/v1/plant/modify', '/v1/plant/delete', '/v1/device/datalogger/add', '/v1/user/user_register', '/v1/device/tlx/../../tlxSet'])
    for (const method of ['GET', 'POST']) await assert.rejects(reader.read({ method, origin: 'https://openapi.growatt.com', path }), { message: 'EQUIPMENT_READ_NOT_ALLOWED' });
  await assert.rejects(reader.read({ method: 'GET', origin: 'http://openapi.growatt.com', path: '/v1/plant/list' }), { message: 'EQUIPMENT_READ_NOT_ALLOWED' });
  assert.equal(sent, 0);
});

test('two systems name one trouble differently; opposite or unrelated troubles are never joined', () => {
  for (const [a, b] of [['Overload', 'Over load fault'], ['No Utility', 'Grid loss'], ['Battery low voltage', 'BAT under-voltage'], ['Fan lock', 'Fan failure']]) assert.ok(sameMeaning(a, b), a + ' / ' + b);
  for (const [a, b] of [['Battery over voltage', 'Battery low voltage'], ['Overload', 'Over temperature'], ['Grid voltage high', 'Battery voltage high'], ['Fault 12', 'Fault 13']]) assert.ok(!sameMeaning(a, b), a + ' / ' + b);
  assert.equal(faultMeaning('No AC Connection'), 'GRID_LOST');
  const at = h => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
  const record = { status: 'OPEN', observed_at: at(8), source_last_observed_at: at(8), source_cleared_at: null };
  assert.ok(sameTime(record, { startedAt: at(9), clearedAt: null })); assert.ok(sameTime(record, { startedAt: at(7), clearedAt: null }));
  assert.ok(!sameTime({ ...record, status: 'RESOLVED', source_cleared_at: at(9) }, { startedAt: at(20), clearedAt: null }), 'a new fault after a repair is new');
});
