import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWhatsAppContactIdentity, persistWhatsAppContactSourceRecord } from '../server/src/services/whatsappContactIdentityBridge.ts';

const message = { id: 'wamid.test-001', from: '260971234567', timestamp: '1794560000', type: 'text', text: { body: 'Our solar installation stopped producing electricity.' } };

test('Meta global sender ID is normalized without guessing a national country code', () => {
  const identity = normalizeWhatsAppContactIdentity({ message, contacts: [{ wa_id: '260971234567', profile: { name: 'Amina' } }] });
  assert.equal(identity.externalRecordId, 'wa:260971234567');
  assert.equal(identity.normalized.phoneE164, '+260971234567');
  assert.equal(identity.normalized.displayName, 'Amina');
  assert.equal(identity.fieldProvenance.phoneE164.trust, 'UNVERIFIED_EXTERNAL_DATA');
});

test('local-format sender IDs do not become guessed E.164 identities', () => {
  const identity = normalizeWhatsAppContactIdentity({ message: { ...message, from: '0971234567' } });
  assert.equal(identity.normalized.phoneE164, null);
});

test('bridge persists tenant-bound CUSTOMER source and unverified source-attributed observation', async () => {
  const calls = [];
  const db = { from(table) {
    return {
      upsert(row, options) { calls.push({ operation: 'upsert', table, row, options }); return {
        select(columns) { calls.push({ operation: 'select', table, columns }); return { single: async () => ({ data: { id: 'source-record-1' }, error: null }) }; },
      }; },
      insert(row) { calls.push({ operation: 'insert', table, row }); return Promise.resolve({ error: null }); },
    };
  } };
  const result = await persistWhatsAppContactSourceRecord(db, {
    organizationId: '11111111-1111-4111-8111-111111111111',
    connectionId: '22222222-2222-4222-8222-222222222222',
    sourceEventId: message.id, occurredAt: '2026-11-13T09:00:00.000Z', message,
    contacts: [{ wa_id: '260971234567', profile: { name: 'Amina' } }],
    metadata: { phone_number_id: 'business-number-1' },
  });
  assert.deepEqual(result, { sourceRecordId: 'source-record-1', duplicateObservation: false });
  const source = calls.find(call => call.operation === 'upsert' && call.table === 'integration_source_records');
  assert.equal(source.row.organization_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(source.row.connection_id, '22222222-2222-4222-8222-222222222222');
  assert.equal(source.row.entity_type, 'CUSTOMER');
  assert.equal(source.row.current_normalized.phoneE164, '+260971234567');
  const observation = calls.find(call => call.operation === 'insert' && call.table === 'integration_record_observations');
  assert.equal(observation.row.field_provenance.source, 'WHATSAPP_BUSINESS');
  assert.equal(observation.row.field_provenance.source_event_id, message.id);
  assert.equal(observation.row.field_provenance.epistemicStatus, 'UNVERIFIED_EXTERNAL_EVIDENCE');
  assert.equal(observation.row.raw_payload.message.text.body, message.text.body);
});

test('bridge rejects missing trusted tenant provenance', async () => {
  await assert.rejects(persistWhatsAppContactSourceRecord({}, {
    organizationId: 'invalid', connectionId: '22222222-2222-4222-8222-222222222222',
    sourceEventId: message.id, occurredAt: '2026-11-13T09:00:00.000Z', message,
  }), /WHATSAPP_ORGANIZATION_ID_INVALID/);
});

test('signed WhatsApp ingress invokes the durable identity bridge and migration fences duplicate observations', async () => {
  const fs = await import('node:fs/promises');
  const route = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  const migration = await fs.readFile(new URL('../supabase/v2/migrations/132_whatsapp_contact_identity_bridge.sql', import.meta.url), 'utf8');
  assert.match(route, /persistWhatsAppContactSourceRecord\(serviceDb/);
  assert.match(route, /connection\.organization_id/);
  assert.match(route, /connection\.id/);
  assert.match(route, /sourceEventId: message\.id/);
  assert.match(migration, /create unique index if not exists integration_record_observations_whatsapp_event_uidx/i);
  assert.match(migration, /field_provenance ->> 'source_event_id'/);
});


test('real identity worker proposes exact matches and opens review for ambiguous WhatsApp customers', async () => {
  const { processPendingIntegrationIdentityJobs } = await import('../server/src/services/integrationIdentityResolutionWorker.ts');
  const jobs = [
    { id: 'job-exact', organization_id: '11111111-1111-4111-8111-111111111111', source_record_id: 'source-exact', source_payload_hash: 'a'.repeat(64), attempt_count: 0 },
    { id: 'job-ambiguous', organization_id: '11111111-1111-4111-8111-111111111111', source_record_id: 'source-ambiguous', source_payload_hash: 'b'.repeat(64), attempt_count: 0 },
  ];
  const sources = new Map([
    ['source-exact', { id: 'source-exact', entity_type: 'CUSTOMER', connection_id: 'connection-1', current_payload_hash: 'a'.repeat(64), current_normalized: { phoneE164: '+260961111111' } }],
    ['source-ambiguous', { id: 'source-ambiguous', entity_type: 'CUSTOMER', connection_id: 'connection-1', current_payload_hash: 'b'.repeat(64), current_normalized: { phoneE164: '+260971234567' } }],
  ]);
  const candidates = {
    '+260961111111': [{ id: 'customer-exact', phone: '+260961111111', email: null }],
    '+260971234567': [
      { id: 'customer-ambiguous-a', phone: '+260971234567', email: null },
      { id: 'customer-ambiguous-b', phone: '+260971234567', email: null },
    ],
  };
  const links = [];
  const cases = [];
  const finalized = [];

  class Query {
    constructor(db, table) { this.db = db; this.table = table; this.filters = {}; this.operation = 'select'; this.values = null; }
    select() { this.operation = 'select'; return this; }
    eq(key, value) { this.filters[key] = value; return this; }
    in(key, value) { this.filters[key] = value; return this; }
    limit() { return this; }
    update(values) { this.operation = 'update'; this.values = values; return this; }
    upsert(values) { this.operation = 'upsert'; this.values = values; return this; }
    insert(values) { this.operation = 'insert'; this.values = values; return this; }
    maybeSingle() { return Promise.resolve(this.db.resolve(this, true)); }
    single() { return Promise.resolve(this.db.resolve(this, true)); }
    then(resolve, reject) { return Promise.resolve(this.db.resolve(this, false)).then(resolve, reject); }
  }
  const db = {
    from(table) { return new Query(this, table); },
    async rpc(name, args) {
      if (name === 'claim_integration_identity_resolution_jobs') return { data: jobs, error: null };
      if (name === 'find_customer_identity_candidates') return { data: candidates[args.p_phone] ?? [], error: null };
      throw new Error('UNEXPECTED_RPC_' + name);
    },
    resolve(query, single) {
      const orgId = '11111111-1111-4111-8111-111111111111';
      if (query.table === 'integration_source_records' && query.operation === 'select') {
        const source = sources.get(query.filters.id);
        return { data: source ?? null, error: null };
      }
      if (query.table === 'integration_identity_links' && query.operation === 'select') return { data: [], error: null };
      if (query.table === 'integration_reconciliation_cases' && query.operation === 'select') return { data: [], error: null };
      if (query.table === 'integration_identity_links' && query.operation === 'update') return { data: null, error: null };
      if (query.table === 'integration_identity_links' && query.operation === 'upsert') {
        links.push(query.values);
        return { data: query.values, error: null };
      }
      if (query.table === 'integration_reconciliation_cases' && query.operation === 'insert') {
        cases.push(query.values);
        return { data: query.values, error: null };
      }
      if (query.table === 'integration_identity_resolution_jobs' && query.operation === 'update') {
        finalized.push({ ...query.filters, ...query.values });
        return { data: null, error: null };
      }
      return { data: single ? null : [], error: null };
    },
  };

  const result = await processPendingIntegrationIdentityJobs(db, '11111111-1111-4111-8111-111111111111', 10);
  assert.deepEqual(result, { claimed: 2, completed: 2, failed: 0 });
  assert.equal(links.length, 1);
  assert.equal(links[0].canonical_entity_id, 'customer-exact');
  assert.equal(links[0].status, 'PROPOSED');
  assert.equal(links[0].evidence.requiresHumanConfirmation, true);
  assert.equal(cases.length, 1);
  assert.equal(cases[0].conflict_kind, 'IDENTITY_AMBIGUITY');
  assert.equal(cases[0].status, 'OPEN');
  assert.equal(finalized.length, 2);
  assert.equal([...links, ...cases].some(item => item.status === 'CONFIRMED'), false);
});

test('WhatsApp event provenance directly references its tenant-bound contact source record in Ellie evidence', async () => {
  const fs = await import('node:fs/promises');
  const ingress = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  const ellie = await fs.readFile(new URL('../server/src/routes/ellie.ts', import.meta.url), 'utf8');
  const connectedEvidence = await fs.readFile(new URL('../server/src/services/connectedProviderEvidence.ts', import.meta.url), 'utf8');
  const projection = await fs.readFile(new URL('../supabase/v2/migrations/069_atomic_integration_event_projection.sql', import.meta.url), 'utf8');
  assert.match(ingress, /sourceRecordId: contactSource\.sourceRecordId/);
  assert.match(projection, /inbox\.provenance \|\| jsonb_build_object/);
  assert.match(connectedEvidence, /sourceRecordId: String\(record\.id\)/);
  assert.match(ellie, /sourceRecordId: typeof \(e\.provenance as any\)\?\.sourceRecordId/);
  assert.match(ellie, /sourceRecordId: typeof \(o\.provenance as any\)\?\.sourceRecordId/);
});

test('Ellie resolves event and observation resources only through a confirmed linked WhatsApp customer identity', async () => {
  const fs = await import('node:fs/promises');
  const ellie = await fs.readFile(new URL('../server/src/routes/ellie.ts', import.meta.url), 'utf8');
  assert.match(ellie, /eventSourceRecordId \? identityBySource\.get\(eventSourceRecordId\) : null/);
  assert.match(ellie, /observationSourceRecordId \? identityBySource\.get\(observationSourceRecordId\) : null/);
  assert.match(ellie, /eventIdentity\?\.status === 'CONFIRMED'/);
  assert.match(ellie, /observationIdentity\?\.status === 'CONFIRMED'/);
  assert.match(ellie, /can\('customer\.read'\)[\s\S]{0,150}linkedEventCustomerId/);
  assert.match(ellie, /can\('customer\.read'\)[\s\S]{0,150}linkedObservationCustomerId/);
});


test('Meta webhook subscription verification uses a dedicated app-level token before any customer connection exists', async () => {
  const fs = await import('node:fs/promises');
  const ingress = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  const handler = ingress.split("router.get('/whatsapp/webhook'")[1]?.split("router.post('/whatsapp/webhook'")[0] ?? '';
  assert.match(handler, /process\.env\.BYOC_WHATSAPP_VERIFY_TOKEN/);
  assert.match(handler, /timingSafeEqual\(/);
  assert.match(handler, /send\(challenge\)/);
  assert.doesNotMatch(handler, /from\('integration_connections'\)/);
  assert.doesNotMatch(handler, /decryptConnectorCredentials/);
  assert.match(ingress, /process\.env\.BYOC_WHATSAPP_APP_SECRET/);
});
