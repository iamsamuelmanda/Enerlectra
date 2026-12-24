import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { createNativeOperationPlanner, createSupportNativeOperationDefinition, NativePlanError, parseNativePlanRequest,
  type NativePlanDefinition } from './nativeOperationPlanner.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const safeKey = /^[a-z][a-z0-9._-]{0,99}$/i;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export type ConnectedEvidenceLocator = Readonly<{
  schemaVersion: 1;
  eventId: string;
  occurrenceId: string;
  connectionId: string;
  providerKey: string;
  connectorKey: string;
  sourceTable: string;
  sourceRecordId: string;
}>;

/**
 * Preserve the identity of the stored evidence while excluding provider text,
 * credentials and untrusted metadata. Input is the tenant-scoped event resolved
 * by the worker, never a submitted plugin payload. A source locator identifies
 * evidence; it does not imply that its business claim has been verified.
 */
export function readConnectedEvidenceLocator(event: unknown): ConnectedEvidenceLocator {
  if (!object(event) || event.status !== 'AVAILABLE' || event.sourceKind !== 'connected_provider_activity' ||
      !object(event.event) || !object(event.sourceActivity)) throw new NativePlanError('NATIVE_PLAN_VERIFIED_SOURCE_REQUIRED');
  const { occurrence, connection, record } = event.sourceActivity;
  if (!object(occurrence) || !object(connection) || !object(record) ||
      connection.status !== 'ACTIVE' ||
      typeof event.event.id !== 'string' || !uuid.test(event.event.id) ||
      typeof occurrence.id !== 'string' || !uuid.test(occurrence.id) ||
      typeof connection.id !== 'string' || !uuid.test(connection.id) ||
      occurrence.connection_id !== connection.id || record.connection_id !== connection.id ||
      typeof connection.provider_key !== 'string' || !safeKey.test(connection.provider_key) ||
      typeof connection.connector_key !== 'string' || !safeKey.test(connection.connector_key) ||
      occurrence.provider_key !== connection.provider_key || occurrence.connector_key !== connection.connector_key ||
      typeof occurrence.source_table !== 'string' || !safeKey.test(occurrence.source_table) ||
      typeof occurrence.source_record_id !== 'string' || !uuid.test(occurrence.source_record_id) ||
      occurrence.source_record_id !== record.id) throw new NativePlanError('NATIVE_PLAN_VERIFIED_SOURCE_REQUIRED');
  return { schemaVersion: 1, eventId: event.event.id, occurrenceId: occurrence.id, connectionId: connection.id,
    providerKey: connection.provider_key, connectorKey: connection.connector_key, sourceTable: occurrence.source_table,
    sourceRecordId: occurrence.source_record_id };
}

type ConsequenceClass = 'OPERATIONAL' | 'COMMUNICATION' | 'FINANCIAL' | 'PHYSICAL' | 'EXTERNAL_SYSTEM';
type Admission = Readonly<{
  organizationId: string;
  runId: string;
  stepId: string;
  runLease: string;
  stepLease: string;
  source: ConnectedEvidenceLocator;
  target: Record<string, unknown>;
}>;
export type NativeOperationRoute = Readonly<{
  key: string;
  actionType: string;
  consequenceClass: ConsequenceClass;
  rationale: string;
  prepare: NativePlanDefinition['prepare'];
  targetRecordId: (target: Record<string, unknown>) => unknown;
  /** Admission is idempotent for the same tenant, run, step and exact target.
   * On an ambiguous response the worker may retry with a fresh lease. */
  admit: (input: Admission) => Promise<{ data: unknown; error: unknown; status?: number }>;
}>;

export function createNativeOperationRoutes(entries: readonly NativeOperationRoute[]) {
  const definitions = new Map<string, NativeOperationRoute>();
  for (const entry of entries) {
    if (definitions.has(entry.key)) throw new NativePlanError('NATIVE_PLAN_DUPLICATE_REGISTRATION');
    definitions.set(entry.key, Object.freeze({ ...entry }));
  }
  const plan = createNativeOperationPlanner(definitions);
  const select = (key: unknown, request: unknown) => {
    const selection = parseNativePlanRequest(request);
    if (key !== selection.capabilityKey + '/' + selection.operationKey || typeof key !== 'string' || !definitions.has(key)) {
      throw new NativePlanError('NATIVE_PLAN_ROUTE_INVALID');
    }
    return selection;
  };
  return {
    has: (key: unknown) => typeof key === 'string' && definitions.has(key),
    select,
    async prepare(key: unknown, context: TenantContext, request: unknown, event: unknown) {
      const selection = select(key, request);
      const route = definitions.get(selection.capabilityKey + '/' + selection.operationKey)!;
      const source = readConnectedEvidenceLocator(event);
      const prepared = await plan(context, selection, event);
      const intent = prepared.intent;
      const target = object(intent) ? intent.target : undefined;
      if (!object(intent) || intent.actionType !== route.actionType || intent.consequenceClass !== route.consequenceClass ||
          !object(target) || target.schemaVersion !== selection.schemaVersion || target.capabilityKey !== selection.capabilityKey ||
          target.operationKey !== selection.operationKey || route.targetRecordId(target) !== selection.targetId) {
        throw new NativePlanError('NATIVE_PLAN_TARGET_REQUIRED');
      }
      return {
        ...prepared, sourceEvidence: source, consequenceClass: route.consequenceClass, rationale: route.rationale,
        admit: (leases: Omit<Admission, 'source' | 'target' | 'organizationId'>) =>
          route.admit({ ...leases, organizationId: context.organizationId, source, target }),
      };
    },
  };
}

export type NativeOperationRoutes = ReturnType<typeof createNativeOperationRoutes>;

/** Composition root. Providers do not select a procedure or register executable code. */
export function buildNativeOperationRoutes(db: SupabaseClient): NativeOperationRoutes {
  return createNativeOperationRoutes([{
    key: 'CUSTOMER_SUPPORT/attach_evidence',
    actionType: 'ATTACH_SUPPORT_EVIDENCE',
    consequenceClass: 'OPERATIONAL',
    rationale: 'Attach the verified source reference to the selected Support case without changing its outcome.',
    ...createSupportNativeOperationDefinition(db),
    targetRecordId: target => target.caseId,
    admit: async ({ organizationId, runId, stepId, runLease, stepLease, source, target }) =>
      db.rpc('admit_ellie_native_support_evidence', {
        p_org: organizationId, p_run: runId, p_plan_step: stepId, p_run_lease: runLease,
        p_step_lease: stepLease, p_event: source.eventId, p_target: target,
      }),
  }]);
}
