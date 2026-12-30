import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

const PROVIDER = 'WHATSAPP_BUSINESS';
const ADAPTER_VERSION = '1';
const TRANSFORMATION_VERSION = 'whatsapp-coexistence-v1';
type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}
function textValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
function isoTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^\d{10,13}$/.test(value)) {
    const number = Number(value);
    const date = new Date(value.length === 10 ? number * 1000 : number);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value < 1e12 ? value * 1000 : value);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  return fallback;
}
function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function sourceId(prefix: string, value: unknown): string {
  return prefix + ':' + hash(value);
}
function phoneIdentity(value: unknown): { externalId: string; phoneE164: string | null } | null {
  const raw = textValue(value);
  if (!raw) return null;
  const digits = raw.replace(/[^0-9]/g, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return { externalId: 'wa:' + digits, phoneE164: '+' + digits };
}
function messageContent(message: JsonObject): JsonObject {
  const type = textValue(message.type) ?? 'unknown';
  const content = object(message[type]);
  const summary: JsonObject = { type };
  if (type === 'text') summary.text = textValue(content.body);
  else if (type === 'image' || type === 'video' || type === 'audio' || type === 'document' || type === 'sticker') {
    summary.mediaId = textValue(content.id);
    summary.mimeType = textValue(content.mime_type);
    summary.caption = textValue(content.caption);
    summary.filename = textValue(content.filename);
    summary.sha256 = textValue(content.sha256);
    summary.voice = type === 'audio' && content.voice === true;
  } else if (type === 'location') {
    summary.latitude = typeof content.latitude === 'number' ? content.latitude : null;
    summary.longitude = typeof content.longitude === 'number' ? content.longitude : null;
    summary.name = textValue(content.name);
    summary.address = textValue(content.address);
  } else if (type === 'button' || type === 'interactive') {
    summary.interactive = content;
  }
  return summary;
}

async function persistSource(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; resourceKey: string; externalRecordId: string;
  entityType: 'CUSTOMER' | 'ACTIVITY'; sourceEventId: string; occurredAt: string;
  rawPayload: JsonObject; normalized: JsonObject; fieldProvenance: JsonObject;
}): Promise<string> {
  const payloadHash = hash({ raw: input.rawPayload, normalized: input.normalized, event: input.sourceEventId });
  const { data: source, error: sourceError } = await db.from('integration_source_records').upsert({
    organization_id: input.organizationId,
    connection_id: input.connectionId,
    resource_key: input.resourceKey,
    external_record_id: input.externalRecordId,
    entity_type: input.entityType,
    source_updated_at: input.occurredAt,
    current_payload_hash: payloadHash,
    current_normalized: input.normalized,
    adapter_key: PROVIDER,
    adapter_version: ADAPTER_VERSION,
    transformation_version: TRANSFORMATION_VERSION,
  }, { onConflict: 'organization_id,connection_id,resource_key,external_record_id' }).select('id').single();
  if (sourceError || !source?.id) throw new Error('WHATSAPP_COEXISTENCE_SOURCE_PERSIST_FAILED');

  const { error: observationError } = await db.from('integration_record_observations').insert({
    organization_id: input.organizationId,
    source_record_id: source.id,
    observed_at: new Date().toISOString(),
    source_updated_at: input.occurredAt,
    payload_hash: payloadHash,
    raw_payload: input.rawPayload,
    normalized_payload: input.normalized,
    field_provenance: {
      source: PROVIDER,
      source_event_id: input.sourceEventId,
      fields: input.fieldProvenance,
      epistemicStatus: 'UNVERIFIED_EXTERNAL_EVIDENCE',
    },
    adapter_version: ADAPTER_VERSION,
    transformation_version: TRANSFORMATION_VERSION,
  });
  if (observationError && observationError.code !== '23505') throw new Error('WHATSAPP_COEXISTENCE_OBSERVATION_PERSIST_FAILED');
  return source.id as string;
}

async function upsertCommunicationContact(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; phone: unknown; displayName?: string | null; sourceStatus?: string;
}): Promise<string | null> {
  const identity = phoneIdentity(input.phone);
  if (!identity) return null;
  const row: JsonObject = {
    organization_id: input.organizationId,
    connection_id: input.connectionId,
    channel: 'WHATSAPP',
    external_contact_id: identity.externalId,
    metadata: { phoneE164: identity.phoneE164, provider: PROVIDER, sourceStatus: input.sourceStatus ?? 'PRESENT' },
  };
  if (input.displayName) row.display_name = input.displayName;
  const { data, error } = await db.from('communication_contacts')
    .upsert(row, { onConflict: 'connection_id,channel,external_contact_id' })
    .select('id').single();
  if (error || !data?.id) throw new Error('WHATSAPP_COMMUNICATION_CONTACT_PERSIST_FAILED');
  return data.id as string;
}

async function persistContact(db: SupabaseClient, context: {
  organizationId: string; connectionId: string; occurredAt: string; sourceEventId: string;
}, input: { phone: unknown; name?: unknown; action?: unknown; raw: JsonObject }): Promise<void> {
  const identity = phoneIdentity(input.phone);
  if (!identity) return;
  const name = textValue(input.name);
  const action = textValue(input.action)?.toLowerCase() ?? 'add';
  const normalized = {
    phoneE164: identity.phoneE164,
    displayName: name,
    identitySource: 'WHATSAPP_BUSINESS_APP_CONTACT_SYNC',
    sourceStatus: action === 'remove' ? 'REMOVED' : 'PRESENT',
  };
  await upsertCommunicationContact(db, {
    organizationId: context.organizationId, connectionId: context.connectionId,
    phone: input.phone, displayName: name, sourceStatus: action === 'remove' ? 'REMOVED' : 'PRESENT',
  });
  await persistSource(db, {
    ...context, resourceKey: 'whatsapp_contacts', externalRecordId: identity.externalId,
    entityType: 'CUSTOMER', rawPayload: input.raw, normalized,
    fieldProvenance: {
      phoneE164: { source: 'state_sync.contact.phone_number', trust: 'UNVERIFIED_EXTERNAL_DATA' },
      displayName: { source: 'state_sync.contact.full_name', trust: 'UNVERIFIED_EXTERNAL_DATA' },
      sourceStatus: { source: 'state_sync.action', trust: 'PROVIDER_REPORTED' },
    },
  });
}

async function persistMessage(db: SupabaseClient, context: {
  organizationId: string; connectionId: string; occurredAt: string; sourceEventId: string;
}, input: {
  message: JsonObject; contactPhone: unknown; direction: 'INBOUND' | 'OUTBOUND';
  origin: 'HISTORY' | 'BUSINESS_APP_ECHO'; threadId?: string | null; sync?: JsonObject;
}): Promise<void> {
  const messageId = textValue(input.message.id);
  const stableId = messageId ?? sourceId('derived', { thread: input.threadId ?? null, message: input.message });
  const timestamp = isoTimestamp(input.message.timestamp, context.occurredAt);
  const contact = phoneIdentity(input.contactPhone);
  const normalized = {
    providerMessageId: messageId,
    conversationExternalId: input.threadId ?? (contact?.externalId ?? null),
    contactExternalId: contact?.externalId ?? null,
    contactPhoneE164: contact?.phoneE164 ?? null,
    direction: input.direction,
    origin: input.origin,
    message: messageContent(input.message),
    occurredAt: timestamp,
    historySync: input.sync ?? null,
  };
  const sourceRecordId = await persistSource(db, {
    ...context, occurredAt: timestamp, resourceKey: 'whatsapp_messages',
    externalRecordId: 'wamid:' + stableId, entityType: 'ACTIVITY',
    rawPayload: { message: input.message, threadId: input.threadId ?? null, origin: input.origin, sync: input.sync ?? null },
    normalized,
    fieldProvenance: {
      providerMessageId: { source: 'message.id', trust: 'PROVIDER_REPORTED' },
      contactExternalId: { source: 'history.thread.id_or_message.to', trust: 'UNVERIFIED_EXTERNAL_DATA' },
      direction: { source: 'webhook_field_and_message_participants', trust: 'DERIVED' },
      occurredAt: { source: 'message.timestamp', trust: 'PROVIDER_REPORTED' },
    },
  });
  const contactId = await upsertCommunicationContact(db, {
    organizationId: context.organizationId, connectionId: context.connectionId,
    phone: input.contactPhone, sourceStatus: 'PRESENT',
  });
  const content = messageContent(input.message);
  const messageType = textValue(input.message.type) ?? 'unknown';
  const { error: communicationError } = await db.from('communication_messages').upsert({
    organization_id: context.organizationId,
    connection_id: context.connectionId,
    contact_id: contactId,
    channel: 'WHATSAPP',
    direction: input.direction,
    provider_message_id: stableId,
    message_type: messageType,
    text_body: textValue(content.text),
    content,
    delivery_status: input.direction === 'INBOUND' ? 'RECEIVED' : input.origin === 'BUSINESS_APP_ECHO' ? 'SENT' : 'UNKNOWN',
    occurred_at: timestamp,
    provenance: {
      provider: PROVIDER, source_record_id: sourceRecordId, source_event_id: context.sourceEventId,
      origin: input.origin, thread_id: input.threadId ?? null, history_sync: input.sync ?? null,
      trust_status: 'UNVERIFIED_EXTERNAL_EVIDENCE', transformation_version: TRANSFORMATION_VERSION,
    },
    updated_at: new Date().toISOString(),
  }, { onConflict: 'connection_id,provider_message_id' });
  if (communicationError) throw new Error('WHATSAPP_COMMUNICATION_MESSAGE_PERSIST_FAILED');
  if (contact) {
    await persistContact(db, { ...context, occurredAt: timestamp, sourceEventId: context.sourceEventId + ':contact:' + contact.externalId }, {
      phone: input.contactPhone, raw: { source: input.origin, threadId: input.threadId ?? null, messageId: stableId },
    });
  }
}

export type WhatsAppCoexistenceField = 'history' | 'smb_app_state_sync' | 'smb_message_echoes';

/** Converts Meta's three Coexistence webhook families into tenant-bound source evidence.
 * Safe to invoke for every delivery: source observations are unique by provider event identity.
 */
export async function projectWhatsAppCoexistenceWebhook(db: SupabaseClient, input: {
  organizationId: string; connectionId: string; field: WhatsAppCoexistenceField;
  value: JsonObject; receivedAt?: string;
}): Promise<{ contacts: number; messages: number; skipped: number }> {
  const receivedAt = input.receivedAt ?? new Date().toISOString();
  const counts = { contacts: 0, messages: 0, skipped: 0 };
  const base = { organizationId: input.organizationId, connectionId: input.connectionId, occurredAt: receivedAt };

  if (input.field === 'smb_app_state_sync') {
    const items = Array.isArray(input.value.state_sync) ? input.value.state_sync : [];
    for (let index = 0; index < items.length; index += 1) {
      const item = object(items[index]);
      if (item.type !== 'contact' || !isRecordValue(item.contact)) { counts.skipped += 1; continue; }
      const contact = object(item.contact);
      const timestamp = isoTimestamp(object(item.metadata).timestamp, receivedAt);
      const eventId = sourceId('state-sync', { contact, action: item.action, timestamp });
      await persistContact(db, { ...base, occurredAt: timestamp, sourceEventId: eventId }, {
        phone: contact.phone_number, name: contact.full_name ?? contact.first_name,
        action: item.action, raw: item,
      });
      if (phoneIdentity(contact.phone_number)) counts.contacts += 1; else counts.skipped += 1;
    }
  }

  if (input.field === 'history') {
    const chunks = Array.isArray(input.value.history) ? input.value.history : [];
    for (const chunkValue of chunks) {
      const chunk = object(chunkValue);
      const metadata = object(chunk.metadata);
      const sync = { phase: metadata.phase ?? null, chunkOrder: metadata.chunk_order ?? null, progress: metadata.progress ?? null };
      const threads = Array.isArray(chunk.threads) ? chunk.threads : [];
      for (const threadValue of threads) {
        const thread = object(threadValue);
        const threadId = textValue(thread.id);
        if (!threadId) { counts.skipped += 1; continue; }
        const messages = Array.isArray(thread.messages) ? thread.messages : [];
        const echoes = Array.isArray(thread.message_echoes) ? thread.message_echoes : [];
        for (const messageValue of messages) {
          const message = object(messageValue);
          if (!textValue(message.id) && !textValue(message.timestamp)) { counts.skipped += 1; continue; }
          const direction = message.from === threadId ? 'INBOUND' : 'OUTBOUND';
          const occurredAt = isoTimestamp(message.timestamp, receivedAt);
          const eventId = sourceId('history-message', { threadId, id: message.id ?? null, timestamp: message.timestamp ?? null, message });
          await persistMessage(db, { ...base, occurredAt, sourceEventId: eventId }, {
            message, contactPhone: threadId, direction, origin: 'HISTORY', threadId, sync,
          });
          counts.messages += 1;
        }
        for (const messageValue of echoes) {
          const message = object(messageValue);
          if (!textValue(message.id)) { counts.skipped += 1; continue; }
          const occurredAt = isoTimestamp(message.timestamp, receivedAt);
          const eventId = sourceId('history-echo', { threadId, id: message.id });
          await persistMessage(db, { ...base, occurredAt, sourceEventId: eventId }, {
            message, contactPhone: threadId, direction: 'OUTBOUND', origin: 'HISTORY', threadId, sync,
          });
          counts.messages += 1;
        }
      }
    }
  }

  if (input.field === 'smb_message_echoes') {
    const echoes = Array.isArray(input.value.message_echoes) ? input.value.message_echoes : [];
    for (const messageValue of echoes) {
      const message = object(messageValue);
      if (!textValue(message.id) || !textValue(message.to)) { counts.skipped += 1; continue; }
      const occurredAt = isoTimestamp(message.timestamp, receivedAt);
      await persistMessage(db, { ...base, occurredAt, sourceEventId: message.id as string }, {
        message, contactPhone: message.to, direction: 'OUTBOUND', origin: 'BUSINESS_APP_ECHO',
      });
      counts.messages += 1;
    }
  }
  return counts;
}

function isRecordValue(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
