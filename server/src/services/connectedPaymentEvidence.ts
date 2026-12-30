type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Row : {};
const collectionStatuses: ReadonlySet<unknown> = new Set(['pending', 'successful', 'failed', 'pay-offline']);

/**
 * Describe what a tenant-bound event establishes. This is reasoning context,
 * not a verification receipt, matching decision or source of write authority.
 * It uses only connector-owned status metadata, never prose or raw payload.
 */
export function classifyConnectedPaymentEvidence(connection: Row, occurrence: Row, record: Row) {
  if (connection.status !== 'ACTIVE' || !record.id || record.id !== occurrence.source_record_id ||
      record.connection_id !== connection.id || occurrence.connection_id !== connection.id) return null;

  if (occurrence.source_table === 'communication_messages') {
    return record.direction === 'INBOUND' ? { kind: 'MESSAGE_REPORT_ONLY' } as const : null;
  }
  if (!['LENCO_MOBILE_MONEY', 'PAWAPAY_MOBILE_MONEY'].includes(String(connection.provider_key)) ||
      occurrence.source_table !== 'integration_mobile_money_collections') return null;
  // CREATED is a local reservation. It does not report a provider result.
  if (occurrence.activity_type !== 'MOBILE_MONEY_COLLECTION_STATUS_CHANGED') return null;
  const payload = row(occurrence.payload);
  if (payload.collectionId !== record.id ||
      !collectionStatuses.has(record.status) || payload.status !== record.status ||
      (record.status === 'successful' && (typeof record.provider_reference !== 'string' || !record.provider_reference.trim() ||
        typeof record.completed_at !== 'string' || !Number.isFinite(Date.parse(record.completed_at))))) {
    return { kind: 'COLLECTION_STATUS_NOT_CURRENTLY_CORROBORATED' } as const;
  }
  return {
    kind: 'PROVIDER_COLLECTION_STATUS_ONLY',
    collectionId: record.id,
    status: record.status,
  } as const;
}
