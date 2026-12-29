import { EquipmentConnectionError, isoFromSeconds, type DeviceKind, type EquipmentAdapter, type EquipmentCredentials, type EquipmentDevice, type EquipmentFault, type EquipmentReader, type FaultSeverity } from './contract.js';

/**
 * Victron VRM, through Victron's published API: https://vrm-api-docs.victronenergy.com
 * Uses an access token the business makes in its own VRM account and can delete there at any time.
 */
const ORIGIN = 'https://vrmapi.victronenergy.com';
const PAGE = 200;
const MAX_PAGES = 5;
const LONG_FAULT_MS = 30 * 24 * 60 * 60_000;
type Row = Record<string, any>;
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(v => v && typeof v === 'object') : [];
const word = (value: unknown) => typeof value === 'string' ? value.trim() : '';

async function read(reader: EquipmentReader, credentials: EquipmentCredentials, path: string, query?: Record<string, string>): Promise<Row> {
  const answer = await reader.read({ method: 'GET', origin: ORIGIN, path: '/v2' + path, query, headers: { 'x-authorization': 'Token ' + credentials.token } }) as Row;
  // Victron answers "nothing found" as an unsuccessful request.
  if (answer?.success !== true && answer?.error_code !== 'no_results_found') throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
  return answer;
}

/** Tanks, thermometers and switches are not equipment anyone installs under warranty; their alarms go to the gateway. */
const SENSORS = /^(tank|temperature sensor|expansion io|gps|weather)/i;
function kindOf(name: string): DeviceKind {
  if (/^gateway/i.test(name)) return 'GATEWAY';
  if (/ve\.bus|inverter|multi|quattro/i.test(name)) return 'INVERTER';
  if (/solar charger|mppt/i.test(name)) return 'SOLAR_CHARGER';
  if (/battery/i.test(name)) return 'BATTERY';
  if (/meter/i.test(name)) return 'METER';
  return 'OTHER';
}
/** Alarms name a device by its type and instance, not by a serial number, so that is its id. */
const deviceId = (site: unknown, name: string, instance: unknown) => site + ':' + name.toLowerCase().replace(/\s+/g, '-') + ':' + (Number.isInteger(instance) ? instance : 0);
const gatewayId = (site: unknown) => deviceId(site, 'gateway', 0);

function severityOf(alarm: Row): FaultSeverity {
  const level = word(alarm.nameEnum);
  if (/warning/i.test(level)) return 'MEDIUM';
  if (/alarm|error|fault|fail/i.test(level) || /error|fault|grid lost|overload|short/i.test(word(alarm.description))) return 'HIGH';
  return 'MEDIUM';
}

export const victronAdapter: EquipmentAdapter = {
  providerKey: 'VICTRON_VRM',
  manufacturer: 'Victron Energy',
  origins: [ORIGIN],
  allowedReads: [
    { method: 'GET', path: /^\/v2\/users\/me$/ },
    { method: 'GET', path: /^\/v2\/users\/\d+\/installations$/ },
    { method: 'GET', path: /^\/v2\/installations\/\d+\/(system-overview|alarm-log)$/ },
  ],
  // Published limit: about three requests a second.
  minRequestGapMs: 400,
  sharedLimit: true,
  monthlyRequestLimit: null,
  checkEveryMinutes: 15,
  credentialFields: [{ key: 'token', label: 'Access token', secret: true, help: 'In VRM, open Preferences, then Integrations, then Access tokens. Add one for Enerlectra and copy it.' }],

  async authorize(entered, reader) {
    const token = word(entered.token);
    if (token.length < 20 || token.length > 2000 || /\s/.test(token)) throw new EquipmentConnectionError('EQUIPMENT_DETAILS_INVALID');
    const user = (await read(reader, { token }, '/users/me')).user as Row | undefined;
    if (!Number.isInteger(user?.id)) throw new EquipmentConnectionError('EQUIPMENT_ANSWER_UNREADABLE');
    // A token can be limited to parts of an account. Prove it can see systems before saying it is connected.
    await read(reader, { token }, '/users/' + user!.id + '/installations');
    return { credentials: { token, userId: String(user!.id) }, accountId: String(user!.id), label: word(user!.name) || 'Victron VRM', signInEndsAt: null };
  },

  async listDevices(credentials, reader) {
    const sites = rows((await read(reader, credentials, '/users/' + credentials.userId + '/installations')).records);
    const devices: EquipmentDevice[] = [];
    let refused = 0;
    for (const site of sites) {
      if (!Number.isInteger(site.idSite)) continue;
      let overview: Row;
      try { overview = await read(reader, credentials, '/installations/' + site.idSite + '/system-overview'); }
      catch (error) {
        // One system this person may not open must not hide the others.
        if (error instanceof EquipmentConnectionError && error.code === 'EQUIPMENT_ACCESS_DENIED') { refused += 1; continue; }
        throw error;
      }
      for (const device of rows(overview.records?.devices)) {
        const name = word(device.name);
        if (!name || SENSORS.test(name)) continue;
        const kind = kindOf(name);
        // Product codes starting b0 are other makers' batteries that Victron only reads.
        const otherMaker = /^b0/i.test(word(device.productCode));
        devices.push({
          externalId: kind === 'GATEWAY' ? gatewayId(site.idSite) : deviceId(site.idSite, name, device.instance),
          siteId: String(site.idSite), siteName: word(site.name) || null,
          manufacturer: otherMaker ? null : 'Victron Energy', model: word(device.productName) || null,
          serialNumber: word(device.machineSerialNumber) || word(device.serialNumber) || null, kind,
          online: null, lastReportedAt: isoFromSeconds(device.lastConnection),
        });
      }
    }
    if (refused && refused === sites.length) throw new EquipmentConnectionError('EQUIPMENT_ACCESS_DENIED');
    return devices;
  },

  async listFaults(credentials, devices, since, reader) {
    const known = new Set(devices.map(d => d.externalId));
    const from = Date.parse(since);
    const faults: EquipmentFault[] = [];
    for (const site of new Set(devices.map(d => d.siteId).filter(Boolean))) {
      // The log lists active alarms first, then the newest. Read back far enough to see long alarms that have just ended.
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const alarms = rows((await read(reader, credentials, '/installations/' + site + '/alarm-log', { page: String(page), count: String(PAGE) })).records);
        for (const alarm of alarms) {
          const startedAt = isoFromSeconds(alarm.started), clearedAt = alarm.isActive === 1 ? null : isoFromSeconds(alarm.cleared);
          if (!startedAt || !alarm.idAlarm) continue;
          if (alarm.isActive !== 1 && Math.max(Date.parse(startedAt), clearedAt ? Date.parse(clearedAt) : 0) < from) continue;
          const own = deviceId(site, word(alarm.device), alarm.instance);
          const description = word(alarm.description) || 'Alarm', level = word(alarm.nameEnum);
          faults.push({
            deviceExternalId: known.has(own) ? own : gatewayId(site), externalId: String(alarm.idAlarm),
            code: 'VICTRON-' + (alarm.idDataAttribute ?? 'UNKNOWN'),
            title: description + (level && !/^(alarm|warning|not available)$/i.test(level) ? ': ' + level : ''),
            severity: severityOf(alarm), startedAt, clearedAt,
            details: { reportedBy: word(alarm.customName) || word(alarm.device) || null, reportedSerialNumber: word(alarm.serialNumber) || null },
          });
        }
        const oldest = alarms.at(-1);
        if (alarms.length < PAGE || (Number(oldest?.started) * 1000 < from - LONG_FAULT_MS && oldest?.isActive !== 1)) break;
      }
    }
    return faults;
  },
};
