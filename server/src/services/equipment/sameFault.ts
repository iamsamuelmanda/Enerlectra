import type { SupabaseClient } from '@supabase/supabase-js';
import type { EquipmentFault } from './contract.js';

/**
 * One unit can be visible through two connections, such as a Deye inverter in both DeyeCloud and SOLARMAN.
 * Each names the same trouble its own way, so codes are never compared. Two reports are one fault only when they are
 * for the same unit, overlap in time and plainly mean the same thing. When in doubt both are kept: a second record is
 * a nuisance, a hidden fault is a failure.
 */
const MEANINGS: ReadonlyArray<readonly [string, RegExp]> = [
  ['GRID_LOST', /\b(no|lost|loss of|without)\s+(utility|mains|grid|ac connection)\b|\b(utility|mains|grid|ac)\s+(loss|lost|outage|failure|fail)\b/],
  ['GRID_VOLTAGE', /\b(grid|utility|mains|ac)\b.*\bvolt/],
  ['GRID_FREQUENCY', /\b(grid|utility|mains|ac)\b.*\bfreq/],
  ['BATTERY_TEMPERATURE', /\bbat(t|tery)?\b.*\btemp/],
  ['BATTERY_VOLTAGE', /\bbat(t|tery)?\b.*\b(low|under|high|over)?\s*-?volt|\blow battery\b|\bbattery (is )?low\b/],
  ['BATTERY_DISCONNECTED', /\bbat(t|tery)?\b.*\b(open|disconnect|not connected|missing)/],
  ['BATTERY_COMMUNICATION', /\b(bms|battery)\b.*\bcomm/],
  ['OVERLOAD', /\bover\s*-?load/],
  ['OVER_TEMPERATURE', /\bover\s*-?(temp|heat)|\btemperature (too )?high\b|\bhigh temperature\b/],
  ['ISOLATION', /\b(isolation|insulation)\b|\bpv iso/],
  ['EARTH_LEAKAGE', /\b(leakage|residual|gfci|rcd|ground fault|earth fault)\b/],
  ['PV_VOLTAGE', /\bpv\b.*\bvolt/],
  ['FAN', /\bfan\b/],
  ['RELAY', /\brelay\b/],
  ['SHORT_CIRCUIT', /\bshort\s*-?circuit/],
];
export function faultMeaning(title: string): string {
  const plain = title.toLowerCase().replace(/[_/]+/g, ' ').replace(/\s+/g, ' ').trim();
  return MEANINGS.find(([, words]) => words.test(plain))?.[0] ?? plain;
}
/** Over- and under-voltage are opposite problems although both are about voltage. */
const direction = (title: string) => /\b(over|high)/i.test(title) ? 'HIGH' : /\b(under|low)/i.test(title) ? 'LOW' : null;
export function sameMeaning(a: string, b: string): boolean {
  const meaning = faultMeaning(a);
  if (!meaning || meaning !== faultMeaning(b)) return false;
  const x = direction(a), y = direction(b);
  return !x || !y || x === y;
}

const HOUR_MS = 60 * 60_000;
const OPEN = new Set(['OPEN', 'ACKNOWLEDGED', 'INVESTIGATING', 'ESCALATED']);
type Alert = { id: string; title: string; severity: string; status: string; observed_at: string; source_last_observed_at: string | null; source_cleared_at: string | null; details: any; updated_at: string };

/** Whether a report belongs to the trouble already on record. Clocks differ between systems, so a small gap is allowed. */
export function sameTime(alert: Pick<Alert, 'status' | 'observed_at' | 'source_last_observed_at' | 'source_cleared_at'>, fault: Pick<EquipmentFault, 'startedAt' | 'clearedAt'>): boolean {
  const last = Date.parse(alert.source_last_observed_at ?? alert.observed_at), cleared = alert.source_cleared_at ? Date.parse(alert.source_cleared_at) : null;
  const from = Date.parse(alert.observed_at) - 2 * HOUR_MS;
  const until = OPEN.has(alert.status) ? (cleared === null ? Infinity : cleared + 24 * HOUR_MS) : (cleared ?? last) + 2 * HOUR_MS;
  return Date.parse(fault.startedAt) <= until && (fault.clearedAt ? Date.parse(fault.clearedAt) : Infinity) >= from;
}

/** One other connection's report of the same trouble, kept on the record that was there first. */
export type SharedReport = { connectionId: string; source: string; deviceId: string; eventId: string; code: string; title: string; severity: string; startedAt: string; clearedAt: string | null };
const reportsOf = (details: any): SharedReport[] => Array.isArray(details?.alsoReportedBy) ? details.alsoReportedBy.filter((r: any) => r && typeof r === 'object' && typeof r.connectionId === 'string') : [];

export async function sharedReports(db: SupabaseClient, organizationId: string, connectionId: string): Promise<SharedReport[]> {
  const found: SharedReport[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('monitoring_alerts').select('details').eq('organization_id', organizationId)
      .contains('details', { alsoReportedBy: [{ connectionId }] }).order('id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_FAULTS_NOT_READ');
    found.push(...(data ?? []).flatMap((a: any) => reportsOf(a.details).filter(r => r.connectionId === connectionId)));
    if ((data ?? []).length < 1000) return found;
  }
}

const maker = (name: string | null) => name?.trim().toLowerCase().split(' ')[0] || null;
const serial = (value: string | null) => value?.trim().toUpperCase() || null;
type Unit = { id: string; connection_id: string; external_device_id: string; asset_id: string | null; serial_number: string | null; manufacturer: string | null };
export type SharedUnits = {
  deviceIds: ReadonlyMap<string, string>;
  /** Add this report to the record another connection already made of the same trouble, or make its own record. */
  once<T>(fault: EquipmentFault, record: () => Promise<T>): Promise<T | 'CHANGED' | 'KNOWN'>;
};

/** The units of this account that another connection of the same business can also see. Never looks outside the business. */
export async function sharedUnits(db: SupabaseClient, organizationId: string, connectionId: string, source: string): Promise<SharedUnits> {
  const mine: Unit[] = [], others: Unit[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('equipment_connection_devices').select('id,connection_id,external_device_id,asset_id,serial_number,manufacturer')
      .eq('organization_id', organizationId).order('id').range(from, from + 999);
    if (error) throw new Error('EQUIPMENT_DEVICES_NOT_READ');
    for (const unit of (data ?? []) as Unit[]) (unit.connection_id === connectionId ? mine : others).push(unit);
    if ((data ?? []).length < 1000) break;
  }
  const byId = new Map(mine.map(unit => [unit.external_device_id, unit]));
  const same = (a: Unit, b: Unit) => a.asset_id && b.asset_id ? a.asset_id === b.asset_id
    : Boolean(serial(a.serial_number) && serial(a.serial_number) === serial(b.serial_number) && (!maker(a.manufacturer) || !maker(b.manufacturer) || maker(a.manufacturer) === maker(b.manufacturer)));

  const join = async (fault: EquipmentFault, unit: Unit, twins: string[]): Promise<'CHANGED' | 'KNOWN' | null> => {
    const { data: own, error: ownError } = await db.from('monitoring_alerts').select('id').eq('organization_id', organizationId)
      .eq('source_connection_id', connectionId).eq('alert_code', fault.code).eq('details->>deviceId', unit.id)
      .or('source_event_id.eq.' + JSON.stringify(fault.externalId) + ',status.in.(' + [...OPEN].join(',') + ')').limit(1);
    if (ownError) throw new Error('EQUIPMENT_FAULTS_NOT_READ');
    if (own?.length) return null;
    const { data, error } = await db.from('monitoring_alerts').select('id,title,severity,status,observed_at,source_last_observed_at,source_cleared_at,details,updated_at')
      .eq('organization_id', organizationId).in('details->>deviceId', twins).order('observed_at', { ascending: false }).limit(200);
    if (error) throw new Error('EQUIPMENT_FAULTS_NOT_READ');
    const alerts = (data ?? []) as Alert[];
    const mineOn = (alert: Alert) => reportsOf(alert.details).find(r => r.connectionId === connectionId && r.deviceId === unit.id && r.code === fault.code);
    const known = alerts.find(alert => mineOn(alert)?.eventId === fault.externalId);
    const alert = known ?? alerts.find(a => sameTime(a, fault) && (fault.unnamed || sameMeaning(a.title, fault.title))
      // A record that asks nobody to act must not swallow one that does.
      && !(a.severity === 'INFO' && fault.severity !== 'INFO'));
    if (!alert) return null;
    const before = mineOn(alert);
    if (before && Date.parse(fault.startedAt) < Date.parse(before.startedAt)) return 'KNOWN';
    if (before && Date.parse(before.startedAt) === Date.parse(fault.startedAt) && (before.clearedAt ?? null) === fault.clearedAt) return 'KNOWN';
    const report: SharedReport = { connectionId, source, deviceId: unit.id, eventId: fault.externalId, code: fault.code, title: fault.title, severity: fault.severity, startedAt: fault.startedAt, clearedAt: fault.clearedAt };
    const details = { ...alert.details, alsoReportedBy: [...reportsOf(alert.details).filter(r => r !== before), report].slice(-10) };
    // Someone may be working on this fault right now. Their change is never overwritten; this report is brought in at the next check.
    const { data: saved, error: saveError } = await db.from('monitoring_alerts').update({ details, updated_at: new Date().toISOString() })
      .eq('organization_id', organizationId).eq('id', alert.id).eq('updated_at', alert.updated_at).select('id').maybeSingle();
    if (saveError || !saved) throw new Error('EQUIPMENT_FAULT_NOT_SAVED');
    return 'CHANGED';
  };
  return {
    deviceIds: new Map(mine.map(unit => [unit.external_device_id, unit.id])),
    once: async (fault, record) => {
      const unit = byId.get(fault.deviceExternalId);
      const twins = unit ? others.filter(other => same(unit, other)).map(other => other.id) : [];
      if (!unit || !twins.length) return record();
      // Looking and recording happen in one turn, so two accounts checked side by side cannot both decide they were first.
      return inTurn(organizationId, async () => await join(fault, unit, twins) ?? record());
    },
  };
}

/** Work for one business, one piece at a time. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(key) ?? Promise.resolve()).then(work, work);
  const settled = mine.catch(() => undefined);
  turns.set(key, settled);
  void settled.then(() => { if (turns.get(key) === settled) turns.delete(key); });
  return mine;
}
