import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

const RESOURCE_KEY = 'whatsapp_contacts';
const ADAPTER_KEY = 'WHATSAPP_BUSINESS';
const ADAPTER_VERSION = '1';
const TRANSFORMATION_VERSION = 'whatsapp-contact-identity-v1';

type WhatsAppMessage = Record<string, unknown>;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Meta's WhatsApp sender ID is globally qualified without a leading plus. */
export function normalizeWhatsAppContactIdentity(input: { message: WhatsAppMessage; contacts?: unknown[] }) {
  const sender = nonEmpty(input.message.from);
  if (!sender || !/^[A-Za-z0-9._:-]{1,200}$/.test(sender)) throw new Error('WHATSAPP_SENDER_ID_INVALID');
  const contact = (input.contacts ?? []).map(object).find(candidate => candidate.wa_id === sender);
  const displayName = nonEmpty(object(contact?.profile).name);
  const phoneE164 = /^[1-9]\d{7,14}$/.test(sender) ? `+${sender}` : null;
  return {
    externalRecordId: `wa:${sender}`,
    normalized: { phoneE164, displayName, identitySource: 'WHATSAPP_BUSINESS_SENDER' },
    fieldProvenance: {
      phoneE164: { source: 'message.from', trust: 'UNVERIFIED_EXTERNAL_DATA', normalization: phoneE164 ? 'META_GLOBAL_SENDER_ID_TO_E164' : 'UNRESOLVED' },
      displayName: { source: 'contacts.profile.name', trust: 'UNVERIFIED_EXTERNAL_DATA' },
    },
  };
}

/** Persist a source CUSTOMER record only; canonical links remain proposals requiring human confirmation. */
export async function persistWhatsAppContactSourceRecord(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; sourceEventId: string; occurredAt: string;
  message: WhatsAppMessage; contacts?: unknown[]; metadata?: Record<string, unknown>;
}): Promise<{ sourceRecordId: string; duplicateObservation: boolean }> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(input.organizationId)) throw new Error('WHATSAPP_ORGANIZATION_ID_INVALID');
  if (!uuid.test(input.connectionId)) throw new Error('WHATSAPP_CONNECTION_ID_INVALID');
  if (!input.sourceEventId || input.sourceEventId.length > 300 || !Number.isFinite(Date.parse(input.occurredAt))) {
    throw new Error('WHATSAPP_SOURCE_EVENT_INVALID');
  }
  const identity = normalizeWhatsAppContactIdentity({ message: input.message, contacts: input.contacts });
  const rawPayload = { message: input.message, contacts: input.contacts ?? [], metadata: input.metadata ?? {} };
  const payloadHash = createHash('sha256')
    .update(JSON.stringify({ sourceEventId: input.sourceEventId, rawPayload, normalized: identity.normalized }))
    .digest('hex');
  const sourceUpdatedAt = new Date(input.occurredAt).toISOString();

  const { data: source, error: sourceError } = await db.from('integration_source_records').upsert({
    organization_id: input.organizationId, connection_id: input.connectionId,
    resource_key: RESOURCE_KEY, external_record_id: identity.externalRecordId, entity_type: 'CUSTOMER',
    source_updated_at: sourceUpdatedAt, current_payload_hash: payloadHash,
    current_normalized: identity.normalized, adapter_key: ADAPTER_KEY,
    adapter_version: ADAPTER_VERSION, transformation_version: TRANSFORMATION_VERSION,
  }, { onConflict: 'organization_id,connection_id,resource_key,external_record_id' }).select('id').single();
  if (sourceError || !source?.id) throw new Error('WHATSAPP_SOURCE_RECORD_PERSIST_FAILED');

  const { error: observationError } = await db.from('integration_record_observations').insert({
    organization_id: input.organizationId, source_record_id: source.id,
    observed_at: new Date().toISOString(), source_updated_at: sourceUpdatedAt,
    payload_hash: payloadHash, raw_payload: rawPayload, normalized_payload: identity.normalized,
    field_provenance: {
      source: ADAPTER_KEY, source_event_id: input.sourceEventId, fields: identity.fieldProvenance,
      epistemicStatus: 'UNVERIFIED_EXTERNAL_EVIDENCE',
    },
    adapter_version: ADAPTER_VERSION, transformation_version: TRANSFORMATION_VERSION,
  });
  if (observationError && observationError.code !== '23505') throw new Error('WHATSAPP_SOURCE_OBSERVATION_PERSIST_FAILED');
  return { sourceRecordId: String(source.id), duplicateObservation: observationError?.code === '23505' };
}
