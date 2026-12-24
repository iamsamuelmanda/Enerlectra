/**
 * Pure decision layer for serialized stock returns. A persistence adapter must load
 * the aggregate for the authenticated organisation, derive actor/permission grants
 * server-side and atomically commit events at the expected revision.
 * Does not amend Warranty entitlement or create generic Work/Situations.
 */
export type MovementBucket = 'QUARANTINE' | 'SELLABLE' | 'REPAIR' | 'RECYCLE' | 'VENDOR_RETURN';
export type InspectionResult = 'PASSED' | 'FAILED' | 'INCONCLUSIVE';
type Permission = 'return.receive' | 'return.inspect' | 'return.disposition' | 'stock.count';
export type InventoryActor = Readonly<{
  organizationId: string;
  actorId: string;
  permissions: readonly Permission[];
}>;
export type ReturnCommand = Readonly<{
  organizationId: string;
  commandId: string;
  returnId: string;
  revision: number;
  at: string;
}> & (
  | Readonly<{ type: 'RECEIVE'; serial: string; productId: string; locationId: string; reason: string }>
  | Readonly<{ type: 'INSPECT'; result: InspectionResult; evidenceId: string }>
  | Readonly<{ type: 'DISPOSE'; destination: Exclude<MovementBucket, 'QUARANTINE'>; evidenceId: string; reason: string }>
);
type EventData =
  | Readonly<{ type: 'RECEIVED'; serial: string; productId: string; locationId: string; reason: string; from: null; to: 'QUARANTINE' }>
  | Readonly<{ type: 'INSPECTED'; result: InspectionResult; evidenceId: string }>
  | Readonly<{ type: 'DISPOSITIONED'; evidenceId: string; reason: string; from: 'QUARANTINE'; to: Exclude<MovementBucket, 'QUARANTINE'> }>;
export type StockReturnEvent = Readonly<{
  organizationId: string;
  returnId: string;
  revision: number;
  commandId: string;
  actorId: string;
  at: string;
}> & EventData;
type DecisionCode = 'FORBIDDEN' | 'INVALID' | 'STALE' | 'ILLEGAL_STATE' | 'COMMAND_CONFLICT';
type Decision = { ok: true; replay: boolean; event: StockReturnEvent } | { ok: false; code: DecisionCode };
const actorPermissions = { RECEIVE: 'return.receive', INSPECT: 'return.inspect', DISPOSE: 'return.disposition' } as const;
const inspectionResults: readonly InspectionResult[] = ['PASSED', 'FAILED', 'INCONCLUSIVE'];
const destinations: readonly Exclude<MovementBucket, 'QUARANTINE'>[] = ['SELLABLE', 'REPAIR', 'RECYCLE', 'VENDOR_RETURN'];
const fail = (code: DecisionCode): Decision => ({ ok: false, code });
const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 1000;

export function decideStockReturn(events: readonly StockReturnEvent[], actor: InventoryActor, command: ReturnCommand): Decision {
  if (!present(command.organizationId) || !present(actor.actorId) ||
      actor.organizationId !== command.organizationId ||
      !Object.hasOwn(actorPermissions, command.type) ||
      !actor.permissions.includes(actorPermissions[command.type])) return fail('FORBIDDEN');
  if (!present(command.commandId) || !present(command.returnId) ||
      !present(command.at) || !Number.isFinite(Date.parse(command.at)) ||
      !Number.isSafeInteger(command.revision) || command.revision < 0) return fail('INVALID');
  if (events.some(event => event.organizationId !== command.organizationId || event.returnId !== command.returnId)) return fail('FORBIDDEN');

  let data: EventData;
  switch (command.type) {
    case 'RECEIVE':
      if (![command.serial, command.productId, command.locationId, command.reason].every(present)) return fail('INVALID');
      data = { type: 'RECEIVED', serial: command.serial.trim(), productId: command.productId, locationId: command.locationId, reason: command.reason, from: null, to: 'QUARANTINE' };
      break;
    case 'INSPECT':
      if (!inspectionResults.includes(command.result) || !present(command.evidenceId)) return fail('INVALID');
      data = { type: 'INSPECTED', result: command.result, evidenceId: command.evidenceId };
      break;
    case 'DISPOSE':
      if (!destinations.includes(command.destination) || !present(command.evidenceId) || !present(command.reason)) return fail('INVALID');
      data = { type: 'DISPOSITIONED', evidenceId: command.evidenceId, reason: command.reason, from: 'QUARANTINE', to: command.destination };
      break;
  }

  const event = Object.freeze({
    organizationId: command.organizationId, returnId: command.returnId, revision: command.revision + 1,
    commandId: command.commandId, actorId: actor.actorId, at: command.at, ...data,
  });
  const previous = events.find(item => item.commandId === command.commandId);
  if (previous) {
    // Receipt metadata (at) can reflect a retransmission; compare the actual request,
    // and return the first exact result rather than recording a second movement.
    const existing = previous as unknown as Readonly<Record<string, unknown>>;
    const same = Object.entries(event).every(([key, value]) => key === 'at' || value === existing[key]);
    return same ? { ok: true, replay: true, event: previous } : fail('COMMAND_CONFLICT');
  }

  if (command.revision !== (events.at(-1)?.revision ?? 0)) return fail('STALE');
  if (command.type === 'RECEIVE' ? events.length !== 0 :
      events[0]?.type !== 'RECEIVED' || events.some(item => item.type === 'DISPOSITIONED')) return fail('ILLEGAL_STATE');
  if (command.type === 'DISPOSE') {
    const inspection = [...events].reverse().find((item): item is StockReturnEvent & { type: 'INSPECTED' } => item.type === 'INSPECTED');
    if (!inspection || inspection.evidenceId !== command.evidenceId ||
        (command.destination === 'SELLABLE' && inspection.result !== 'PASSED')) return fail('ILLEGAL_STATE');
  }
  return { ok: true, replay: false, event };
}

export function describeStockCount(
  actor: InventoryActor,
  count: Readonly<{ organizationId: string; snapshotId: string; productId: string; locationId: string; bucket: 'SELLABLE' | 'QUARANTINE'; expected: number; physical: number }>,
) {
  if (!present(count.organizationId) || !present(actor.actorId) ||
      actor.organizationId !== count.organizationId || !actor.permissions.includes('stock.count')) return { ok: false, code: 'FORBIDDEN' } as const;
  if (![count.snapshotId, count.productId, count.locationId].every(present) ||
      !['SELLABLE', 'QUARANTINE'].includes(count.bucket) ||
      ![count.expected, count.physical].every(value => Number.isSafeInteger(value) && value >= 0)) return { ok: false, code: 'INVALID' } as const;
  const variance = count.physical - count.expected;
  return Object.freeze({ ok: true, ...count, countedBy: actor.actorId, variance,
    status: variance === 0 ? 'MATCHED' : 'REVIEW_REQUIRED',
    stockAdjusted: false,
  } as const);
}
