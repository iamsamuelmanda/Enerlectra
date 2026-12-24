import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { createNativeEvidenceResolver, createNativeSupportEvidenceIntent } from './nativeEvidenceOperations.js';
import { COMMUNICATION_EVIDENCE_KIND, createCommunicationEvidenceAdapter } from './communicationEvidenceAdapter.js';

const uuid = /^[a-f0-9]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const token = /^[a-z][a-z0-9_]{0,63}$/i;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export type NativePlanRequest = { schemaVersion: 1; capabilityKey: string; operationKey: string; targetId: string };
export type NativePlanDefinition = {
  /** Accept verified context, not a tool payload or model-proposed identity. */
  prepare: (context: TenantContext, targetId: string, event: Record<string, unknown>) => Promise<unknown>;
};
export class NativePlanError extends Error {}

export function parseNativePlanRequest(raw: unknown): NativePlanRequest {
  if (!record(raw) || Object.keys(raw).sort().join(',') !== 'capabilityKey,operationKey,schemaVersion,targetId' ||
      raw.schemaVersion !== 1 || typeof raw.capabilityKey !== 'string' || !token.test(raw.capabilityKey) ||
      typeof raw.operationKey !== 'string' || !token.test(raw.operationKey) ||
      typeof raw.targetId !== 'string' || !uuid.test(raw.targetId)) {
    throw new NativePlanError('NATIVE_PLAN_REQUEST_INVALID');
  }
  return { schemaVersion: 1, capabilityKey: raw.capabilityKey, operationKey: raw.operationKey, targetId: raw.targetId.toLowerCase() };
}

export function createNativeOperationPlanner(definitions: ReadonlyMap<string, NativePlanDefinition>) {
  const registered = new Map(definitions);
  return async (context: TenantContext, request: unknown, event: unknown) => {
    const selection = parseNativePlanRequest(request);
    if (!context.actorId || !context.organizationId || !context.permissions.includes('action.create')) {
      throw new NativePlanError('NATIVE_PLAN_PERMISSION_REQUIRED');
    }
    if (!context.operatingContext.capabilities.includes(selection.capabilityKey)) {
      throw new NativePlanError('NATIVE_PLAN_CAPABILITY_NOT_ENABLED');
    }
    const definition = registered.get(selection.capabilityKey + '/' + selection.operationKey);
    if (!definition) throw new NativePlanError('NATIVE_PLAN_OPERATION_UNAVAILABLE');
    if (!record(event) || event.status !== 'AVAILABLE' || !record(event.event) ||
        typeof event.event.id !== 'string' || !uuid.test(event.event.id)) {
      throw new NativePlanError('NATIVE_PLAN_EVENT_REQUIRED');
    }
    const intent = await definition.prepare(context, selection.targetId, event);
    return { sourceEventId: event.event.id, intent, executionPermitted: false } as const;
  };
}

export function supportReferenceFromConnectedEvent(event: Record<string, unknown>) {
  const activity = event.sourceActivity;
  if (event.sourceKind !== 'connected_provider_activity' || !record(activity) ||
      !record(activity.occurrence) || activity.occurrence.source_table !== 'communication_messages' ||
      !record(activity.record) || typeof activity.record.id !== 'string' || !uuid.test(activity.record.id) ||
      activity.record.id !== activity.occurrence.source_record_id || activity.record.direction !== 'INBOUND') {
    throw new NativePlanError('NATIVE_PLAN_COMMUNICATION_EVENT_REQUIRED');
  }
  return { kind: COMMUNICATION_EVIDENCE_KIND, id: activity.record.id };
}

export function createSupportNativeOperationDefinition(serviceDb: SupabaseClient): NativePlanDefinition {
  const resolve = createNativeEvidenceResolver(new Map([[COMMUNICATION_EVIDENCE_KIND, createCommunicationEvidenceAdapter(serviceDb)]]));
  const prepareIntent = createNativeSupportEvidenceIntent(resolve, {
    async loadCaseIdentity(context, caseId) {
      const { data, error } = await serviceDb.from('customer_support_cases')
        .select('id,organization_id,customer_id').eq('organization_id', context.organizationId)
        .eq('id', caseId).maybeSingle();
      if (error) throw new NativePlanError('NATIVE_PLAN_CASE_LOOKUP_FAILED');
      return data ? { id: data.id, organizationId: data.organization_id, customerId: data.customer_id } : null;
    },
  });
  return { prepare: (context, caseId, event) => prepareIntent(context, caseId, supportReferenceFromConnectedEvent(event)) };
}
