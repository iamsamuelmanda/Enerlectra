import test from 'node:test';
import assert from 'node:assert/strict';
import { projectWhatsAppCoexistenceWebhook } from '../server/src/services/whatsappCoexistenceProjection.ts';

const org = '11111111-1111-4111-8111-111111111111';
const connection = '22222222-2222-4222-8222-222222222222';

function fakeDb() {
  const sources = new Map();
  const observations = new Set();
  const contacts = new Map();
  const messages = new Map();
  const calls = [];
  return {
    calls,
    contacts,
    messages,
    from(table) {
      return {
        upsert(row) {
          calls.push({ table, operation: 'upsert', row });
          if (table === 'integration_source_records') {
            const key = [row.organization_id, row.connection_id, row.resource_key, row.external_record_id].join(':');
            sources.set(key, sources.get(key) ?? 'source-' + sources.size);
            return { select() { return { single: async () => ({ data: { id: sources.get(key) }, error: null }) }; } };
          }
          if (table === 'communication_contacts') {
            const key = [row.connection_id, row.channel, row.external_contact_id].join(':');
            contacts.set(key, contacts.get(key) ?? 'contact-' + contacts.size);
            return { select() { return { single: async () => ({ data: { id: contacts.get(key) }, error: null }) }; } };
          }
          if (table === 'communication_messages') {
            const key = [row.connection_id, row.provider_message_id].join(':');
            messages.set(key, row);
            return Promise.resolve({ error: null });
          }
          return Promise.resolve({ error: null });
        },
        insert(row) {
          calls.push({ table, operation: 'insert', row });
          const key = [row.organization_id, row.source_record_id, row.field_provenance.source_event_id].join(':');
          if (observations.has(key)) return Promise.resolve({ error: { code: '23505' } });
          observations.add(key);
          return Promise.resolve({ error: null });
        },
      };
    },
  };
}

test('state sync contacts become unverified tenant-scoped CUSTOMER source evidence', async () => {
  const db = fakeDb();
  const result = await projectWhatsAppCoexistenceWebhook(db, {
    organizationId: org, connectionId: connection, field: 'smb_app_state_sync',
    value: { state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Amina', phone_number: '+260971234567' }, metadata: { timestamp: '1794560000' } }] },
  });
  assert.equal(result.contacts, 1);
  const source = db.calls.find(x => x.table === 'integration_source_records');
  assert.equal(source.row.organization_id, org);
  assert.equal(source.row.entity_type, 'CUSTOMER');
  assert.equal(source.row.current_normalized.phoneE164, '+260971234567');
  assert.equal(source.row.current_normalized.sourceStatus, 'PRESENT');
  const observation = db.calls.find(x => x.table === 'integration_record_observations');
  assert.equal(observation.row.field_provenance.epistemicStatus, 'UNVERIFIED_EXTERNAL_EVIDENCE');
  const communicationContact = db.calls.find(x => x.table === 'communication_contacts');
  assert.equal(communicationContact.row.verification_status, undefined);
  assert.equal(communicationContact.row.channel, 'WHATSAPP');
});

test('history threads normalize inbound/outbound messages as ACTIVITY evidence with chunk metadata', async () => {
  const db = fakeDb();
  const result = await projectWhatsAppCoexistenceWebhook(db, {
    organizationId: org, connectionId: connection, field: 'history',
    value: { history: [{ metadata: { phase: 'DAY_0', chunk_order: 2, progress: '50' }, threads: [{ id: '260971234567', messages: [
      { id: 'wamid.in', from: '260971234567', timestamp: '1794560000', type: 'text', text: { body: 'Need a solar repair' } },
      { id: 'wamid.out', from: '260970000000', timestamp: '1794560001', type: 'text', text: { body: 'We can help' } },
    ] }] }] },
  });
  assert.equal(result.messages, 2);
  const records = db.calls.filter(x => x.table === 'integration_source_records' && x.row.resource_key === 'whatsapp_messages');
  assert.equal(records.length, 2);
  assert.equal(records[0].row.entity_type, 'ACTIVITY');
  assert.equal(records[0].row.current_normalized.direction, 'INBOUND');
  assert.equal(records[0].row.current_normalized.historySync.chunkOrder, 2);
  assert.equal(records[1].row.current_normalized.direction, 'OUTBOUND');
  const messages = [...db.messages.values()];
  assert.equal(messages.length, 2);
  assert.equal(messages[0].direction, 'INBOUND');
  assert.equal(messages[0].text_body, 'Need a solar repair');
  assert.equal(messages[1].direction, 'OUTBOUND');
  assert.equal(messages[1].delivery_status, 'UNKNOWN');
  assert.ok(messages.every(message => message.contact_id));
});

test('Business App echoes are outbound activity evidence and duplicate delivery is safe', async () => {
  const db = fakeDb();
  const input = {
    organizationId: org, connectionId: connection, field: 'smb_message_echoes',
    value: { message_echoes: [{ id: 'wamid.echo', from: '260970000000', to: '260971234567', timestamp: '1794560000', type: 'text', text: { body: 'Invoice sent' } }] },
  };
  const first = await projectWhatsAppCoexistenceWebhook(db, input);
  const second = await projectWhatsAppCoexistenceWebhook(db, input);
  assert.equal(first.messages, 1);
  assert.equal(second.messages, 1);
  const messageRecords = db.calls.filter(x => x.table === 'integration_source_records' && x.row.resource_key === 'whatsapp_messages');
  assert.equal(messageRecords.length, 2);
  assert.ok(messageRecords.every(x => x.row.organization_id === org));
  const observations = db.calls.filter(x => x.table === 'integration_record_observations');
  // Each delivery attempts one message observation and one contact observation.
  // The second delivery is rejected by the unique source-event constraint, so no duplicate
  // evidence is created; the mock records both successful and duplicate insert attempts.
  assert.equal(observations.length, 4);
  assert.equal(new Set(observations.map(x => x.row.field_provenance.source_event_id)).size, 2);
  assert.equal(observations[0].row.normalized_payload.direction, 'OUTBOUND');
  assert.equal(db.messages.size, 1);
  assert.equal([...db.messages.values()][0].delivery_status, 'SENT');
});

test('malformed state sync items are skipped without inventing contact identities', async () => {
  const db = fakeDb();
  const result = await projectWhatsAppCoexistenceWebhook(db, {
    organizationId: org, connectionId: connection, field: 'smb_app_state_sync',
    value: { state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'No phone' } }, { type: 'unknown' }] },
  });
  assert.deepEqual(result, { contacts: 0, messages: 0, skipped: 2 });
});
