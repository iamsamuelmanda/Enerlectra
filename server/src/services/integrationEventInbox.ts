import type { SupabaseClient } from '@supabase/supabase-js';

export type NormalizedIntegrationEvent = {
  /** Set only after connector authentication and trusted connector-to-tenant resolution. */
  organizationId: string;
  connectorKey: string;
  sourceEventId: string;
  eventType: string;
  occurredAt: string;
  correlationId?: string;
  payload: Record<string, unknown>;
  provenance: Record<string, unknown>;
};

export type IntegrationInboxRecord = {
  id: string;
  organization_id: string;
  connector_key: string;
  source_event_id: string;
  event_type: string;
  status: 'RECEIVED' | 'PROCESSING' | 'PROCESSED' | 'RETRY' | 'DEAD_LETTER';
  received_at: string;
};

const MAX_DOCUMENT_BYTES = 256 * 1024;
const IDENTIFIER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validate(input: NormalizedIntegrationEvent): void {
  if (!UUID_PATTERN.test(input.organizationId ?? '')) throw new Error('TRUSTED_ORGANIZATION_ID_REQUIRED');
  if (!input.connectorKey || input.connectorKey.length > 100 || !IDENTIFIER_PATTERN.test(input.connectorKey)) {
    throw new Error('INVALID_CONNECTOR_KEY');
  }
  if (!input.sourceEventId || !IDENTIFIER_PATTERN.test(input.sourceEventId)) throw new Error('INVALID_SOURCE_EVENT_ID');
  if (typeof input.eventType !== 'string' || input.eventType.trim().length < 1 || input.eventType.length > 150) {
    throw new Error('INVALID_INTEGRATION_EVENT_TYPE');
  }
  if (!input.occurredAt || Number.isNaN(Date.parse(input.occurredAt))) throw new Error('INVALID_EVENT_TIMESTAMP');
  if (input.correlationId && !UUID_PATTERN.test(input.correlationId)) throw new Error('INVALID_CORRELATION_ID');
  if (!isObject(input.payload) || !isObject(input.provenance)) throw new Error('INTEGRATION_EVENT_OBJECTS_REQUIRED');
  const size = new TextEncoder().encode(JSON.stringify({ payload: input.payload, provenance: input.provenance })).byteLength;
  if (size > MAX_DOCUMENT_BYTES) throw new Error('INTEGRATION_EVENT_TOO_LARGE');
}

/**
 * Persist a normalized external signal before its source is acknowledged.
 * The caller must authenticate the connector, prevent replay and resolve the
 * organization from trusted server-side connector configuration first.
 */
export async function receiveIntegrationEvent(
  serviceDb: SupabaseClient,
  input: NormalizedIntegrationEvent,
): Promise<{ record: IntegrationInboxRecord; duplicate: boolean }> {
  validate(input);
  const row = {
    organization_id: input.organizationId,
    connector_key: input.connectorKey,
    source_event_id: input.sourceEventId,
    event_type: input.eventType.trim(),
    occurred_at: new Date(input.occurredAt).toISOString(),
    correlation_id: input.correlationId ?? null,
    payload: input.payload,
    provenance: input.provenance,
    status: 'RECEIVED',
  };

  const inserted = await serviceDb.from('integration_event_inbox')
    .upsert(row, { onConflict: 'organization_id,connector_key,source_event_id', ignoreDuplicates: true })
    .select('id,organization_id,connector_key,source_event_id,event_type,status,received_at')
    .maybeSingle();

  if (inserted.error) throw new Error('INTEGRATION_EVENT_PERSISTENCE_FAILED');
  if (inserted.data) return { record: inserted.data as IntegrationInboxRecord, duplicate: false };

  const existing = await serviceDb.from('integration_event_inbox')
    .select('id,organization_id,connector_key,source_event_id,event_type,status,received_at')
    .eq('organization_id', input.organizationId)
    .eq('connector_key', input.connectorKey)
    .eq('source_event_id', input.sourceEventId)
    .maybeSingle();

  if (existing.error || !existing.data) throw new Error('INTEGRATION_EVENT_IDEMPOTENCY_LOOKUP_FAILED');
  return { record: existing.data as IntegrationInboxRecord, duplicate: true };
}
