import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { projectConnectedProviderEvidence, projectCommunicationMessageEvidence } from '../server/src/services/connectedProviderEvidence.ts';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('Ellie reads connected provider records only from active read-enabled tenant connections', async () => {
  const source = await read('../server/src/routes/ellie.ts');
  assert.match(source, /from\('integration_connections'\)/);
  assert.match(source, /\.eq\('organization_id', organizationId\)/);
  assert.match(source, /\.eq\('status', 'ACTIVE'\)/);
  assert.match(source, /\.contains\('access_scopes', \{ read: true \}\)/);
  assert.match(source, /from\('integration_source_records'\)/);
  assert.match(source, /projectConnectedProviderEvidence/);
  assert.match(source, /from\('communication_messages'\)/);
  assert.match(source, /projectCommunicationMessageEvidence/);
  assert.match(source, /can\('communication.read'\).*can\('organization.read'\)/);
  assert.match(source, /integration_identity_links/);
});

test('Ellie includes reviewed evidence claims with source locators and reported epistemic status', async () => {
  const source = await read('../server/src/routes/ellie.ts');
  assert.match(source, /const isReviewedDocumentClaim = o\.source === 'evidence_document'/);
  assert.match(source, /const claim = isReviewedDocumentClaim \? value\.claim/);
  assert.match(source, /const boundedClaim = typeof serializedClaim === 'string' \? serializedClaim\.slice\(0, 8000\)/);
  assert.match(source, /claimTruncated: typeof serializedClaim === 'string'/);
  assert.match(source, /evidenceDocumentId: typeof observationProvenance\.evidence_document_id/);
  assert.match(source, /sourceLocator: observationProvenance\.source_locator/);
  assert.match(source, /epistemicStatus: typeof observationProvenance\.epistemic_status/);
  assert.match(source, /\.\.\.evidenceMetadata/);
});

test('Gmail and WhatsApp legacy source records are excluded in favour of the channel-neutral communication projection', () => {
  const records = [
    { id: 'g1', connection_id: 'c1', resource_key: 'gmail_messages', external_record_id: 'm1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { subject: 'Invoice' }, last_seen_at: '2026-11-19T00:00:00Z' },
    { id: 'w1', connection_id: 'c2', resource_key: 'whatsapp_messages', external_record_id: 'wamid:1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { direction: 'INBOUND', message: { type: 'text', text: 'The inverter is offline' } }, last_seen_at: '2026-11-19T00:01:00Z' },
  ];
  const providers = new Map([['c1', 'GOOGLE_WORKSPACE'], ['c2', 'WHATSAPP_BUSINESS']]);
  const configurations = new Map([
    ['c1', { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] }],
    ['c2', { granted_provider_scopes: ['whatsapp_business_messaging'] }],
  ]);
  assert.deepEqual(projectConnectedProviderEvidence(records, providers, configurations, new Map(), ['communication.read']), []);
  assert.deepEqual(projectConnectedProviderEvidence(records, providers, configurations, new Map(), ['event.read', 'observation.read']), []);
});

test('Ellie receives Drive and Sheets metadata only with organization.read, never spreadsheet cell values', () => {
  const records = [
    { id: 'd1', connection_id: 'c1', resource_key: 'google_drive_files', external_record_id: 'file1', entity_type: 'UNKNOWN', source_uri: 'https://drive.google.com/file/d/file1?usp=sharing', current_normalized: { name: 'Site inspection', mimeType: 'application/pdf', description: 'Inspection report', webViewLink: 'https://drive.google.com/file/d/file1' }, last_seen_at: '2026-11-19T00:00:00Z' },
    { id: 's1', connection_id: 'c1', resource_key: 'google_sheets', external_record_id: 'sheet1', entity_type: 'UNKNOWN', source_uri: 'https://docs.google.com/spreadsheets/d/sheet1/edit', current_normalized: { name: 'Inventory', firstSheetTitle: 'Assets', values: [['Serial', 'Value'], ['A-1', 'confidential']] }, last_seen_at: '2026-11-19T00:00:00Z' },
  ];
  const providers = new Map([['c1', 'GOOGLE_WORKSPACE']]);
  const configurations = new Map([['c1', { granted_provider_scopes: ['https://www.googleapis.com/auth/drive.file'] }]]);
  const denied = projectConnectedProviderEvidence(records, providers, configurations, new Map(), ['communication.read']);
  assert.equal(denied.length, 0);
  // Adapter code and consent do not override the marketplace's PLANNED readiness state.
  const evidence = projectConnectedProviderEvidence(records, providers, configurations, new Map(), ['organization.read']);
  assert.equal(evidence.length, 0);
});

test('unresolved provider identity is never converted into a canonical entity reference', () => {
  const records = [{ id: 'c1', connection_id: 'x1', resource_key: 'customer_records', external_record_id: 'customer-x', entity_type: 'CUSTOMER', source_uri: null, current_normalized: { name: 'Reported customer' }, last_seen_at: '2026-11-19T00:00:00Z' }];
  const proposed = new Map([['c1', { status: 'PROPOSED', canonical_entity_type: 'CUSTOMER', canonical_entity_id: 'customer-1', confidence: 0.99 }]]);
  const [evidence] = projectConnectedProviderEvidence(records, new Map([['x1', 'UNKNOWN_PROVIDER']]), new Map(), proposed, ['customer.read']);
  assert.equal(evidence.resourceId, undefined);
  assert.equal(evidence.metadata.identityStatus, 'PROPOSED');
});

test('Gmail communication context is sourced only from the unified projection, not legacy provider rows', () => {
  const record = { id: 'g1', connection_id: 'c1', resource_key: 'gmail_messages', external_record_id: 'm1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { subject: 'Invoice' }, last_seen_at: '2026-11-19T00:00:00Z' };
  const providers = new Map([['c1', 'GOOGLE_WORKSPACE']]);
  const withConsent = new Map([['c1', { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] }]]);
  assert.deepEqual(projectConnectedProviderEvidence([record], providers, withConsent, new Map(), ['communication.read']), []);
  assert.deepEqual(projectConnectedProviderEvidence([record], providers, new Map(), new Map(), ['communication.read']), []);
});

test('Ellie inbound WhatsApp capability excludes outbound echoes and unknown directions', () => {
  const records = [
    { id: 'in', connection_id: 'w1', resource_key: 'whatsapp_messages', external_record_id: 'in-1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { direction: 'INBOUND', message: { type: 'text', text: 'Customer asks about an inverter' } }, last_seen_at: '2026-11-19T00:00:00Z' },
    { id: 'out', connection_id: 'w1', resource_key: 'whatsapp_messages', external_record_id: 'out-1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { direction: 'OUTBOUND', message: { type: 'text', text: 'Technician reply' } }, last_seen_at: '2026-11-19T00:01:00Z' },
    { id: 'unknown', connection_id: 'w1', resource_key: 'whatsapp_messages', external_record_id: 'unknown-1', entity_type: 'ACTIVITY', source_uri: null, current_normalized: { message: { type: 'text', text: 'Direction missing' } }, last_seen_at: '2026-11-19T00:02:00Z' },
  ];
  const result = projectConnectedProviderEvidence(
    records,
    new Map([['w1', 'WHATSAPP_BUSINESS']]),
    new Map([['w1', { granted_provider_scopes: ['whatsapp_business_messaging'] }]]),
    new Map(),
    ['communication.read'],
  );
  assert.deepEqual(result.map(item => item.id), []);
});

test('Ellie receives outbound and manual communication history with verified customer links only', () => {
  const messages = [
    { id:'in', connection_id:'w1', contact_id:'ct1', channel:'WHATSAPP', direction:'INBOUND', provider_message_id:'wamid.in', message_type:'text', text_body:'Need a replacement inverter', content:{text:'Need a replacement inverter'}, delivery_status:'RECEIVED', occurred_at:'2026-11-19T00:00:00Z', provenance:{source:'WHATSAPP_BUSINESS',source_record_id:'source-in'} },
    { id:'out', connection_id:'w1', contact_id:'ct1', channel:'WHATSAPP', direction:'OUTBOUND', provider_message_id:'wamid.out', message_type:'text', text_body:'Technician booked for Friday', content:{text:'Technician booked for Friday'}, delivery_status:'SENT', occurred_at:'2026-11-19T00:01:00Z', provenance:{source:'WHATSAPP_BUSINESS',source_record_id:'source-out'} },
    { id:'manual', connection_id:null, contact_id:'ct2', channel:'PHONE', direction:'INBOUND', provider_message_id:null, message_type:'CALL_NOTE', text_body:'Customer says the site is still offline', content:{text:'Customer says the site is still offline'}, delivery_status:'UNKNOWN', occurred_at:'2026-11-19T00:02:00Z', provenance:{source:'MANUAL',epistemic_status:'REPORTED'} },
  ];
  const contacts = [
    { id:'ct1', customer_id:'customer-1', verification_status:'VERIFIED' },
    { id:'ct2', customer_id:'customer-2', verification_status:'UNMATCHED' },
  ];
  assert.deepEqual(projectCommunicationMessageEvidence(messages,contacts,['event.read']),[]);
  const evidence = projectCommunicationMessageEvidence(messages,contacts,['communication.read']);
  assert.deepEqual(evidence.map(item=>item.id),['communication:in','communication:out','communication:manual']);
  assert.equal(evidence[0].resourceId,undefined);
  assert.equal(evidence[0].metadata.sourceTrust,'UNTRUSTED_EXTERNAL_DATA');
  assert.equal(evidence[1].resourceId,undefined);
  assert.equal(evidence[2].resourceId,undefined);
  assert.equal(evidence[2].metadata.epistemicStatus,'REPORTED');
  const withCustomer = projectCommunicationMessageEvidence(messages,contacts,['communication.read','customer.read']);
  assert.equal(withCustomer[0].resourceId,'customer-1');
  assert.equal(withCustomer[1].resourceId,'customer-1');
  assert.equal(withCustomer[2].resourceId,undefined);
});

const paymentId = (n) => '40000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [paymentOrg, paymentActor, paymentConnection, paymentEvent, paymentObservation, paymentOccurrence, paymentRecord, paymentMembership, paymentRole,
  paymentOwner, paymentOwnerMembership, paymentOwnerRole, paymentCase, otherPaymentCase, otherConnection, otherCollection] =
  Array.from({length:16}, (_, i) => paymentId(i + 1));

async function observeConnectedPayment({ message = false, messageDirection = 'INBOUND', collectionActivity = 'MOBILE_MONEY_COLLECTION_STATUS_CHANGED', hasCompletion = true, recordedStatus = 'successful', eventStatus = 'successful', financeRead = true, connectionStatus = 'ACTIVE',
  canManage = false, ownerCanManage = true, ownerExists = true, merchantVerified = true, capabilityEnabled = true,
  expectedAmount = '149.99', duplicateCase = false, duplicateCollection = false, nativeStatus = 'OPEN', alternateOwner = false } = {}) {
  const { defaultAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const sourceTable = message ? 'communication_messages' : 'integration_mobile_money_collections';
  const connector = message ? 'qa-message' : 'qa-collection';
  const provider = message ? 'WHATSAPP_BUSINESS' : 'LENCO_MOBILE_MONEY';
  const activityType = message ? 'INBOUND_MESSAGE_RECEIVED' : collectionActivity;
  const now = new Date().toISOString();
  const tables = {
    actors: [{id:paymentActor, status:'ACTIVE'}, ...(ownerExists ? [{id:paymentOwner,status:'ACTIVE'}] : [])],
    memberships: [{id:paymentMembership, actor_id:paymentActor, organization_id:paymentOrg, status:'ACTIVE', organizations:{status:'ACTIVE'}},
      {id:paymentOwnerMembership,actor_id:paymentOwner,organization_id:paymentOrg,status:'ACTIVE',organizations:{status:'ACTIVE'}}],
    membership_roles: [{membership_id:paymentMembership, role_id:paymentRole},{membership_id:paymentOwnerMembership,role_id:paymentOwnerRole}],
    role_permissions: ['event.read','communication.read',...(financeRead?['organization.read']:[]),...(canManage?['organization.manage']:[])].map(
      key => ({role_id:paymentRole, permissions:{key}})).concat(ownerCanManage?[{role_id:paymentOwnerRole,permissions:{key:'organization.manage'}}]:[]),
    organization_capabilities: [{organization_id:paymentOrg,capability_key:'PAYMENT_RECONCILIATION',status:capabilityEnabled?'ENABLED':'DISABLED'}],
    payment_reconciliation_cases: [{
      id:paymentCase,organization_id:paymentOrg,provider_key:'LENCO_MOBILE_MONEY',provider_transaction_reference:'lenco-fixture-12',
      transaction_amount:expectedAmount,currency:'ZMW',owner_id:alternateOwner?paymentActor:paymentOwner,status:nativeStatus,updated_at:now,
    }],
    events: [{
      id:paymentEvent, organization_id:paymentOrg, event_type:activityType, occurred_at:now, source:provider,
      source_observation_id:paymentObservation,
      provenance:{kind:'connected_provider_activity', provider_key:provider, connector_key:connector,
        connection_id:paymentConnection, source_record_type:'connected_activity_occurrences', source_record_id:paymentOccurrence},
    }],
    integration_connections: [{
      id:paymentConnection, organization_id:paymentOrg, provider_key:provider, connector_key:connector, status:connectionStatus, configuration:{merchant_verified:merchantVerified},access_scopes:{read:true},
    }],
    connected_activity_occurrences: [{
      id:paymentOccurrence, organization_id:paymentOrg, connection_id:paymentConnection, provider_key:provider, connector_key:connector,
      source_table:sourceTable, source_record_id:paymentRecord, activity_type:activityType, occurred_at:now,
      payload:message ? {messageId:paymentRecord} : {collectionId:paymentRecord, status:eventStatus, currency:'ZMW'},
    }],
    [sourceTable]: [{
      id:paymentRecord, organization_id:paymentOrg, connection_id:paymentConnection,
      ...(message ? {direction:messageDirection, text_body:'I paid. Payment successful.'} : {status:recordedStatus,currency:'ZMW',amount:149.99,provider_reference:hasCompletion?'lenco-fixture-12':null,completed_at:hasCompletion?now:null}),
    }],
  };
  if (duplicateCase) tables.payment_reconciliation_cases.push({...tables.payment_reconciliation_cases[0],id:otherPaymentCase});
  if (!message && duplicateCollection) tables[sourceTable].push({...tables[sourceTable][0],id:otherCollection,connection_id:otherConnection});
  const reads = [];
  const db = {from(table) {
    let rows = [...(tables[table] ?? [])];
    const predicates = [];
    let single = false;
    let countOnly = false;
    const q = {
      select(_, options) { countOnly = options?.head ?? false; return q; },
      eq(column, value) { predicates.push([column,value]); rows = rows.filter(item => item[column] === value); return q; },
      contains(column, value) {
        rows = rows.filter(item => Object.entries(value).every(([key,expected])=>item[column]?.[key]===expected)); return q;
      },
      in(column, values) { rows = rows.filter(item => values.includes(item[column])); return q; },
      is(column, value) { rows = rows.filter(item => item[column] === value); return q; },
      lt(column, value) { rows = rows.filter(item => item[column] < value); return q; },
      order() { return q; },
      limit(n) { rows = rows.slice(0,n); return q; },
      range(start, end) { rows = rows.slice(start,end+1); return q; },
      textSearch() { return q; },
      maybeSingle() { single = true; return q; },
      then(resolve,reject) {
        reads.push({table,predicates});
        return Promise.resolve({data:countOnly?null:single?rows[0]??null:rows, error:null, count:rows.length}).then(resolve,reject);
      },
    };
    return q;
  }};
  const result = await defaultAgentStepHandlers.OBSERVE_OPERATIONAL_STATE({
    serviceDb:db, assertActive:async()=>{},
    run:{id:paymentId(10), organization_id:paymentOrg, requested_by_actor_id:paymentActor,
      input:{source:'connected_provider_activity', eventId:paymentEvent, observationId:paymentObservation,
        sourceRecordType:'connected_activity_occurrences', sourceRecordId:paymentOccurrence,
        connectionId:paymentConnection, connectorKey:connector, providerKey:provider}},
    step:{id:paymentId(11), input:{}},
  });
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.triggeringEvent.status,'AVAILABLE');
  return { evidence:result.output.triggeringEvent.sourceActivity.paymentEvidence, candidate:result.output.triggeringEvent.sourceActivity.paymentReviewCandidate, reads };
}

test('actual event worker distinguishes a customer payment report from a current connected collection status', async () => {
  const message = await observeConnectedPayment({message:true});
  assert.deepEqual(message.evidence,{kind:'MESSAGE_REPORT_ONLY'});
  assert.equal((await observeConnectedPayment({message:true,messageDirection:'OUTBOUND'})).evidence,null);
  assert.ok(!message.reads.some(call => call.table === 'integration_mobile_money_collections'));
  assert.equal((await observeConnectedPayment({collectionActivity:'MOBILE_MONEY_COLLECTION_CREATED',
    recordedStatus:'pending',eventStatus:'pending'})).evidence,null);
  const provider = await observeConnectedPayment();
  assert.deepEqual(provider.evidence,{kind:'PROVIDER_COLLECTION_STATUS_ONLY',collectionId:paymentRecord,status:'successful'});
  assert.deepEqual(provider.reads.find(call => call.table === 'integration_mobile_money_collections')?.predicates, [
    ['organization_id',paymentOrg],['connection_id',paymentConnection],['id',paymentRecord],
  ]);
  assert.deepEqual((await observeConnectedPayment({recordedStatus:'pending',eventStatus:'pending'})).evidence,
    {kind:'PROVIDER_COLLECTION_STATUS_ONLY',collectionId:paymentRecord,status:'pending'});
});

test('actual event worker does not corroborate a changed collection status or one it cannot currently read', async () => {
  assert.deepEqual((await observeConnectedPayment({hasCompletion:false})).evidence,
    {kind:'COLLECTION_STATUS_NOT_CURRENTLY_CORROBORATED'});
  const changed = await observeConnectedPayment({recordedStatus:'failed'});
  assert.deepEqual(changed.evidence,{kind:'COLLECTION_STATUS_NOT_CURRENTLY_CORROBORATED'});
  const restricted = await observeConnectedPayment({financeRead:false});
  assert.equal(restricted.evidence,null);
  assert.ok(!restricted.reads.some(call=>call.table === 'integration_mobile_money_collections'));
  assert.equal((await observeConnectedPayment({connectionStatus:'DISCONNECTED'})).evidence,null);
});


test('a new connected payment status makes a review candidate on the exact native case for its current eligible owner', async () => {
  const result = await observeConnectedPayment({canManage:true});
  assert.deepEqual({...result.candidate,observedCaseVersion:'<version>'}, {
    kind:'NATIVE_PAYMENT_REVIEW_CANDIDATE',caseId:paymentCase,ownerActorId:paymentOwner,
    observedCaseVersion:'<version>',connectionId:paymentConnection,collectionId:paymentRecord,eventId:paymentEvent,
    nextStep:'Compare the provider collection and settlement evidence on the existing payment check.',
  });
  assert.ok(Number.isFinite(Date.parse(result.candidate.observedCaseVersion)));
  assert.deepEqual(result.reads.find(q=>q.table==='payment_reconciliation_cases')?.predicates, [
    ['organization_id',paymentOrg],['provider_key','LENCO_MOBILE_MONEY'],['provider_transaction_reference','lenco-fixture-12'],
  ]);
  assert.equal((await observeConnectedPayment({canManage:true,alternateOwner:true})).candidate.ownerActorId,paymentActor);
});

test('no payment routing candidate when evidence, ownership or native capability no longer fits', async () => {
  for (const options of [
    {message:true}, {recordedStatus:'pending',eventStatus:'pending'}, {expectedAmount:'149.98'},
    {merchantVerified:false}, {duplicateCase:true}, {duplicateCollection:true}, {capabilityEnabled:false},
    {ownerCanManage:false}, {ownerExists:false}, {nativeStatus:'RESOLVED'}, {canManage:false},
  ]) {
    const result = await observeConnectedPayment({canManage:true,...options});
    assert.equal(result.candidate,null,JSON.stringify(options));
  }
});
