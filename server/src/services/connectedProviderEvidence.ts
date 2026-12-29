import { getMarketplaceProvider } from './integrationMarketplaceCatalog.js';

type ConnectedSourceRecord = {
  id: string;
  connection_id: string;
  resource_key: string;
  external_record_id: string;
  entity_type: string | null;
  source_uri: string | null;
  current_normalized: Record<string, unknown> | null;
  last_seen_at: string;
};

type ConnectedIdentity = {
  status: string;
  canonical_entity_type: string;
  canonical_entity_id: string;
  confidence?: number | null;
};

const PROVIDER_FIELDS: Record<string, { permission: string; fields: string[]; catalogueKey: string; providerKey: string; requiredScopes: string[] }> = {
  gmail_messages: {
    permission: 'communication.read',
    fields: ['subject', 'from', 'to', 'date', 'snippet', 'threadId'],
    catalogueKey: 'gmail_read', providerKey: 'GOOGLE_WORKSPACE', requiredScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  },
  whatsapp_messages: {
    permission: 'communication.read',
    fields: ['direction', 'origin', 'occurredAt', 'message'],
    catalogueKey: 'inbound_messages', providerKey: 'WHATSAPP_BUSINESS', requiredScopes: ['whatsapp_business_messaging'],
  },
  google_drive_files: {
    permission: 'organization.read',
    fields: ['name', 'mimeType', 'modifiedTime', 'webViewLink', 'description', 'resourceKind'],
    catalogueKey: 'drive_file_access', providerKey: 'GOOGLE_WORKSPACE', requiredScopes: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.readonly'],
  },
  // Spreadsheet cell values are deliberately excluded from Ellie context.
  google_sheets: {
    permission: 'organization.read',
    fields: ['name', 'mimeType', 'modifiedTime', 'webViewLink', 'description', 'resourceKind', 'firstSheetTitle'],
    catalogueKey: 'sheets_read', providerKey: 'GOOGLE_WORKSPACE', requiredScopes: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/drive.readonly'],
  },
};

function safeString(value: unknown, max = 500): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

function safeProviderMessage(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const message = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const key of ['type', 'text', 'caption', 'mimeType', 'filename']) {
    const field = safeString(message[key], 500);
    if (field) result[key] = field;
  }
  return Object.keys(result).length ? result : undefined;
}

export function projectConnectedProviderEvidence(
  records: readonly ConnectedSourceRecord[],
  providerByConnection: ReadonlyMap<string, string>,
  configurationByConnection: ReadonlyMap<string, Record<string, unknown>>,
  identityBySource: ReadonlyMap<string, ConnectedIdentity>,
  permissions: readonly string[],
) {
  const granted = new Set(permissions);
  return records.flatMap((record) => {
    const resourceKey = String(record.resource_key ?? '');
    const sourceProvider = providerByConnection.get(String(record.connection_id));
    // A planned descriptor never upgrades arbitrary generic records into provider evidence.
    if (sourceProvider && getMarketplaceProvider(sourceProvider)?.availability === 'COMING_SOON') return [];
    // Gmail and WhatsApp history are represented by the channel-neutral communication projection.
    // Unbound spreadsheet snapshots contain reported values, not authenticated payment or device evidence.
    if (resourceKey === 'gmail_messages' || resourceKey === 'whatsapp_messages' || resourceKey === 'google_sheets') return [];
    const providerRule = PROVIDER_FIELDS[resourceKey];
    if (providerRule) {
      const connectionId = String(record.connection_id);
      const providerKey = providerByConnection.get(connectionId);
      const configuration = configurationByConnection.get(connectionId) ?? {};
      const grantedScopes = Array.isArray(configuration.granted_provider_scopes)
        ? configuration.granted_provider_scopes.filter((scope): scope is string => typeof scope === 'string') : [];
      const marketplaceCapability = providerKey === providerRule.providerKey
        ? getMarketplaceProvider(providerKey)?.capabilities.find(item => item.key === providerRule.catalogueKey) : undefined;
      if (!marketplaceCapability || marketplaceCapability.availability !== 'AVAILABLE' ||
          (marketplaceCapability.access !== 'READ' && marketplaceCapability.access !== 'INBOUND') ||
          !providerRule.requiredScopes.some(scope => grantedScopes.includes(scope))) return [];
    }
    const entityType = String(record.entity_type ?? '').toUpperCase();
    const source = record.current_normalized && typeof record.current_normalized === 'object'
      ? record.current_normalized : {};
    const entityPermission = entityType === 'CUSTOMER' ? 'customer.read'
      : entityType === 'SITE' ? 'site.read'
      : entityType === 'ASSET' || entityType === 'INSTALLATION' ? 'asset.read'
      : entityType === 'TRANSACTION' ? 'payment.read'
      : entityType === 'ACTIVITY' ? (granted.has('event.read') ? 'event.read' : 'observation.read')
      : null;
    const requiredPermission = providerRule?.permission ?? entityPermission;
    if (!requiredPermission || !granted.has(requiredPermission)) return [];

    const allowedFields = providerRule?.fields ?? (entityType === 'CUSTOMER'
      ? ['name', 'email', 'phone', 'status', 'externalRef', 'segment']
      : entityType === 'SITE'
        ? ['name', 'address', 'status', 'latitude', 'longitude', 'customerRef']
        : entityType === 'ASSET' || entityType === 'INSTALLATION'
          ? ['name', 'assetType', 'manufacturer', 'model', 'serialNumber', 'status', 'installedAt', 'sku', 'quantity', 'warehouse']
          : entityType === 'TRANSACTION'
            ? ['reference', 'amount', 'currency', 'status', 'createdAt', 'paymentMethod']
            : ['eventType', 'summary', 'description', 'status', 'occurredAt']);
    const normalized: Record<string, unknown> = {};
    for (const key of allowedFields) {
      if (key === 'message' && resourceKey === 'whatsapp_messages') {
        const message = safeProviderMessage(source.message);
        if (message) normalized.message = message;
        continue;
      }
      const value = source[key];
      if (typeof value === 'string') normalized[key] = value.slice(0, 500);
      else if (typeof value === 'number' || typeof value === 'boolean') normalized[key] = value;
    }
    const messageText = resourceKey === 'whatsapp_messages' && normalized.message && typeof normalized.message === 'object'
      ? (normalized.message as Record<string, unknown>).text
      : undefined;
    const summary = [source.subject, messageText, source.name, source.title, source.summary, source.description, source.sku, source.status]
      .find((value) => typeof value === 'string' && value.trim().length > 0);
    const identity = identityBySource.get(String(record.id));
    const confirmedIdentity = identity?.status === 'CONFIRMED' ? identity : undefined;
    const sourceUri = safeString(record.source_uri, 500);
    return [{
      id: 'connected:' + String(record.id),
      type: 'CONNECTED_SOURCE_RECORD',
      summary: typeof summary === 'string' ? summary.trim().slice(0, 500) : entityType + ' record from connected provider',
      occurredAt: safeString(source.occurredAt) ?? record.last_seen_at,
      resourceId: confirmedIdentity ? String(confirmedIdentity.canonical_entity_id) : undefined,
      provenance: {
        source: 'CONNECTED_PROVIDER',
        providerKey: providerByConnection.get(String(record.connection_id)) ?? 'UNKNOWN',
        connectionId: String(record.connection_id),
        sourceRecordId: String(record.id),
        externalRecordId: String(record.external_record_id),
        sourceUri: sourceUri ? sourceUri.replace(/[?#].*$/, '').slice(0, 500) : null,
        lastSeenAt: record.last_seen_at,
      },
      metadata: {
        entityType,
        sourceTrust: 'UNTRUSTED_EXTERNAL_DATA',
        contextUse: 'FACTUAL_EVIDENCE_ONLY',
        resourceKey,
        normalized,
        identityStatus: confirmedIdentity ? 'CONFIRMED' : identity?.status ?? 'UNRESOLVED',
        canonicalEntityType: confirmedIdentity?.canonical_entity_type,
        identityConfidence: confirmedIdentity?.confidence ?? undefined,
      },
    }];
  });
}

type CommunicationMessage = {
  id: string;
  connection_id: string | null;
  contact_id: string | null;
  channel: string;
  direction: string;
  provider_message_id: string | null;
  message_type: string;
  text_body: string | null;
  content: Record<string, unknown> | null;
  delivery_status: string;
  occurred_at: string;
  provenance: Record<string, unknown> | null;
};
type CommunicationContact = {
  id: string;
  customer_id: string | null;
  verification_status: string;
  display_name?: string | null;
  external_contact_id?: string | null;
};

export function projectCommunicationMessageEvidence(
  messages: readonly CommunicationMessage[],
  contacts: readonly CommunicationContact[],
  permissions: readonly string[],
) {
  const granted = new Set(permissions);
  if (!granted.has('communication.read')) return [];
  const contactById = new Map(contacts.map(contact => [String(contact.id), contact]));
  return messages.flatMap(message => {
    const provenance = message.provenance && typeof message.provenance === 'object' ? message.provenance : {};
    const source = safeString(provenance.source, 40) ?? 'CONNECTED_PROVIDER';
    const channel = safeString(message.channel, 40)?.toUpperCase() ?? 'UNKNOWN';
    const direction = safeString(message.direction, 20)?.toUpperCase() ?? 'UNKNOWN';
    // The durable channel-neutral projection is the authoritative WhatsApp history.
    if (source !== 'MANUAL' && !['WHATSAPP','EMAIL'].includes(channel)) return [];
    const contact = message.contact_id ? contactById.get(String(message.contact_id)) : undefined;
    const confirmedCustomerId = granted.has('customer.read') && contact?.verification_status === 'VERIFIED'
      ? contact.customer_id ?? undefined : undefined;
    const content = message.content && typeof message.content === 'object' ? message.content : {};
    const body = safeString(message.text_body, 2000) ?? safeString(content.text, 2000);
    const subject = safeString(content.subject, 300);
    const summary = body ?? subject ?? channel + ' ' + direction.toLowerCase() + ' interaction';
    const providerMessageId = safeString(message.provider_message_id, 255);
    const sourceRecordId = safeString(provenance.source_record_id, 100);
    const sourceEventId = safeString(provenance.source_event_id, 150);
    return [{
      id: 'communication:' + String(message.id),
      type: 'COMMUNICATION_MESSAGE',
      summary: summary.slice(0, 500),
      occurredAt: message.occurred_at,
      resourceId: confirmedCustomerId,
      provenance: {
        source: source === 'MANUAL' ? 'MANUAL_COMMUNICATION' : 'CONNECTED_COMMUNICATION',
        channel, direction, messageId: String(message.id),
        providerMessageId, connectionId: message.connection_id ?? undefined,
        sourceRecordId, sourceEventId, deliveryStatus: message.delivery_status,
      },
      metadata: {
        channel, direction, messageType: safeString(message.message_type, 60),
        deliveryStatus: message.delivery_status, subject,
        messageText: body?.slice(0, 2000),
        epistemicStatus: 'REPORTED',
        sourceTrust: source === 'MANUAL' ? 'USER_REPORTED' : 'UNTRUSTED_EXTERNAL_DATA',
        // Who it is with, as the message itself says. Only a verified contact is a known customer.
        contactName: safeString(contact?.display_name, 200) ?? (channel === 'EMAIL' ? safeString(contact?.external_contact_id, 320) : undefined),
        identityStatus: contact?.verification_status ?? 'UNMATCHED',
        customerId: confirmedCustomerId,
        contactId: message.contact_id ?? undefined,
      },
    }];
  });
}
