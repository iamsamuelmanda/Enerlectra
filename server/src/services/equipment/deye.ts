import { createHash } from 'node:crypto';
import { EquipmentConnectionError, isoFromSeconds, type DeviceKind, type EquipmentAdapter, type EquipmentCredentials, type EquipmentDevice, type EquipmentFault, type EquipmentReader, type FaultSeverity } from './contract.js';

/**
 * DeyeCloud, through Deye's published API: https://developer.deyecloud.com
 * Each business uses the app ID and secret from its own Deye developer account. The password and the secret
 * are used once to get a 60-day token and are never stored; the business signs in again when it ends.
 */
const REGIONS: Record<string, string> = { eu1: 'https://eu1-developer.deyecloud.com', us1: 'https://us1-developer.deyecloud.com', india: 'https://india-developer.deyecloud.com' };
const SUCCESS = '1000000';
const TOKEN_ENDED = new Set(['2101017', '2101018', '2101019', '2101020']);
const NOT_ALLOWED = '2101027';
const STATIONS_PER_PAGE = 50;
const ALERTS_PER_PAGE = 200;
const MAX_PAGES = 200;
const LONG_FAULT_MS = 30 * 24 * 60 * 60_000;
type Row = Record<string, any>;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : [];
const word = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';

/** Deye answers a refusal as a normal reply with a code inside. */
async function post(reader: EquipmentReader, region: string, path: string, body: unknown, token?: string, query?: Record<string, string>): Promise<Row> {
  const origin = REGIONS[region];
  if (!origin) throw new EquipmentConnectionError('EQUIPMENT_DETAILS_INVALID');
  const answer = await reader.read({ method: 'POST', origin, path: '/v1.0' + path, query, body, headers: token ? { authorization: 'Bearer ' + token } : {} }) as Row;
  if (answer?.success === true && word(answer.code) === SUCCESS) return answer;
  const code = word(answer?.code);
  if (!token || TOKEN_ENDED.has(code)) throw new EquipmentConnectionError('EQUIPMENT_SIGN_IN_REFUSED');
  if (code === NOT_ALLOWED) throw new EquipmentConnectionError('EQUIPMENT_ACCESS_DENIED');
  throw new EquipmentConnectionError('EQUIPMENT_UNAVAILABLE');
}

const KINDS: Record<string, DeviceKind> = {
  INVERTER: 'INVERTER', MICRO_INVERTER: 'INVERTER', TYPE_OFF_GRID_INVERTER: 'INVERTER', PCS: 'INVERTER', MICRO_STORAGE_IN_ONE: 'INVERTER',
  BATTERY: 'BATTERY', METER: 'METER', SMART_METER: 'METER', COLLECTOR: 'GATEWAY', DTU: 'GATEWAY',
};
/** The only product ids Deye's guide names. */
const MODELS: Record<string, string> = { '0_5412_1': 'Three-phase high-voltage hybrid', '0_5411_1': 'Three-phase low-voltage hybrid', '0_5407_1': 'Single-phase hybrid' };

function severityOf(alert: Row): FaultSeverity {
  const level = Number(alert.level), impact = Number(alert.impact);
  if (level === 2) return impact === 2 || impact === 3 ? 'CRITICAL' : 'HIGH';
  return level === 0 ? 'INFO' : 'MEDIUM';
}
const tokenOf = (answer: Row) => word(answer.accessToken).replace(/^bearer\s+/i, '');

export const deyeAdapter: EquipmentAdapter = {
  providerKey: 'DEYE_CLOUD',
  manufacturer: 'Deye',
  origins: Object.values(REGIONS),
  // Deye's reads are POST requests. Everything under /order, /strategy, /config and /create stays unreachable.
  allowedReads: [{ method: 'POST', path: /^\/v1\.0\/(account\/(token|info)|station\/(listWithDevice|alertList))$/ }],
  // Published limits: about 60 requests a minute and 100,000 a month for one account.
  minRequestGapMs: 1100,
  sharedLimit: false,
  monthlyRequestLimit: 100_000,
  checkEveryMinutes: 15,
  credentialFields: [
    { key: 'region', label: 'Where your DeyeCloud account was opened', secret: false, options: [{ value: 'eu1', label: 'Africa, Europe, Middle East or Asia' }, { value: 'us1', label: 'The Americas' }, { value: 'india', label: 'India' }] },
    { key: 'appId', label: 'App ID', secret: false, help: 'From developer.deyecloud.com: sign in with your DeyeCloud account and create an application.' },
    { key: 'appSecret', label: 'App secret', secret: true },
    { key: 'account', label: 'DeyeCloud email or username', secret: false },
    { key: 'password', label: 'DeyeCloud password', secret: true, help: 'Used once to sign in. Enerlectra does not keep it.' },
    { key: 'company', label: 'Company name in DeyeCloud', secret: false, optional: true, help: 'Only if your account belongs to more than one company.' },
  ],

  async authorize(entered, reader) {
    const region = word(entered.region) || 'eu1', appId = word(entered.appId), appSecret = word(entered.appSecret), account = word(entered.account);
    const password = typeof entered.password === 'string' ? entered.password : '';
    if (!REGIONS[region] || !/^\d{6,40}$/.test(appId) || !appSecret || !account || !password) throw new EquipmentConnectionError('EQUIPMENT_DETAILS_INVALID');
    const signIn = { appSecret, ...(account.includes('@') ? { email: account } : { username: account }), password: createHash('sha256').update(password, 'utf8').digest('hex') };
    let answer = await post(reader, region, '/account/token', signIn, undefined, { appId });
    const companies = rows((await post(reader, region, '/account/info', {}, tokenOf(answer))).orgInfoList).filter(c => c.companyId);
    const wanted = word(entered.company).toLowerCase();
    // An installer's systems belong to its company, so the token must be for the company, not the person.
    const company = wanted ? companies.find(c => word(c.companyName).toLowerCase() === wanted) : companies.length === 1 ? companies[0] : undefined;
    if (!company && (wanted || companies.length > 1)) throw new EquipmentConnectionError('EQUIPMENT_COMPANY_NEEDED');
    if (company) answer = await post(reader, region, '/account/token', { ...signIn, companyId: company.companyId }, undefined, { appId });
    const token = tokenOf(answer), seconds = Number(answer.expiresIn);
    if (!token) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
    await post(reader, region, '/station/listWithDevice', { page: 1, size: 1 }, token);
    return { credentials: { region, token }, accountId: region + ':' + (company ? 'company-' + word(company.companyId) : 'person-' + (word(answer.uid) || createHash('sha256').update(account.toLowerCase()).digest('hex').slice(0, 24))), label: word(company?.companyName) || 'DeyeCloud',
      signInEndsAt: Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null };
  },

  async listDevices(credentials, reader) {
    const devices: EquipmentDevice[] = [];
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = await post(reader, credentials.region, '/station/listWithDevice', { page, size: STATIONS_PER_PAGE }, credentials.token);
      const stations = rows(answer.stationList);
      for (const station of stations) for (const device of rows(station.deviceListItems)) {
        const serial = word(device.deviceSn), type = word(device.deviceType), kind = KINDS[type] ?? 'OTHER';
        if (!serial) continue;
        const status = device.connectStatus === undefined || device.connectStatus === null ? NaN : Number(device.connectStatus);
        devices.push({
          externalId: serial, siteId: word(station.id) || null, siteName: word(station.name) || null,
          // Batteries and meters beside a Deye inverter are often another maker's, and Deye does not say.
          manufacturer: kind === 'INVERTER' || kind === 'GATEWAY' ? 'Deye' : null,
          model: MODELS[word(device.productId)] ?? null, serialNumber: serial, kind,
          online: status === 0 ? false : status === 1 || status === 2 ? true : null, lastReportedAt: isoFromSeconds(device.collectionTime),
        });
      }
      seen += stations.length;
      if (stations.length < STATIONS_PER_PAGE || seen >= Number(answer.stationTotal)) break;
    }
    return devices;
  },

  async listFaults(credentials, devices, since, reader) {
    const from = Date.parse(since), faults: EquipmentFault[] = [];
    const startTimestamp = Math.floor((from - LONG_FAULT_MS) / 1000), endTimestamp = Math.floor(Date.now() / 1000);
    for (const site of new Set(devices.map(d => d.siteId).filter(Boolean))) {
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const answer = await post(reader, credentials.region, '/station/alertList', { stationId: Number(site), startTimestamp, endTimestamp, page, size: ALERTS_PER_PAGE }, credentials.token);
        const alerts = rows(answer.stationAlertItems);
        for (const alert of alerts) {
          const startedAt = isoFromSeconds(alert.alertStartTime), open = Number(alert.status) === 1;
          if (!startedAt || !word(alert.alertId)) continue;
          const ended = open ? null : isoFromSeconds(alert.alertEndTime);
          // Closed without a time: say only what is known, that it had ended, and keep the note with it.
          const clearedAt = open ? null : ended ?? startedAt;
          if (!open && ended && Math.max(Date.parse(startedAt), Date.parse(ended)) < from) continue;
          const name = word(alert.alertName) || 'Alarm', code = [word(alert.protocolName), word(alert.alertCode)].filter(Boolean).join('-') || name;
          faults.push({ deviceExternalId: word(alert.deviceSn), externalId: word(alert.alertId), code: 'DEYE-' + code, title: name.replaceAll('_', ' '), severity: severityOf(alert),
            startedAt, clearedAt, details: { affects: ({ 1: 'Production', 2: 'Safety', 3: 'Production and safety' } as Record<number, string>)[Number(alert.impact)] ?? null, ...(open || ended ? {} : { endTimeNotGiven: true }) } });
        }
        if (alerts.length < ALERTS_PER_PAGE || page * ALERTS_PER_PAGE >= Number(answer.total)) break;
      }
    }
    return faults;
  },
};
