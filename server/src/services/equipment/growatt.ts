import { createHash } from 'node:crypto';
import { EquipmentConnectionError, type DeviceKind, type EquipmentAdapter, type EquipmentCredentials, type EquipmentDevice, type EquipmentFault, type EquipmentReader, type EquipmentReading, type FaultSeverity } from './contract.js';
import { faultMeaning } from './sameFault.js';

/**
 * Growatt, through its published ShineServer OpenAPI v1 (showdoc.com.cn/262556420217021). Each business uses its own token,
 * created in its Growatt OSS or ShineServer account. The same token could change settings, so only the reads below exist here.
 */
const ORIGINS: Record<string, string> = { world: 'https://openapi.growatt.com', us: 'https://openapi-us.growatt.com', cn: 'https://openapi-cn.growatt.com' };
const PER_PAGE = 100;
const MAX_PAGES = 250;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
type Row = Record<string, any>;
const object = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(object) : [];
const word = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
const amount = (...values: unknown[]) => {
  const found = values.find(v => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v)));
  return found === undefined ? null : Math.round(Number(found) * 100) / 100;
};

/** Growatt numbers its families, and each family has its own addresses. A family without them is listed but its faults are not read. */
type Family = { kind: DeviceKind; now?: { path: string; key: string; many: boolean }; alarms?: { method: 'GET' | 'POST'; path: string; key: string }; working: readonly number[] };
const many = (path: string, key: string) => ({ path: '/v1/device/' + path, key, many: true });
const FAMILIES: Record<string, Family> = {
  1: { kind: 'INVERTER', now: many('inverter/invs_data', 'inverters'), alarms: { method: 'GET', path: '/v1/device/inverter/alarm', key: 'device_sn' }, working: [1] },
  // Off-grid units such as SPF. Growatt calls them storage machines.
  2: { kind: 'INVERTER', now: { path: '/v1/device/storage/storage_last_data', key: 'storage_sn', many: false }, alarms: { method: 'POST', path: '/v1/device/storage/alarm_data', key: 'storage_sn' }, working: [0, 1, 2] },
  4: { kind: 'INVERTER', now: many('max/maxs_data', 'maxs'), alarms: { method: 'POST', path: '/v1/device/max/alarm_data', key: 'max_sn' }, working: [1] },
  5: { kind: 'INVERTER', now: many('mix/mixs_data', 'mixs'), alarms: { method: 'POST', path: '/v1/device/mix/alarm_data', key: 'mix_sn' }, working: [5, 6, 7, 8] },
  6: { kind: 'INVERTER', now: many('spa/spas_data', 'spas'), alarms: { method: 'POST', path: '/v1/device/spa/alarm_data', key: 'spa_sn' }, working: [5, 6, 7, 8] },
  7: { kind: 'INVERTER', now: many('tlx/tlxs_data', 'tlxs'), alarms: { method: 'POST', path: '/v1/device/tlx/alarm_data', key: 'tlx_sn' }, working: [1] },
  8: { kind: 'INVERTER', working: [] }, 9: { kind: 'INVERTER', working: [] }, 10: { kind: 'OTHER', working: [] },
};

type Call = { method: 'GET' | 'POST'; path: string; values: Record<string, string> };
/** Growatt answers a refusal as a normal reply with a code inside. */
async function call(reader: EquipmentReader, credentials: EquipmentCredentials, { method, path, values }: Call): Promise<{ code: string; answer: Row }> {
  const answer = await reader.read({ method, origin: ORIGINS[credentials.region] ?? ORIGINS.world, path, headers: { token: credentials.token }, ...(method === 'GET' ? { query: values } : { form: values }) });
  const code = object(answer) ? word(answer.error_code) : '';
  if (!code) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
  if (code === '10012') throw new EquipmentConnectionError('EQUIPMENT_RATE_LIMITED', 5 * 60_000);
  return { code, answer: answer as Row };
}
const failed = (code: string) => new EquipmentConnectionError(code === '10011' ? 'EQUIPMENT_ACCESS_DENIED' : 'EQUIPMENT_UNAVAILABLE');

async function all(reader: EquipmentReader, credentials: EquipmentCredentials, request: Call, list: string, pages = MAX_PAGES): Promise<Row[]> {
  const found: Row[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const { code, answer } = await call(reader, credentials, { ...request, values: { ...request.values, page: String(page), perpage: String(PER_PAGE) } });
    if (code !== '0') throw failed(code);
    const count = Number(answer.data?.count ?? NaN), items = rows(answer.data?.[list]);
    // In May 2026 Growatt answered "1 unit" with an empty list for a while. That is a fault of theirs, not an empty site.
    if (!Number.isFinite(count) || (page === 1 && count > 0 && !items.length)) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
    found.push(...items);
    if (!items.length || found.length >= count) break;
  }
  return found;
}

const familyOf = (device: Pick<EquipmentDevice, 'externalId'>) => device.externalId.split(':')[0];
const serialOf = (device: Pick<EquipmentDevice, 'externalId'>) => device.externalId.slice(device.externalId.indexOf(':') + 1);
/** Growatt's own clock text, read as if it were UTC. The difference to real time is worked out per unit. */
const clock = (value: unknown) => {
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)/.exec(word(value));
  const at = m ? Date.parse(m[1] + 'T' + m[2] + 'Z') : NaN;
  return Number.isFinite(at) ? at : null;
};

function reading(device: EquipmentDevice, family: Family, data: Row): EquipmentReading {
  const shown = clock(data.time), exact = Number((object(data.calendar) ? data.calendar : object(data.timeCalendar) ? data.timeCalendar : {}).timeInMillis);
  const at = Number.isFinite(exact) && exact > 0 ? exact : null;
  const status = word(data.status) === '' ? NaN : Number(data.status), named = word(data.statusText).toLowerCase();
  // -1 and 0 both mean none.
  const on = (...codes: unknown[]) => codes.some(c => Number(c) > 0);
  const code = on(data.faultType, data.faultCode, data.errorCode), unclear = ['4', '5', '7'].includes(familyOf(device));
  // Growatt's own pages disagree: 2 is "fault" on one and "standby" on another, and its MAX example has no status at all.
  // Then a fault code decides. Making power with no code is the only other proof that a unit works.
  const fault = status === 3 || /\bfault\b/.test(named) || (code && (Number.isNaN(status) || (unclear && status === 2)));
  const producing = (Number.isNaN(status) || (unclear && status !== 0 && status !== 4)) && Number(data.pac) > 0 && !code;
  const working = family.working.includes(status) || producing;
  const state = fault ? 'FAULT' : working ? (code || on(data.warnCode) ? 'WARNING' : 'WORKING') : status === 0 || /waiting|standby/.test(named) ? 'IDLE' : 'UNKNOWN';
  return { deviceExternalId: device.externalId, state, reportedAt: at ? new Date(at).toISOString() : null, clockAheadMs: at && shown !== null ? Math.round((shown - at) / 900_000) * 900_000 : null,
    powerWatts: amount(data.pac, data.outPutPower), batteryPercent: familyOf(device) === '2' ? amount(data.capacity) : amount(data.soc), energyTodayKwh: amount(data.powerToday || undefined, data.eacToday, data.epvToday) };
}

/**
 * Growatt limits how often each address may be called. When it asks us to stop part-way, the units already read count and
 * the rest stay unknown. The starting point moves with time, so the same units are not left out every time.
 */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const start = items.length ? Math.floor(Date.now() / (15 * 60_000)) % items.length : 0;
  let done = 0;
  for (let i = 0; i < items.length; i += 1) {
    try { await work(items[(start + i) % items.length]); done += 1; }
    catch (error) {
      if (done && error instanceof EquipmentConnectionError && error.code === 'EQUIPMENT_RATE_LIMITED') return;
      throw error;
    }
  }
}

function severityOf(title: string, state: EquipmentReading['state']): FaultSeverity {
  // The utility being off is worth knowing and is not something a technician can repair.
  if (faultMeaning(title) === 'GRID_LOST') return 'INFO';
  return state === 'WARNING' ? 'MEDIUM' : 'HIGH';
}

export const growattAdapter: EquipmentAdapter = {
  providerKey: 'GROWATT',
  manufacturer: 'Growatt',
  origins: Object.values(ORIGINS),
  // The settings addresses (tlxSet, storageSet, vppRemoteSet and the rest) and everything that adds, changes or deletes stay unreachable.
  allowedReads: [
    { method: 'GET', path: /^\/v1\/(plant\/list|device\/list|device\/inverter\/alarm)$/ },
    { method: 'POST', path: /^\/v1\/device\/(inverter\/invs_data|max\/maxs_data|mix\/mixs_data|spa\/spas_data|tlx\/tlxs_data|storage\/storage_last_data|(storage|max|mix|spa|tlx)\/alarm_data)$/ },
  ],
  minRequestGapMs: 1_000,
  sharedLimit: false,
  monthlyRequestLimit: null,
  // Growatt allows the same request once in five minutes, and its list of plants about ten times a day.
  checkEveryMinutes: 15,
  devicesEveryMinutes: 6 * 60,
  credentialFields: [
    { key: 'region', label: 'Where your Growatt account is', secret: false, options: [
      { value: 'world', label: 'Africa, Europe and most countries' }, { value: 'us', label: 'North America' }, { value: 'cn', label: 'China' }] },
    { key: 'token', label: 'API token', secret: true, help: 'In Growatt OSS or ShineServer, open your account settings and copy the API token.' },
  ],

  async authorize(entered, reader) {
    const region = word(entered.region) || 'world', token = word(entered.token);
    if (!Object.hasOwn(ORIGINS, region) || !/^[A-Za-z0-9_-]{16,200}$/.test(token)) throw new EquipmentConnectionError('EQUIPMENT_DETAILS_INVALID');
    const credentials = { region, token };
    const { code, answer } = await call(reader, credentials, { method: 'GET', path: '/v1/plant/list', values: { page: '1', perpage: '1' } });
    if (code === '10011') throw new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED');
    if (code !== '0') throw failed(code);
    if (!Number.isFinite(Number(answer.data?.count ?? NaN))) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
    // Growatt does not say whose token it is, so the token itself, scrambled, tells one account from another.
    return { credentials, accountId: 'token-' + createHash('sha256').update(region + ':' + token).digest('hex').slice(0, 24), label: 'Growatt account', signInEndsAt: null };
  },

  async listDevices(credentials, reader) {
    const devices: EquipmentDevice[] = [];
    let plants: Row[];
    try { plants = await all(reader, credentials, { method: 'GET', path: '/v1/plant/list', values: {} }, 'plants'); }
    catch (error) { throw error instanceof EquipmentConnectionError && error.code === 'EQUIPMENT_ACCESS_DENIED' ? new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED') : error; }
    let opened = 0, refused: unknown = null;
    for (const plant of plants) {
      const siteId = word(plant.plant_id), siteName = word(plant.name) || null;
      if (!siteId) continue;
      let units: Row[];
      try { units = await all(reader, credentials, { method: 'GET', path: '/v1/device/list', values: { plant_id: siteId } }, 'devices'); opened += 1; }
      catch (error) {
        // One plant this account may not open does not hide the others.
        if (error instanceof EquipmentConnectionError && error.code === 'EQUIPMENT_ACCESS_DENIED') { refused = error; continue; }
        throw error;
      }
      for (const unit of units) {
        const serial = word(unit.device_sn), type = word(unit.type), logger = word(unit.datalogger_sn);
        const family = FAMILIES[type];
        const online = unit.lost === false || word(unit.lost) === '0' ? true : unit.lost === true || word(unit.lost) === '1' ? false : null;
        if (serial && family) devices.push({ externalId: type + ':' + serial, siteId, siteName, manufacturer: word(unit.manufacturer) || 'Growatt', model: word(unit.model) || null, serialNumber: serial,
          // The time in this list has no time zone. The unit's own reading gives the real one.
          kind: family.kind, online, lastReportedAt: null });
        // Meters and sensors carry the same made-up serial everywhere ("AMMETER"), so the logger they hang on is part of who they are.
        else if (serial) devices.push({ externalId: 'part:' + logger + ':' + serial, siteId, siteName, manufacturer: null, model: word(unit.model) || null, serialNumber: null, kind: /meter/i.test(serial) ? 'METER' : 'OTHER', online: null, lastReportedAt: null });
        if (logger) devices.push({ externalId: 'logger:' + logger, siteId, siteName, manufacturer: 'Growatt', model: null, serialNumber: logger, kind: 'GATEWAY', online: null, lastReportedAt: null });
      }
    }
    if (refused && !opened) throw refused;
    return devices;
  },

  async readNow(credentials, devices, reader) {
    const readings: EquipmentReading[] = [], requests: Array<{ family: Family; units: EquipmentDevice[] }> = [];
    for (const [type, family] of Object.entries(FAMILIES)) {
      if (!family.now) continue;
      const units = devices.filter(d => familyOf(d) === type), size = family.now.many ? PER_PAGE : 1;
      for (let i = 0; i < units.length; i += size) requests.push({ family, units: units.slice(i, i + size) });
    }
    let refused = false;
    await each(requests, async ({ family, units }) => {
      const now = family.now!;
      const { code, answer } = await call(reader, credentials, { method: 'POST', path: now.path, values: { [now.key]: units.map(serialOf).join(','), ...(now.many ? { pageNum: '1' } : {}) } });
      // A unit Growatt no longer knows, or knows under another family, is simply not read.
      if (/^1000[2-5]$/.test(code)) return;
      if (code === '10011') { refused = true; return; }
      if (code !== '0') throw failed(code);
      if (!object(answer.data)) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
      for (const unit of units) {
        const serial = serialOf(unit), entry = now.many ? answer.data[serial] : object(answer.data.data) ? answer.data.data : answer.data, data = object(entry?.[serial]) ? entry[serial] : entry;
        if (object(data) && Object.keys(data).length) readings.push(reading(unit, family, data));
      }
    });
    // A token that may read nothing at all has been cancelled in Growatt.
    if (refused && !readings.length) throw new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED');
    return readings;
  },

  async listFaults(credentials, devices, _since, reader, readings = []) {
    const faults: EquipmentFault[] = [], now = Date.now(), byId = new Map(readings.map(r => [r.deviceExternalId, r]));
    // Growatt lists alarms by day, repeats one while it is on, and shows its end as the moment it began. The list alone cannot say
    // what is wrong now, so it is only opened for a unit that itself says something is wrong, or that went silent.
    const asked = devices.flatMap(device => { const r = byId.get(device.externalId); return r && ['FAULT', 'WARNING', 'UNKNOWN'].includes(r.state) && r.reportedAt && now - Date.parse(r.reportedAt) < DAY_MS ? [{ device, r }] : []; });
    await each(asked, async ({ device, r }) => {
      const source = FAMILIES[familyOf(device)].alarms!, reported = Date.parse(r.reportedAt!), ahead = r.clockAheadMs ?? 0;
      let alarms: Array<{ alarm: Row; shown: number }> = [];
      for (const day of r.state === 'UNKNOWN' ? [0] : [0, 1]) {
        const date = new Date(reported + ahead - day * DAY_MS).toISOString().slice(0, 10);
        const listed = await all(reader, credentials, { method: source.method, path: source.path, values: { [source.key]: serialOf(device), date } }, 'alarms', 5).catch(error => {
          // The unit's own word still counts when its alarm list may not be opened.
          if (error instanceof EquipmentConnectionError && error.code === 'EQUIPMENT_ACCESS_DENIED') return [];
          throw error;
        });
        alarms = listed.flatMap(alarm => { const shown = clock(alarm.start_time); return shown === null ? [] : [{ alarm, shown }]; });
        if (alarms.length) break;
      }
      // A silent unit: only what it reported in its last hour could be why. Silence with nothing before it is not a fault.
      const newest = r.state === 'UNKNOWN' ? reported + ahead : Math.max(...alarms.map(a => a.shown));
      const latest = new Map<string, { alarm: Row; shown: number }>();
      for (const a of alarms) {
        if (a.shown < newest - HOUR_MS) continue;
        const key = word(a.alarm.alarm_code) || word(a.alarm.alarm_message);
        if (key && a.shown >= (latest.get(key)?.shown ?? 0)) latest.set(key, a);
      }
      const facts = { powerWatts: r.powerWatts, batteryPercent: r.batteryPercent, energyTodayKwh: r.energyTodayKwh, readingAt: r.reportedAt, endTimeNotGiven: true };
      for (const [key, { alarm, shown }] of latest) {
        const title = word(alarm.alarm_message) || 'Growatt alarm ' + key;
        faults.push({ deviceExternalId: device.externalId, externalId: key.slice(0, 80) + ':' + shown / 1000, code: ('GROWATT-' + key).slice(0, 120), title: title.slice(0, 250), severity: severityOf(title, r.state),
          startedAt: new Date(Math.min(shown - ahead, now)).toISOString(), clearedAt: null, endTimeUnknown: true, repeatsWhileOn: true, details: facts });
      }
      // The unit says it is in fault and Growatt lists no alarm for it. That is still a fault, without a name.
      if (r.state === 'FAULT' && !latest.size) faults.push({ deviceExternalId: device.externalId, externalId: 'state:' + reported / 1000, code: 'GROWATT-FAULT', title: 'The unit reports a fault', severity: 'HIGH',
        startedAt: new Date(Math.min(reported, now)).toISOString(), clearedAt: null, endTimeUnknown: true, repeatsWhileOn: true, unnamed: true, details: facts });
    });
    return faults;
  },
};
