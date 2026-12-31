/**
 * What every equipment maker's system must give Enerlectra, whatever the brand.
 *
 * An adapter translates one maker's own system into the devices and faults below, and does nothing else.
 * It never writes to the database, never opens work and never changes equipment: the shared layer turns
 * these into the one equipment record that Monitoring, Home, visits, warranty and Ellie already use.
 */
export const DEVICE_KINDS = ['INVERTER', 'BATTERY', 'SOLAR_CHARGER', 'METER', 'GATEWAY', 'OTHER'] as const;
export type DeviceKind = typeof DEVICE_KINDS[number];
export const FAULT_SEVERITIES = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export type FaultSeverity = typeof FAULT_SEVERITIES[number];

export type EquipmentDevice = {
  /** The maker's own stable id for the device. */
  externalId: string;
  siteId: string | null;
  siteName: string | null;
  /** Null when the maker's system shows another maker's part, such as a battery, without saying whose it is. */
  manufacturer: string | null;
  model: string | null;
  serialNumber: string | null;
  kind: DeviceKind;
  /** Null when the maker does not say. Never guessed from silence. */
  online: boolean | null;
  lastReportedAt: string | null;
};

export type EquipmentFault = {
  deviceExternalId: string;
  /** The same occurrence must always produce the same id, or it would be recorded twice. */
  externalId: string;
  code: string;
  title: string;
  severity: FaultSeverity;
  startedAt: string;
  /** When the maker's system says it stopped. Null while it is still happening. */
  clearedAt: string | null;
  /** The maker never says when a fault ended, so `clearedAt` is only when it was seen to be over. The shared layer keeps the first such time. */
  endTimeUnknown?: boolean;
  /** The maker writes the same fault again and again while it is on. A repeat is not a new occurrence until the unit was seen working in between. */
  repeatsWhileOn?: boolean;
  /** The unit says it is in fault and nothing says which. Never a second record while another fault is open on the unit. */
  unnamed?: boolean;
  /** Short facts worth showing a technician. Never credentials or a raw copy of the maker's answer. */
  details?: Record<string, string | number | boolean | null>;
};

/**
 * What a unit says about itself right now. Silence is UNKNOWN: never a fault, and never proof that one is over.
 * IDLE is a unit waiting, such as a solar inverter at night. It proves nothing either way.
 */
export type EquipmentReading = {
  deviceExternalId: string;
  state: 'WORKING' | 'IDLE' | 'WARNING' | 'FAULT' | 'UNKNOWN';
  /** When the unit itself last reported, not when Enerlectra asked. */
  reportedAt: string | null;
  /** How far the clock the maker shows for this unit is from UTC. Null when it cannot be told. */
  clockAheadMs: number | null;
  powerWatts: number | null;
  batteryPercent: number | null;
  energyTodayKwh: number | null;
};

export type EquipmentCredentials = Record<string, string>;

export type EquipmentAccount = {
  /** What is stored, encrypted. An adapter swaps a password for a token here whenever the maker allows it. */
  credentials: EquipmentCredentials;
  /** The maker's own id for the account, so signing in again is recognised as the same account. */
  accountId: string;
  /** Shown to the business so it can tell its accounts apart. */
  label: string;
  /** When the maker will ask for a new sign-in. Null when it does not end. */
  signInEndsAt: string | null;
};

export type CredentialField = { key: string; label: string; secret: boolean; optional?: boolean; help?: string; options?: Array<{ value: string; label: string }> };

/** The only requests an adapter can make: the ones listed here, as reads. See http.ts. */
export type AllowedRead = { method: 'GET' | 'POST'; path: RegExp };

export type EquipmentReader = {
  read(input: { method: 'GET' | 'POST'; origin: string; path: string; query?: Record<string, string>; headers?: Record<string, string>; body?: unknown; form?: Record<string, string> }): Promise<unknown>;
};

export interface EquipmentAdapter {
  readonly providerKey: string;
  readonly manufacturer: string;
  readonly origins: readonly string[];
  readonly allowedReads: readonly AllowedRead[];
  /** Spacing between requests for one account, from the maker's published limit. */
  readonly minRequestGapMs: number;
  /** True when the maker counts requests per server, so every business's account shares one queue. */
  readonly sharedLimit: boolean;
  /** The maker's monthly allowance for one account, when it publishes one. Checks slow down to stay well inside it. */
  readonly monthlyRequestLimit: number | null;
  readonly checkEveryMinutes: number;
  /** How often to ask for the list of equipment. An hour unless the maker allows only a few of those a day. */
  readonly devicesEveryMinutes?: number;
  readonly credentialFields: readonly CredentialField[];
  /** Prove the sign-in works and return what to keep. Throws EquipmentConnectionError. */
  authorize(entered: EquipmentCredentials, reader: EquipmentReader): Promise<EquipmentAccount>;
  /** Swap an ending sign-in for a new one. Return null when the current one is still good. */
  refresh?(credentials: EquipmentCredentials, reader: EquipmentReader, now: number): Promise<EquipmentCredentials | null>;
  listDevices(credentials: EquipmentCredentials, reader: EquipmentReader): Promise<EquipmentDevice[]>;
  /** What each unit says now. For makers whose list of faults does not say which are still on. */
  readNow?(credentials: EquipmentCredentials, devices: readonly EquipmentDevice[], reader: EquipmentReader): Promise<EquipmentReading[]>;
  /** Faults active now, or that started or cleared since `since`. `readings` is what readNow found, with old ones marked UNKNOWN. */
  listFaults(credentials: EquipmentCredentials, devices: readonly EquipmentDevice[], since: string, reader: EquipmentReader, readings?: readonly EquipmentReading[]): Promise<EquipmentFault[]>;
}

export type EquipmentErrorCode = 'EQUIPMENT_SIGN_IN_REFUSED' | 'EQUIPMENT_ACCESS_DENIED' | 'EQUIPMENT_RATE_LIMITED'
  | 'EQUIPMENT_COMPANY_NEEDED' | 'EQUIPMENT_UNAVAILABLE' | 'EQUIPMENT_ANSWER_UNREADABLE' | 'EQUIPMENT_DETAILS_INVALID' | 'EQUIPMENT_READ_NOT_ALLOWED';

/** Carries a code and nothing from the maker's answer, so nothing private reaches a log or a screen. */
export class EquipmentConnectionError extends Error {
  constructor(readonly code: EquipmentErrorCode, readonly retryAfterMs: number | null = null) { super(code); this.name = 'EquipmentConnectionError'; }
}

const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
export const isoFromSeconds = (value: unknown) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  // Some answers are in milliseconds although the maker's guide says seconds.
  const at = new Date(n > 100_000_000_000 ? n : n * 1000);
  return Number.isFinite(at.getTime()) ? at.toISOString() : null;
};
const iso = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

/** The shared layer checks every adapter the same way. One bad row is dropped; it never stops the rest. */
export function checkedDevices(devices: readonly EquipmentDevice[]): EquipmentDevice[] {
  const seen = new Map<string, EquipmentDevice>();
  for (const d of devices) {
    const externalId = text(d.externalId, 200);
    if (!externalId) continue;
    seen.set(externalId, { externalId, manufacturer: text(d.manufacturer, 120), siteId: text(d.siteId, 200), siteName: text(d.siteName, 250), model: text(d.model, 200),
      serialNumber: text(d.serialNumber, 120), kind: DEVICE_KINDS.includes(d.kind) ? d.kind : 'OTHER',
      online: typeof d.online === 'boolean' ? d.online : null, lastReportedAt: iso(d.lastReportedAt) });
  }
  return [...seen.values()];
}

export function checkedFaults(faults: readonly EquipmentFault[], known: ReadonlySet<string>, now: number): EquipmentFault[] {
  const seen = new Map<string, EquipmentFault>();
  for (const f of faults) {
    const externalId = text(f.externalId, 200), code = text(f.code, 120), title = text(f.title, 250);
    const startedAt = iso(f.startedAt), clearedAt = iso(f.clearedAt);
    if (!externalId || !code || !title || !startedAt || !known.has(f.deviceExternalId) || !FAULT_SEVERITIES.includes(f.severity)) continue;
    if (Date.parse(startedAt) > now + 5 * 60_000 || (clearedAt && Date.parse(clearedAt) < Date.parse(startedAt))) continue;
    seen.set(f.deviceExternalId + '\n' + externalId, { ...f, externalId, code, title, startedAt, clearedAt });
  }
  // Oldest first, so "happened again" is counted in the order it happened.
  return [...seen.values()].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}
