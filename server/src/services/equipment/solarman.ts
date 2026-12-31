import { createHash } from 'node:crypto';
import { EquipmentConnectionError, isoFromSeconds, type DeviceKind, type EquipmentAdapter, type EquipmentDevice, type EquipmentFault, type EquipmentReader, type FaultSeverity } from './contract.js';

/**
 * SOLARMAN, through its published OpenAPI (doc.solarmanpv.com). One account can hold many makers' inverters.
 * Each business uses its own app ID and secret, which SOLARMAN issues on request. The password and the secret
 * are used once to get a two-month token and are never stored; the business signs in again when it ends.
 */
const ORIGIN = 'https://globalapi.solarmanpv.com';
const SUCCESS = '1000000';
const SIGN_IN_ENDED = new Set(['2101017', '2101018', '2101019', '2101020', '2101021', '2101025', '2101028']);
const NOT_ALLOWED = new Set(['2101003', '2101009', '2101023', '2101027']);
const TOO_OFTEN = '2101002', ALLOWANCE_USED = '2101010';
const PER_PAGE = 100;
const MAX_PAGES = 200;
const HOUR_MS = 60 * 60_000;
/** SOLARMAN refuses a longer period than 30 days. */
const LONGEST_PERIOD_MS = 29 * 24 * HOUR_MS;
type Row = Record<string, any>;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : [];
const word = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

/** SOLARMAN answers a refusal as a normal reply with a code inside. Some good answers leave `success` out. */
async function post(reader: EquipmentReader, path: string, body: unknown, token?: string, query: Record<string, string> = {}): Promise<Row> {
  const answer = await reader.read({ method: 'POST', origin: ORIGIN, path, query: { ...query, language: 'en' }, body, headers: token ? { authorization: 'Bearer ' + token } : {} }) as Row;
  if (!answer || typeof answer !== 'object') throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
  const code = word(answer.code);
  if (answer.success !== false && (!code || code === SUCCESS)) return answer;
  if (code === TOO_OFTEN) throw new EquipmentConnectionError('EQUIPMENT_RATE_LIMITED', 5 * 60_000);
  if (code === ALLOWANCE_USED) throw new EquipmentConnectionError('EQUIPMENT_RATE_LIMITED', 12 * HOUR_MS);
  if (NOT_ALLOWED.has(code)) throw new EquipmentConnectionError('EQUIPMENT_ACCESS_DENIED');
  if (!token || SIGN_IN_ENDED.has(code)) throw new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED');
  throw new EquipmentConnectionError('EQUIPMENT_UNAVAILABLE');
}

async function all(reader: EquipmentReader, path: string, list: string, body: Row, token: string): Promise<Row[]> {
  const found: Row[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const answer = await post(reader, path, { ...body, page, size: PER_PAGE }, token), items = rows(answer[list]);
    // A good answer always says how many there are. Without that, an empty list could hide a change on their side.
    if (!Array.isArray(answer[list]) && !Number.isFinite(Number(answer.total ?? NaN))) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
    found.push(...items);
    if (!items.length || found.length >= Number(answer.total)) break;
  }
  return found;
}

const KINDS: Record<string, DeviceKind> = { INVERTER: 'INVERTER', MICRO_INVERTER: 'INVERTER', BATTERY: 'BATTERY', METER: 'METER', COLLECTOR: 'GATEWAY', DTU: 'GATEWAY', REPEATER: 'GATEWAY' };
const AFFECTS: Record<number, string> = { 1: 'Production', 2: 'Safety', 3: 'Production and safety' };
function severityOf(alert: Row): FaultSeverity {
  const level = Number(alert.level), influence = Number(alert.influence);
  if (level === 2) return influence === 2 || influence === 3 ? 'CRITICAL' : 'HIGH';
  return level === 0 ? 'INFO' : 'MEDIUM';
}

export const solarmanAdapter: EquipmentAdapter = {
  providerKey: 'SOLARMAN',
  manufacturer: 'SOLARMAN',
  origins: [ORIGIN],
  // SOLARMAN's reads are POST requests. Remote control and everything that creates, changes or deletes stays unreachable.
  allowedReads: [{ method: 'POST', path: /^\/(account\/v1\.0\/(token|info)|station\/v1\.0\/(list|device)|device\/v1\.0\/(alertList|currentData))$/ }],
  // Published limit: 100 requests a minute. The free allowance is 200,000 requests a year.
  minRequestGapMs: 700,
  sharedLimit: false,
  monthlyRequestLimit: 16_000,
  checkEveryMinutes: 15,
  credentialFields: [
    { key: 'appId', label: 'App ID', secret: false, help: 'SOLARMAN gives you an app ID and secret when you ask its support for API access.' },
    { key: 'appSecret', label: 'App secret', secret: true, help: 'Used once to sign in. Enerlectra does not keep it.' },
    { key: 'account', label: 'SOLARMAN email or username', secret: false },
    { key: 'password', label: 'SOLARMAN password', secret: true, help: 'Used once to sign in. Enerlectra does not keep it.' },
    { key: 'company', label: 'Company name in SOLARMAN', secret: false, optional: true, help: 'Only if your account belongs to more than one company.' },
  ],

  async authorize(entered, reader) {
    const appId = word(entered.appId), appSecret = word(entered.appSecret), account = word(entered.account);
    const password = typeof entered.password === 'string' ? entered.password : '';
    if (!/^\d{6,40}$/.test(appId) || !appSecret || !account || !password) throw new EquipmentConnectionError('EQUIPMENT_DETAILS_INVALID');
    const signIn = { appSecret, ...(account.includes('@') ? { email: account } : { username: account }), password: createHash('sha256').update(password, 'utf8').digest('hex') };
    const token = (answer: Row) => {
      const value = word(answer.access_token).replace(/^bearer\s+/i, '');
      if (!value) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
      return value;
    };
    let answer = await post(reader, '/account/v1.0/token', signIn, undefined, { appId });
    const companies = rows((await post(reader, '/account/v1.0/info', {}, token(answer))).orgInfoList).filter(c => c.companyId);
    const wanted = word(entered.company).toLowerCase();
    // An installer's plants belong to its company, so the token must be for the company, not the person.
    const company = wanted ? companies.find(c => word(c.companyName).toLowerCase() === wanted) : companies.length === 1 ? companies[0] : undefined;
    if (!company && (wanted || companies.length > 1)) throw new EquipmentConnectionError('EQUIPMENT_COMPANY_NEEDED');
    if (company) answer = await post(reader, '/account/v1.0/token', { ...signIn, orgId: company.companyId }, undefined, { appId });
    await post(reader, '/station/v1.0/list', { page: 1, size: 1 }, token(answer));
    const seconds = Number(answer.expires_in);
    return { credentials: { token: token(answer) },
      accountId: company ? 'company-' + word(company.companyId) : 'person-' + (word(answer.uid) || createHash('sha256').update(account.toLowerCase()).digest('hex').slice(0, 24)),
      label: word(company?.companyName) || account,
      signInEndsAt: Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null };
  },

  async listDevices(credentials, reader) {
    const devices: EquipmentDevice[] = [];
    for (const station of await all(reader, '/station/v1.0/list', 'stationList', {}, credentials.token)) {
      if (!word(station.id)) continue;
      for (const device of await all(reader, '/station/v1.0/device', 'deviceListItems', { stationId: Number(station.id) }, credentials.token)) {
        const serial = word(device.deviceSn);
        if (!serial) continue;
        devices.push({
          externalId: serial, siteId: word(station.id), siteName: word(station.name) || null,
          // SOLARMAN shows many makers' equipment and does not say whose it is, so nothing is assumed.
          manufacturer: null, model: null, serialNumber: serial, kind: KINDS[word(device.deviceType)] ?? 'OTHER',
          // Its guide numbers connectStatus two different ways, so whether a unit is online is left unsaid.
          online: null, lastReportedAt: isoFromSeconds(device.collectionTime),
        });
      }
    }
    return devices;
  },

  async listFaults(credentials, devices, since, reader) {
    const faults: EquipmentFault[] = [], now = Date.now(), from = Math.max(now - LONGEST_PERIOD_MS, 0);
    for (const device of devices) {
      const alerts = (await all(reader, '/device/v1.0/alertList', 'alertList',
        { deviceSn: device.externalId, startTimestamp: Math.floor(from / 1000), endTimestamp: Math.floor(now / 1000) }, credentials.token))
        .map(alert => ({ alert, startedAt: isoFromSeconds(alert.alertTime) })).filter((a): a is { alert: Row; startedAt: string } => Boolean(a.startedAt));
      if (!alerts.length) continue;
      // SOLARMAN lists when a fault began and never when it ended. Only the unit's own state says whether any is still on:
      // 1 online with nothing wrong, 2 alerting, 3 offline. Read after the list, so a fault raised in between is not missed.
      const state = Number((await post(reader, '/device/v1.0/currentData', { deviceSn: device.externalId }, credentials.token)).deviceState);
      const newest = Math.max(...alerts.map(a => Date.parse(a.startedAt)));
      for (const { alert, startedAt } of alerts) {
        const at = Date.parse(startedAt);
        // While alerting or unreachable, the latest faults may still be on. Which older ones are is not known, so they are left as they were.
        if (state !== 1 && (at < newest - 24 * HOUR_MS || (at < newest && at < Date.parse(since)))) continue;
        const name = word(alert.alertName) || word(alert.addr) || 'Alarm', code = [word(alert.addr), word(alert.code)].filter(Boolean).join('-') || name;
        faults.push({
          deviceExternalId: device.externalId,
          // alertId names the kind of alarm, not one occurrence of it, so the time is part of the id.
          externalId: [word(alert.alertId) || code, at / 1000].join(':'), code: 'SOLARMAN-' + code, title: name, severity: severityOf(alert), startedAt,
          clearedAt: state === 1 ? new Date(Math.max(now, at)).toISOString() : null, endTimeUnknown: true,
          details: { affects: AFFECTS[Number(alert.influence)] ?? null, ...(state === 1 ? { endTimeNotGiven: true } : {}) },
        });
      }
    }
    return faults;
  },
};
