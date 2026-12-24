import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveIntegrationEvent } from '../server/src/services/integrationEventInbox.ts';

const base = {
  organizationId: '123e4567-e89b-42d3-a456-426614174000',
  connectorKey: 'generic.partner',
  sourceEventId: 'evt-001',
  eventType: 'service.payment_status_changed',
  occurredAt: '2026-11-04T10:00:00.000Z',
  correlationId: '123e4567-e89b-42d3-a456-426614174001',
  payload: { reference: 'ref-1', state: 'PENDING' },
  provenance: { adapterVersion: '1', source: 'partner-api' },
};

function mockDb({ inserted = null, existing = null, insertError = null, lookupError = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      assert.equal(table, 'integration_event_inbox');
      return {
        upsert(row, options) {
          calls.push({ operation: 'upsert', row, options });
          return { select() { return { maybeSingle: async () => ({ data: inserted, error: insertError }) }; } };
        },
        select() {
          const filters = {};
          const query = {
            eq(key, value) { filters[key] = value; return query; },
            maybeSingle: async () => {
              calls.push({ operation: 'lookup', filters });
              return { data: existing, error: lookupError };
            },
          };
          return query;
        },
      };
    },
  };
}

test('integration inbox stores normalized signals under trusted tenant and connector identity', async () => {
  const record = { id: 'inbox-1', organization_id: base.organizationId, connector_key: base.connectorKey, source_event_id: base.sourceEventId, event_type: base.eventType, status: 'RECEIVED', received_at: base.occurredAt };
  const db = mockDb({ inserted: record });
  const result = await receiveIntegrationEvent(db, base);
  assert.equal(result.duplicate, false);
  assert.equal(result.record.id, 'inbox-1');
  assert.equal(db.calls[0].row.organization_id, base.organizationId);
  assert.equal(db.calls[0].options.ignoreDuplicates, true);
});

test('duplicate external delivery returns existing state without overwriting it', async () => {
  const record = { id: 'inbox-existing', organization_id: base.organizationId, connector_key: base.connectorKey, source_event_id: base.sourceEventId, event_type: base.eventType, status: 'PROCESSED', received_at: base.occurredAt };
  const db = mockDb({ existing: record });
  const result = await receiveIntegrationEvent(db, base);
  assert.equal(result.duplicate, true);
  assert.equal(result.record.status, 'PROCESSED');
  assert.equal(db.calls.length, 2);
  assert.equal(db.calls[1].filters.organization_id, base.organizationId);
});

test('rejects untrusted tenant and malformed source identifiers before database access', async () => {
  const db = mockDb();
  await assert.rejects(receiveIntegrationEvent(db, { ...base, organizationId: 'org-from-request' }), /TRUSTED_ORGANIZATION_ID_REQUIRED/);
  await assert.rejects(receiveIntegrationEvent(db, { ...base, sourceEventId: '' }), /INVALID_SOURCE_EVENT_ID/);
  assert.equal(db.calls.length, 0);
});

test('rejects oversized payloads and invalid timestamps', async () => {
  const db = mockDb();
  await assert.rejects(receiveIntegrationEvent(db, { ...base, occurredAt: 'not-a-date' }), /INVALID_EVENT_TIMESTAMP/);
  await assert.rejects(receiveIntegrationEvent(db, { ...base, payload: { content: 'x'.repeat(270 * 1024) } }), /INTEGRATION_EVENT_TOO_LARGE/);
  assert.equal(db.calls.length, 0);
});

test('fails closed when persistence or idempotency lookup fails', async () => {
  const writeDb = mockDb({ insertError: new Error('db down') });
  await assert.rejects(receiveIntegrationEvent(writeDb, base), /INTEGRATION_EVENT_PERSISTENCE_FAILED/);
  const lookupDb = mockDb();
  await assert.rejects(receiveIntegrationEvent(lookupDb, base), /INTEGRATION_EVENT_IDEMPOTENCY_LOOKUP_FAILED/);
});
