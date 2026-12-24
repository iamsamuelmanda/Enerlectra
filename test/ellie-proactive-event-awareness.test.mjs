import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadTriggeringEventContext } from '../server/src/services/agentRuntimeWorker.ts';

const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
const store = readFileSync(new URL('../server/src/services/agentRuntimeStore.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/v2/migrations/139_proactive_ellie_event_awareness.sql', import.meta.url), 'utf8');

test('event-triggered runs retain their persisted source context in the worker contract', () => {
  assert.match(store, /input\?: Record<string, unknown>/);
  assert.match(worker, /run\.input/);
  assert.match(worker, /const source=input\.source/);
  assert.match(worker, /const allowed=new Set\(\['integration_event','native_workspace_activity','native_action_activity','execution_receipt','verification','derived_signal','connected_provider_activity'\]\)/);
  assert.match(worker, /inboxEventId/);
  assert.match(worker, /workItemHistoryId/);
});

test('Ellie reloads the canonical triggering event with tenant and provenance checks', () => {
  assert.match(worker, /from\('events'\)[\s\S]*?eq\('organization_id',run\.organization_id\)[\s\S]*?eq\('id',eventId\)/);
  assert.match(worker, /event\.source_observation_id!==observationId/);
  assert.match(worker, /provenance\.inbox_event_id!==inboxEventId/);
  assert.match(worker, /permissions\?\.has\('event\.read'\)/);
  assert.match(worker, /permissions\.has\('observation\.read'\)/);
});

test('the observation and analysis steps carry event awareness into Ellie reasoning', () => {
  assert.match(worker, /triggeringEvent,/);
  assert.match(worker, /eventAwareness/);
  assert.match(worker, /Interpret it using the organisation’s operating model, the available capabilities and the linked work/);
  assert.match(worker, /Treat it as evidence of a change, not proof/);
});

test('new and existing organisations receive one generic proactive event rule', () => {
  assert.match(migration, /event_type='\*'/);
  assert.match(migration, /membership_roles_provision_ellie_event_awareness/);
  assert.match(migration, /organization\.manage/);
  assert.match(migration, /Continuously interpret new operational events/);
  assert.match(migration, /from eligible e[\s\S]*?on conflict/);
  assert.match(migration, /distinct on \(o\.id\)/);
  assert.match(migration, /rule\.event_type=inbox\.event_type or rule\.event_type='\*'/);
  assert.match(migration, /exact_rule\.event_type=inbox\.event_type/);
  assert.match(migration, /refresh_ellie_default_event_awareness_context/);
  assert.match(migration, /operating_model_profiles_refresh_ellie_awareness/);
  assert.match(migration, /organization_capabilities_refresh_ellie_awareness/);
  assert.match(migration, /organization_policies_refresh_ellie_awareness/);
});

test('the default event rule remains observational and uses the fixed guarded plan', () => {
  assert.match(migration, /'OBSERVE_OPERATIONAL_STATE'/);
  assert.match(migration, /'ANALYZE_OPERATIONAL_STATE'/);
  assert.match(migration, /'PLAN_OPERATIONAL_RESPONSE'/);
  assert.match(migration, /'REQUEST_APPROVAL'/);
  assert.match(migration, /'consequenceClass','OBSERVATIONAL'/);
});

test('Ellie loads only the tenant-bound event and its provenance-matched observation', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174010';
  const eventId = '123e4567-e89b-42d3-a456-426614174011';
  const observationId = '123e4567-e89b-42d3-a456-426614174012';
  const inboxEventId = '123e4567-e89b-42d3-a456-426614174013';
  const event = {
    id: eventId, event_type: 'commercial.payment.received', occurred_at: '2026-11-19T12:00:00Z',
    source: 'test.connector', source_observation_id: observationId,
    payload: { resourceType: 'CUSTOMER', resourceId: 'customer-1' },
    provenance: { inbox_event_id: inboxEventId },
  };
  const sourceObservation = {
    id: observationId, source: 'test.connector', observation_type: event.event_type,
    observed_at: event.occurred_at, received_at: event.occurred_at,
    value: event.payload, provenance: { inbox_event_id: inboxEventId }, correlation_id: null,
  };
  const calls = [];
  const db = {
    from(table) {
      const filters = {};
      const query = {
        select() { return query; },
        eq(key, value) { filters[key] = value; return query; },
        maybeSingle: async () => {
          calls.push({ table, filters: { ...filters } });
          return { data: table === 'events' ? event : sourceObservation, error: null };
        },
      };
      return query;
    },
  };
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174014',
    organization_id: organizationId,
    input: { source: 'integration_event', eventId, observationId, inboxEventId },
  }, new Set(['event.read', 'observation.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.deepEqual(result.evidenceRefs, [eventId, observationId]);
  assert.equal(result.event.eventType, event.event_type);
  assert.equal(result.sourceObservation.id, observationId);
  assert.deepEqual(calls.map(call => call.table), ['events', 'observations']);
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});

test('Ellie does not expose triggering event data without event permission', async () => {
  let queried = false;
  const db = { from() { queried = true; throw new Error('must not query'); } };
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174014',
    organization_id: '123e4567-e89b-42d3-a456-426614174010',
    input: {
      source: 'integration_event',
      eventId: '123e4567-e89b-42d3-a456-426614174011',
      observationId: '123e4567-e89b-42d3-a456-426614174012',
      inboxEventId: '123e4567-e89b-42d3-a456-426614174013',
    },
  }, new Set());
  assert.equal(result.status, 'RESTRICTED');
  assert.equal(queried, false);
});

test('Ellie rejects an event whose observation or inbox provenance does not match', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174010';
  const eventId = '123e4567-e89b-42d3-a456-426614174011';
  const observationId = '123e4567-e89b-42d3-a456-426614174012';
  const inboxEventId = '123e4567-e89b-42d3-a456-426614174013';
  const db = {
    from() {
      const query = {
        select() { return query; },
        eq() { return query; },
        maybeSingle: async () => ({
          data: { id: eventId, source_observation_id: observationId, provenance: { inbox_event_id: '123e4567-e89b-42d3-a456-426614174099' } },
          error: null,
        }),
      };
      return query;
    },
  };
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174014',
    organization_id: organizationId,
    input: { source: 'integration_event', eventId, observationId, inboxEventId },
  }, new Set(['event.read', 'observation.read']));
  assert.equal(result.status, 'PROVENANCE_MISMATCH');
});


test('Ellie loads native workspace work history through its own provenance contract', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174010';
  const eventId = '123e4567-e89b-42d3-a456-426614174011';
  const observationId = '123e4567-e89b-42d3-a456-426614174012';
  const workItemHistoryId = '123e4567-e89b-42d3-a456-426614174013';
  const workItemId = '123e4567-e89b-42d3-a456-426614174014';
  const event = {
    id: eventId, event_type: 'WORK_ITEM_CREATED', occurred_at: '2026-11-19T12:00:00Z',
    source: 'enerlectra_workspace', source_observation_id: observationId,
    payload: { workItemId, title: 'Native work item' },
    provenance: { kind: 'native_work_item_history', source_record_type: 'work_item_history', source_record_id: workItemHistoryId, work_item_history_id: workItemHistoryId, work_item_id: workItemId },
  };
  const sourceObservation = {
    id: observationId, source: 'enerlectra_workspace', observation_type: event.event_type,
    observed_at: event.occurred_at, received_at: event.occurred_at,
    value: event.payload, provenance: event.provenance, correlation_id: null,
  };
  const history = { id: workItemHistoryId, work_item_id: workItemId, event_type: event.event_type };
  const workItem = { id: workItemId, title: 'Native work item', status: 'OPEN' };
  const calls = [];
  const db = {
    from(table) {
      const filters = {};
      const query = {
        select() { return query; },
        eq(key, value) { filters[key] = value; return query; },
        maybeSingle: async () => {
          calls.push({ table, filters: { ...filters } });
          return { data: table === 'events' ? event : table === 'observations' ? sourceObservation :
            table === 'work_item_history' ? history : workItem, error: null };
        },
      };
      return query;
    },
  };
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174015',
    organization_id: organizationId,
    input: { source: 'native_workspace_activity', eventId, observationId, workItemHistoryId, workItemId },
  }, new Set(['event.read', 'observation.read', 'work.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.sourceKind, 'native_workspace_activity');
  assert.equal(result.sourceActivity.record.id, workItemHistoryId);
  assert.equal(result.sourceActivity.workItem.id, workItemId);
  assert.deepEqual(calls.map(call => call.table), ['events', 'observations', 'work_item_history', 'work_items']);
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});


test('Ellie worker captures the governed workspace capability inventory for event reasoning', () => {
  assert.match(worker, /discoverWorkspaceCapabilityRegistry/);
  assert.match(worker, /workspaceCapabilityInventory/);
  assert.match(worker, /CONNECTED_PROVIDER_INVENTORY_UNAVAILABLE/);
  assert.match(worker, /permission-scoped/);
  assert.match(worker, /read capability never implies write access/);
});


test('Ellie follows an execution receipt to its action and work item without treating it as outcome verification', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174010';
  const eventId = '123e4567-e89b-42d3-a456-426614174011';
  const observationId = '123e4567-e89b-42d3-a456-426614174012';
  const receiptId = '123e4567-e89b-42d3-a456-426614174013';
  const actionId = '123e4567-e89b-42d3-a456-426614174014';
  const workItemId = '123e4567-e89b-42d3-a456-426614174015';
  const event = {
    id: eventId, event_type: 'EXECUTION_RECEIPT_RECORDED', source: 'enerlectra_execution',
    source_observation_id: observationId, occurred_at: '2026-11-19T12:00:00Z',
    payload: { receiptType: 'SYSTEM_ACTION_FAILED', actionId, workItemId },
    provenance: { kind: 'execution_receipt', source_record_type: 'agent_execution_receipts', source_record_id: receiptId },
  };
  const rows = {
    events: event,
    observations: { id: observationId, source: 'enerlectra_execution', observation_type: event.event_type, value: event.payload },
    agent_execution_receipts: { id: receiptId, action_id: actionId, receipt_type: 'SYSTEM_ACTION_FAILED', evidence: { testOnly: true } },
    actions: { id: actionId, work_item_id: workItemId, action_type: 'TEST_ACTION', status: 'FAILED' },
    work_items: { id: workItemId, title: 'Test work', status: 'OPEN' },
  };
  const calls = [];
  const db = { from(table) {
    const filters = {};
    const query = {
      select() { return query; },
      eq(key, value) { filters[key] = value; return query; },
      maybeSingle: async () => { calls.push({ table, filters: { ...filters } }); return { data: rows[table], error: null }; },
    };
    return query;
  }};
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174016', organization_id: organizationId,
    input: { source: 'execution_receipt', eventId, observationId, sourceRecordType: 'agent_execution_receipts',
      sourceRecordId: receiptId, actionId, workItemId },
  }, new Set(['event.read', 'observation.read', 'work.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.sourceActivity.record.id, receiptId);
  assert.equal(result.sourceActivity.action.id, actionId);
  assert.equal(result.sourceActivity.workItem.id, workItemId);
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});

test('verification-only permission can inspect a verification record without work-item access', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174020';
  const eventId = '123e4567-e89b-42d3-a456-426614174021';
  const observationId = '123e4567-e89b-42d3-a456-426614174022';
  const verificationId = '123e4567-e89b-42d3-a456-426614174023';
  const event = {
    id: eventId, event_type: 'OUTCOME_VERIFICATION_RECORDED', source: 'enerlectra_verification',
    source_observation_id: observationId, occurred_at: '2026-11-19T12:00:00Z',
    payload: { verificationId, status: 'FAILED' },
    provenance: { kind: 'outcome_verification', source_record_type: 'verifications', source_record_id: verificationId },
  };
  const verification = { id: verificationId, status: 'FAILED', verification_type: 'TEST_REVIEW' };
  const calls = [];
  const db = { from(table) {
    const filters = {};
    const query = {
      select() { return query; },
      eq(key, value) { filters[key] = value; return query; },
      maybeSingle: async () => { calls.push({ table, filters: { ...filters } }); return { data: table === 'events' ? event : verification, error: null }; },
    };
    return query;
  }};
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174024', organization_id: organizationId,
    input: { source: 'verification', eventId, observationId, sourceRecordType: 'verifications', sourceRecordId: verificationId },
  }, new Set(['event.read', 'verification.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.sourceActivity.record.id, verificationId);
  assert.deepEqual(calls.map(call => call.table), ['events', 'verifications']);
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});


test('Ellie resolves connected provider activity through its tenant connection and capability permission', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174030';
  const eventId = '123e4567-e89b-42d3-a456-426614174031';
  const observationId = '123e4567-e89b-42d3-a456-426614174032';
  const occurrenceId = '123e4567-e89b-42d3-a456-426614174033';
  const connectionId = '123e4567-e89b-42d3-a456-426614174034';
  const messageId = '123e4567-e89b-42d3-a456-426614174035';
  const connectorKey = 'whatsapp_business';
  const providerKey = 'WHATSAPP_BUSINESS';
  const event = {
    id: eventId, event_type: 'COMMUNICATION_MESSAGE_RECEIVED', source: providerKey,
    source_observation_id: observationId, occurred_at: '2026-11-19T12:00:00Z',
    payload: { messageId, direction: 'INBOUND', channel: 'WHATSAPP' },
    provenance: { kind: 'connected_provider_activity', source_record_type: 'connected_activity_occurrences',
      source_record_id: occurrenceId, connection_id: connectionId, connector_key: connectorKey, provider_key: providerKey },
  };
  const rows = {
    events: event,
    observations: { id: observationId, source: providerKey, observation_type: event.event_type, value: event.payload },
    integration_connections: { id: connectionId, connector_key: connectorKey, provider_key: providerKey, status: 'ACTIVE' },
    connected_activity_occurrences: { id: occurrenceId, connection_id: connectionId, connector_key: connectorKey,
      provider_key: providerKey, source_table: 'communication_messages', source_record_id: messageId,
      activity_type: event.event_type, payload: event.payload },
    communication_messages: { id: messageId, connection_id: connectionId, contact_id: '123e4567-e89b-42d3-a456-426614174037', direction: 'INBOUND', text_body: 'Customer reports an installation fault' },
    communication_contacts: { id: '123e4567-e89b-42d3-a456-426614174037', customer_id: '123e4567-e89b-42d3-a456-426614174038', verification_status: 'VERIFIED' },
  };
  const calls = [];
  const db = { from(table) {
    const filters = {};
    const query = {
      select() { return query; },
      eq(key, value) { filters[key] = value; return query; },
      maybeSingle: async () => { calls.push({ table, filters: { ...filters } }); return { data: rows[table], error: null }; },
    };
    return query;
  }};
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174036', organization_id: organizationId,
    input: { source: 'connected_provider_activity', eventId, observationId,
      sourceRecordType: 'connected_activity_occurrences', sourceRecordId: occurrenceId,
      connectionId, connectorKey, providerKey },
  }, new Set(['event.read', 'observation.read', 'communication.read', 'customer.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.sourceKind, 'connected_provider_activity');
  assert.equal(result.sourceActivity.occurrence.id, occurrenceId);
  assert.equal(result.sourceActivity.record.text_body, 'Customer reports an installation fault');
  assert.equal(result.sourceActivity.record.verifiedCustomerId, '123e4567-e89b-42d3-a456-426614174038');
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});


test('Ellie resolves provider-synchronised records with resource-specific read permission', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174040';
  const eventId = '123e4567-e89b-42d3-a456-426614174041';
  const observationId = '123e4567-e89b-42d3-a456-426614174042';
  const occurrenceId = '123e4567-e89b-42d3-a456-426614174043';
  const connectionId = '123e4567-e89b-42d3-a456-426614174044';
  const providerRecordId = '123e4567-e89b-42d3-a456-426614174045';
  const connectorKey = 'GOOGLE_WORKSPACE';
  const providerKey = 'GOOGLE_WORKSPACE';
  const event = {
    id: eventId, event_type: 'PROVIDER_RECORD_CHANGED', source: providerKey,
    source_observation_id: observationId, occurred_at: '2026-11-19T12:00:00Z',
    payload: { resourceKey: 'gmail_messages', sourceRecordId: providerRecordId },
    provenance: { kind: 'connected_provider_activity', source_record_type: 'connected_activity_occurrences',
      source_record_id: occurrenceId, connection_id: connectionId, connector_key: connectorKey, provider_key: providerKey },
  };
  const rows = {
    events: event,
    observations: { id: observationId, source: providerKey, observation_type: event.event_type, value: event.payload },
    integration_connections: { id: connectionId, connector_key: connectorKey, provider_key: providerKey, status: 'ACTIVE' },
    connected_activity_occurrences: { id: occurrenceId, connection_id: connectionId, connector_key: connectorKey,
      provider_key: providerKey, source_table: 'integration_source_records', source_record_id: providerRecordId,
      activity_type: event.event_type, payload: event.payload },
    integration_source_records: { id: providerRecordId, resource_key: 'gmail_messages',
      current_normalized: { subject: 'Installation issue', snippet: 'Customer reports a fault' } },
  };
  const calls = [];
  const db = { from(table) {
    const filters = {};
    const query = {
      select() { return query; },
      eq(key, value) { filters[key] = value; return query; },
      maybeSingle: async () => { calls.push({ table, filters: { ...filters } }); return { data: rows[table], error: null }; },
    };
    return query;
  }};
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174046', organization_id: organizationId,
    input: { source: 'connected_provider_activity', eventId, observationId,
      sourceRecordType: 'connected_activity_occurrences', sourceRecordId: occurrenceId,
      connectionId, connectorKey, providerKey },
  }, new Set(['event.read', 'observation.read', 'communication.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.sourceActivity.record.current_normalized.subject, 'Installation issue');
  assert.ok(calls.every(call => call.filters.organization_id === organizationId));
});


test('connected provider event context does not expose connection status without organisation or communication read', async () => {
  const organizationId = '123e4567-e89b-42d3-a456-426614174050';
  const eventId = '123e4567-e89b-42d3-a456-426614174051';
  const observationId = '123e4567-e89b-42d3-a456-426614174052';
  const occurrenceId = '123e4567-e89b-42d3-a456-426614174053';
  const connectionId = '123e4567-e89b-42d3-a456-426614174054';
  const event = {
    id: eventId, event_type: 'PROVIDER_RECORD_CHANGED', source: 'GOOGLE_WORKSPACE',
    source_observation_id: observationId, occurred_at: '2026-11-19T12:00:00Z',
    payload: { resourceKey: 'google_drive_files' },
    provenance: { kind: 'connected_provider_activity', source_record_type: 'connected_activity_occurrences',
      source_record_id: occurrenceId, connection_id: connectionId, connector_key: 'GOOGLE_WORKSPACE', provider_key: 'GOOGLE_WORKSPACE' },
  };
  const rows = {
    events: event,
    integration_connections: { id: connectionId, connector_key: 'GOOGLE_WORKSPACE', provider_key: 'GOOGLE_WORKSPACE', status: 'ACTIVE' },
    connected_activity_occurrences: { id: occurrenceId, connection_id: connectionId, connector_key: 'GOOGLE_WORKSPACE',
      provider_key: 'GOOGLE_WORKSPACE', source_table: 'integration_source_records',
      source_record_id: '123e4567-e89b-42d3-a456-426614174055', activity_type: event.event_type, payload: event.payload },
  };
  const db = { from(table) {
    const filters = {};
    const query = { select() { return query; }, eq(key, value) { filters[key] = value; return query; },
      maybeSingle: async () => ({ data: rows[table], error: null }) };
    return query;
  }};
  const result = await loadTriggeringEventContext(db, {
    id: '123e4567-e89b-42d3-a456-426614174056', organization_id: organizationId,
    input: { source: 'connected_provider_activity', eventId, observationId,
      sourceRecordType: 'connected_activity_occurrences', sourceRecordId: occurrenceId,
      connectionId, connectorKey: 'GOOGLE_WORKSPACE', providerKey: 'GOOGLE_WORKSPACE' },
  }, new Set(['event.read']));
  assert.equal(result.status, 'AVAILABLE');
  assert.deepEqual(result.sourceActivity.connection, { status: 'RESTRICTED' });
  assert.equal(result.sourceActivity.record.status, 'RESTRICTED');
});

function organisationActionTriggerFixture({actor='requester',permissions=['event.read','observation.read','action.create'],scope='ORGANIZATION',workItemId='',source='native_action_activity'}={}) {
  const id=n=>'123e4567-e89b-42d3-a456-'+String(n).padStart(12,'0');
  const organizationId=id(80),eventId=id(81),observationId=id(82),actionId=id(83),recordId=id(84);
  const table=source==='execution_receipt'?'agent_execution_receipts':'action_history';
  const rows={
    events:{id:eventId,source:source==='execution_receipt'?'enerlectra_execution':'enerlectra_workspace',source_observation_id:observationId,
      provenance:{source_record_type:table,source_record_id:recordId},payload:{private:'action event'}},
    observations:{id:observationId,value:{private:'action observation'}},
    actions:{id:actionId,scope_type:scope,scope_key:scope==='ORGANIZATION'?'customer-review':null,
      work_item_id:scope==='WORK_ITEM'?id(85):null,requested_by_actor_id:'requester',target:{private:'target'}},
    [table]:{id:recordId,action_id:actionId},
  };
  const calls=[];
  const db={from(table){const filters={};const query={select(){return query;},eq(key,value){filters[key]=value;return query;},
    async maybeSingle(){calls.push({table,filters:{...filters}});return {data:rows[table]??null,error:null};}};return query;}};
  return {calls,run:{id:id(86),organization_id:organizationId,requested_by_actor_id:actor,
    input:{source,eventId,observationId,actionId,sourceRecordType:table,sourceRecordId:recordId,workItemId}},
    invoke(){return loadTriggeringEventContext(db,this.run,new Set(permissions));}};
}

for(const source of ['native_action_activity','execution_receipt']) {
  test(`Ellie resolves ${source} without Work for its authorised organisation requester`,async()=>{
    const fixture=organisationActionTriggerFixture({source});const result=await fixture.invoke();
    assert.equal(result.status,'AVAILABLE');assert.equal(result.sourceActivity.action.scope_type,'ORGANIZATION');
    assert.equal(result.sourceActivity.workItem,null);assert.ok(result.sourceActivity.record.id);
    assert.ok(!fixture.calls.some(call=>call.table==='work_items'));
    assert.ok(fixture.calls.every(call=>call.filters.organization_id===fixture.run.organization_id));
  });
}

test('Work readers cannot disclose another requester’s organisation action to Ellie',async()=>{
  const fixture=organisationActionTriggerFixture({actor:'different',permissions:['event.read','observation.read','work.read','action.create']});
  const result=await fixture.invoke();assert.equal(result.status,'RESTRICTED');
  assert.deepEqual(fixture.calls.map(call=>call.table),['events','actions']);
  assert.equal(result.event,undefined);assert.equal(result.sourceAction,undefined);
});

test('organisation managers can inspect organisation action context without Work access',async()=>{
  const fixture=organisationActionTriggerFixture({actor:'manager',permissions:['event.read','organization.manage']});
  assert.equal((await fixture.invoke()).status,'AVAILABLE');
});

test('requester identity alone does not authorize action context after permission revocation',async()=>{
  const fixture=organisationActionTriggerFixture({permissions:['event.read','observation.read']});
  assert.equal((await fixture.invoke()).status,'RESTRICTED');
  assert.ok(!fixture.calls.some(call=>call.table==='observations'));
});

test('organisation activity rejects a forged Work association before exposing context',async()=>{
  const fixture=organisationActionTriggerFixture({workItemId:'123e4567-e89b-42d3-a456-426614174099'});
  assert.equal((await fixture.invoke()).status,'PROVENANCE_MISMATCH');
});

test('missing Work references remain invalid for an actual Work-scoped action',async()=>{
  const fixture=organisationActionTriggerFixture({scope:'WORK_ITEM',permissions:['event.read','work.read']});
  assert.equal((await fixture.invoke()).status,'PROVENANCE_MISMATCH');
});

test('action activity requires an action identifier even without Work',async()=>{
  const fixture=organisationActionTriggerFixture();delete fixture.run.input.actionId;
  assert.equal((await fixture.invoke()).status,'INVALID_TRIGGER_REFERENCE');assert.equal(fixture.calls.length,0);
});
