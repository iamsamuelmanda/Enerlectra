import type { SupabaseClient } from '@supabase/supabase-js';
import { startAdaptivePoller } from '../adaptivePoller.js';
import { decryptConnectorCredentials, encryptConnectorCredentials } from '../integrationCredentialVault.js';
import { onWorkSignal, signalWork } from '../workSignal.js';
import { checkedDevices, checkedFaults, EquipmentConnectionError, type EquipmentAdapter, type EquipmentCredentials, type EquipmentDevice, type EquipmentFault, type EquipmentReader, type EquipmentReading } from './contract.js';
import { equipmentReader, requestQueue } from './http.js';
import { sharedReports, sharedUnits, type SharedUnits } from './sameFault.js';

export type EquipmentAdapters = Readonly<Record<string, EquipmentAdapter>>;
export type ClaimedConnection = {
  connection_id: string; organization_id: string; provider_key: string; credential_ciphertext: string; lease_token: string;
  faults_since: string | null; devices_checked_at: string | null; failure_count: number;
};

const DEVICES_EVERY_MINUTES = 60;
/** A reading older than this says nothing about now, unless the unit has reported again since the last look. */
const READING_IS_NOW_MS = 30 * 60_000;
/** Read a little further back than last time: makers' systems publish some faults late. Repeats are recognised. */
const OVERLAP_MS = 6 * 60 * 60_000;
const MONTH_MS = 31 * 24 * 60 * 60_000;
const MAX_BACKOFF_MS = 6 * 60 * 60_000;

export async function saveDevices(db: SupabaseClient, organizationId: string, connectionId: string, devices: readonly EquipmentDevice[]) {
  for (let i = 0; i < devices.length; i += 500) {
    const { error } = await db.rpc('save_equipment_devices', { p_organization_id: organizationId, p_connection_id: connectionId,
      p_devices: devices.slice(i, i + 500).map(d => ({ external_device_id: d.externalId, external_site_id: d.siteId, site_name: d.siteName,
        manufacturer: d.manufacturer, model: d.model, serial_number: d.serialNumber, device_kind: d.kind, online: d.online, last_reported_at: d.lastReportedAt })) });
    if (error) throw new Error('EQUIPMENT_DEVICES_NOT_SAVED');
  }
}

async function savedDevices(db: SupabaseClient, row: ClaimedConnection): Promise<EquipmentDevice[]> {
  const devices: EquipmentDevice[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('equipment_connection_devices')
      .select('external_device_id,external_site_id,site_name,manufacturer,model,serial_number,device_kind,online,last_reported_at')
      .eq('organization_id', row.organization_id).eq('connection_id', row.connection_id).order('external_device_id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_DEVICES_NOT_READ');
    devices.push(...(data ?? []).map((d: any) => ({ externalId: d.external_device_id, siteId: d.external_site_id, siteName: d.site_name, manufacturer: d.manufacturer,
      model: d.model, serialNumber: d.serial_number, kind: d.device_kind, online: d.online, lastReportedAt: d.last_reported_at })));
    if ((data ?? []).length < 1000) return devices;
  }
}

/**
 * A maker that never says when a fault ended reports the same finished faults every time. Those are news only when
 * still recorded as going on, or begun since the last look. One already seen to be over is never reopened by a later one.
 */
async function onlyNews(db: SupabaseClient, row: ClaimedConnection, faults: EquipmentFault[], since: string): Promise<EquipmentFault[]> {
  if (!faults.some(f => f.endTimeUnknown)) return faults;
  const known = new Map<string, { last: number; open: Set<number>; over: Set<number> }>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('monitoring_alerts').select('id,alert_code,details,observed_at,source_last_observed_at,source_cleared_at')
      .eq('organization_id', row.organization_id).eq('source_connection_id', row.connection_id).order('id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_FAULTS_NOT_READ');
    for (const a of (data ?? []) as any[]) {
      const key = a.details?.deviceId + '\n' + a.alert_code, last = Date.parse(a.source_last_observed_at ?? a.observed_at);
      const record = known.get(key) ?? { last, open: new Set(), over: new Set() };
      record.last = Math.max(record.last, last); (a.source_cleared_at ? record.over : record.open).add(last); known.set(key, record);
    }
    if ((data ?? []).length < 1000) break;
  }
  // A fault first reported by another connection to the same unit is kept on that record.
  for (const report of await sharedReports(db, row.organization_id, row.connection_id)) {
    const key = report.deviceId + '\n' + report.code, last = Date.parse(report.startedAt);
    const record = known.get(key) ?? { last, open: new Set(), over: new Set() };
    record.last = Math.max(record.last, last); (report.clearedAt ? record.over : record.open).add(last); known.set(key, record);
  }
  const ids = new Map<string, string>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('equipment_connection_devices').select('id,external_device_id')
      .eq('organization_id', row.organization_id).eq('connection_id', row.connection_id).order('id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_DEVICES_NOT_READ');
    for (const d of (data ?? []) as any[]) ids.set(d.external_device_id, d.id);
    if ((data ?? []).length < 1000) break;
  }
  return faults.filter(f => {
    if (!f.endTimeUnknown) return true;
    const record = known.get(ids.get(f.deviceExternalId) + '\n' + f.code), at = Date.parse(f.startedAt);
    if (f.unnamed && [...known].some(([key, r]) => r.open.size && key.startsWith(ids.get(f.deviceExternalId) + '\n'))) return false;
    if (f.repeatsWhileOn && !f.clearedAt && record?.open.size) return false;
    if (f.clearedAt) return record?.open.has(at) || (at >= Date.parse(since) && at > (record?.last ?? 0));
    return !record || (at >= record.last && !record.over.has(at));
  });
}

/** A reading only counts when it is recent, or newer than the one before it. The maker's clock may be off; a new reading is still new. */
export function currentReadings(readings: readonly EquipmentReading[], before: ReadonlyMap<string, string | null>, now: number): EquipmentReading[] {
  return readings.map(r => {
    const at = r.reportedAt ? Date.parse(r.reportedAt) : NaN, last = Date.parse(before.get(r.deviceExternalId) ?? '');
    const current = at <= now + 5 * 60_000 && (now - at <= READING_IS_NOW_MS || at > last);
    return current ? r : { ...r, state: 'UNKNOWN' as const, reportedAt: at <= now + 5 * 60_000 ? r.reportedAt : null };
  });
}

/** Keep how fresh each unit is, without changing when it was last seen in the maker's own list. */
async function saveFreshness(db: SupabaseClient, row: ClaimedConnection, devices: readonly EquipmentDevice[], readings: readonly EquipmentReading[]) {
  const at = new Map(readings.filter(r => r.reportedAt).map(r => [r.deviceExternalId, r]));
  for (const device of devices) {
    const reading = at.get(device.externalId);
    if (!reading || Date.parse(reading.reportedAt!) <= Date.parse(device.lastReportedAt ?? '')) continue;
    const { error } = await db.from('equipment_connection_devices').update({ last_reported_at: reading.reportedAt, ...(reading.state === 'UNKNOWN' ? {} : { online: true }) })
      .eq('organization_id', row.organization_id).eq('connection_id', row.connection_id).eq('external_device_id', device.externalId);
    if (error) throw new Error('EQUIPMENT_DEVICES_NOT_SAVED');
  }
}

/** Faults still recorded as on, for units that now say they are working. The unit's own word is the only thing that ends them. */
async function endedFaults(db: SupabaseClient, row: ClaimedConnection, readings: readonly EquipmentReading[], units: SharedUnits, now: number): Promise<EquipmentFault[]> {
  const working = new Map(readings.filter(r => r.state === 'WORKING').flatMap(r => { const id = units.deviceIds.get(r.deviceExternalId); return id ? [[id, r.deviceExternalId] as const] : []; }));
  if (!working.size) return [];
  const ended: EquipmentFault[] = [];
  const add = (deviceId: string, a: { externalId: string; code: string; title: string; severity: any; last: string }) => {
    const deviceExternalId = working.get(deviceId);
    if (deviceExternalId) ended.push({ deviceExternalId, externalId: a.externalId, code: a.code, title: a.title, severity: a.severity, startedAt: a.last, clearedAt: new Date(Math.max(now, Date.parse(a.last))).toISOString() });
  };
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('monitoring_alerts').select('source_event_id,alert_code,title,severity,details,observed_at,source_last_observed_at')
      .eq('organization_id', row.organization_id).eq('source_connection_id', row.connection_id).is('source_cleared_at', null).order('id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_FAULTS_NOT_READ');
    for (const a of (data ?? []) as any[]) add(a.details?.deviceId, { externalId: a.source_event_id, code: a.alert_code, title: a.title, severity: a.severity, last: a.source_last_observed_at ?? a.observed_at });
    if ((data ?? []).length < 1000) break;
  }
  for (const r of await sharedReports(db, row.organization_id, row.connection_id)) if (!r.clearedAt) add(r.deviceId, { externalId: r.eventId, code: r.code, title: r.title, severity: r.severity, last: r.startedAt });
  return ended;
}

const errorCode = (error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{2,79}$/.test(message) ? message : 'EQUIPMENT_CHECK_FAILED';
};

/** Check one account: its devices when the list is old, then its faults, then close the turn whatever happened. */
export async function checkConnection(db: SupabaseClient, row: ClaimedConnection, adapter: EquipmentAdapter, options: {
  reader?: EquipmentReader; now?: () => number;
} = {}) {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const source = options.reader ?? equipmentReader(adapter, { queue: requestQueue(adapter) });
  let requests = 0;
  const reader: EquipmentReader = { read: input => { requests += 1; return source.read(input); } };
  let ciphertext = row.credential_ciphertext, devicesChecked = false, created = 0, changed = 0, failure: unknown = null;
  try {
    let credentials = decryptConnectorCredentials(ciphertext) as EquipmentCredentials;
    const renewed = await adapter.refresh?.(credentials, reader, startedAt);
    if (renewed) {
      const next = encryptConnectorCredentials(renewed);
      // Someone may have signed in again meanwhile; never put an older sign-in back over a newer one.
      const { data, error } = await db.from('integration_connections').update({ credential_ciphertext: next })
        .eq('organization_id', row.organization_id).eq('id', row.connection_id).eq('credential_ciphertext', ciphertext).select('id').maybeSingle();
      if (error || !data) throw new Error('EQUIPMENT_SIGN_IN_CHANGED');
      ciphertext = next; credentials = renewed;
    }
    let devices: EquipmentDevice[];
    const before = adapter.readNow ? new Map((await savedDevices(db, row)).map(d => [d.externalId, d.lastReportedAt])) : null;
    if (!row.devices_checked_at || startedAt - Date.parse(row.devices_checked_at) >= (adapter.devicesEveryMinutes ?? DEVICES_EVERY_MINUTES) * 60_000) {
      try {
        devices = checkedDevices(await adapter.listDevices(credentials, reader));
        await saveDevices(db, row.organization_id, row.connection_id, devices);
        devicesChecked = true;
      } catch (error) {
        // The list can wait; the faults of equipment already known cannot.
        if (!row.devices_checked_at || !(error instanceof EquipmentConnectionError) || error.code !== 'EQUIPMENT_RATE_LIMITED') throw error;
        devices = await savedDevices(db, row);
      }
    } else devices = await savedDevices(db, row);

    let readings: EquipmentReading[] | undefined;
    if (adapter.readNow && devices.length) {
      readings = currentReadings(await adapter.readNow(credentials, devices, reader), before!, now());
      await saveFreshness(db, row, devices.map(d => ({ ...d, lastReportedAt: before!.get(d.externalId) ?? d.lastReportedAt })), readings);
    }

    const first = !row.faults_since;
    const since = new Date(first ? startedAt - 30 * 24 * 60 * 60_000 : Date.parse(row.faults_since!) - OVERLAP_MS).toISOString();
    const seen = devices.length ? checkedFaults(await adapter.listFaults(credentials, devices, since, reader, readings), new Set(devices.map(d => d.externalId)), now()) : [];
    const units = devices.length ? await sharedUnits(db, row.organization_id, row.connection_id, adapter.manufacturer) : null;
    const faults = [...(readings && units ? await endedFaults(db, row, readings, units, now()) : []), ...await onlyNews(db, row, seen, since)];
    for (const fault of faults) {
      // A newly connected account brings in what is wrong now, not a month of faults already over.
      if (first && fault.clearedAt) continue;
      // The same trouble already reported by another connection to this unit stays one record, with both sources on it.
      const result = await units!.once(fault, async () => {
        const { data, error } = await db.rpc('record_connected_fault', { p_organization_id: row.organization_id, p_connection_id: row.connection_id,
          p_external_device_id: fault.deviceExternalId, p_source_event_id: fault.externalId, p_code: fault.code, p_title: fault.title, p_severity: fault.severity,
          p_observed_at: fault.startedAt, p_cleared_at: fault.clearedAt, p_details: fault.details ?? {} });
        if (error) throw new Error('EQUIPMENT_FAULT_NOT_SAVED');
        return data as { created?: boolean; changed?: boolean } | null;
      });
      if (result === 'KNOWN') continue;
      if (result === 'CHANGED') changed += 1; else if (result?.created) created += 1; else if (result?.changed) changed += 1;
    }
  } catch (error) { failure = error; }

  const code = failure ? errorCode(failure) : null;
  const known = failure instanceof EquipmentConnectionError ? failure : null;
  // A large account needs more requests per check, so it is checked less often rather than running out for the month.
  const every = Math.max(adapter.checkEveryMinutes * 60_000,
    adapter.monthlyRequestLimit ? Math.ceil(requests * MONTH_MS / (adapter.monthlyRequestLimit * 0.7)) : 0);
  const backoff = Math.min(adapter.checkEveryMinutes * 60_000 * 2 ** Math.min(row.failure_count, 6), MAX_BACKOFF_MS);
  const next = new Date(now() + (failure ? Math.max(backoff, every, known?.retryAfterMs ?? 0) : every)).toISOString();
  const { data: closed, error: closeError } = await db.rpc('finish_equipment_check', { p_connection_id: row.connection_id, p_lease_token: row.lease_token,
    p_credential_used: ciphertext, p_error_code: code, p_next_check_at: next, p_faults_since: failure ? null : new Date(startedAt).toISOString(),
    p_devices_checked: devicesChecked, p_sign_in_ended: known?.code === 'EQUIPMENT_SIGN_IN_REFUSED' });
  if (closeError) throw new Error('EQUIPMENT_CHECK_NOT_CLOSED');
  if (created || changed) signalWork('equipment-faults');
  return { code, created, changed, closed: closed === true };
}

export async function checkDueConnections(db: SupabaseClient, adapters: EquipmentAdapters, options: { limit?: number; onError?: (error: unknown) => void } = {}) {
  const { data, error } = await db.rpc('claim_equipment_connections', { p_provider_keys: Object.keys(adapters), p_limit: options.limit ?? 3, p_lease_seconds: 900 });
  if (error) throw new Error('EQUIPMENT_CHECKS_NOT_CLAIMED');
  const rows = (data ?? []) as ClaimedConnection[];
  // Different accounts have their own limits, so they can run side by side; one failing does not touch the others.
  await Promise.all(rows.map(async row => {
    try {
      const result = await checkConnection(db, row, adapters[row.provider_key]);
      if (result.code) console.warn('[equipment] account check did not finish', { provider: row.provider_key, code: result.code });
    } catch (failure) { options.onError?.(failure); }
  }));
  return rows.length;
}

export function startEquipmentChecker(db: SupabaseClient, adapters: EquipmentAdapters, options: { onError?: (error: unknown) => void } = {}) {
  const poller = startAdaptivePoller({ activeMs: 60_000, idleMaxMs: 5 * 60_000, onError: options.onError, run: () => checkDueConnections(db, adapters, options) });
  // A new sign-in is checked at once instead of waiting for the next look.
  const forget = onWorkSignal(reason => { if (reason === 'equipment-sign-in') poller.wake(); });
  return () => { forget(); return poller.stop(); };
}
