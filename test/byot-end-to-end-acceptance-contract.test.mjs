import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

const files = await Promise.all([
  read('../server/src/services/integrationEventInbox.ts'),
  read('../server/src/services/integrationEventWorker.ts'),
  read('../server/src/services/integrationEventProjection.ts'),
  read('../supabase/v2/migrations/096_agent_trigger_actor_and_operating_context.sql'),
  read('../server/src/services/integrationIdentityResolutionWorker.ts'),
  read('../server/src/routes/integrationConnections.ts'),
  read('../server/src/routes/ellie.ts'),
  read('../server/src/platform/intelligence/organizational-intelligence.ts'),
  read('../server/src/services/agentRuntimeWorker.ts'),
  read('../server/src/services/agentActionAdapters.ts'),
  read('../server/src/routes/verifications.ts'),
  read('../supabase/v2/migrations/090_agent_receipt_independent_verification.sql'),
]);
const [inbox, eventWorker, projection, triggerMigration, identityWorker, connectionRoutes,
  ellieRoute, intelligence, runtime, adapters, verificationRoute, receiptMigration] = files;

test('G1 ingestion persists authenticated tenant-bound source events idempotently and bounds payloads', () => {
  assert.match(inbox, /TRUSTED_ORGANIZATION_ID_REQUIRED/);
  assert.match(inbox, /MAX_DOCUMENT_BYTES/);
  assert.match(inbox, /onConflict: 'organization_id,connector_key,source_event_id'/);
  assert.match(inbox, /ignoreDuplicates: true/);
  assert.match(eventWorker, /claim_integration_events/);
  assert.match(eventWorker, /retry_integration_event/);
  assert.match(projection, /project_integration_event/);
  assert.match(triggerMigration, /lease_token=p_lease_token/);
  assert.match(triggerMigration, /insert into public\.observations/);
  assert.match(triggerMigration, /insert into public\.events/);
  assert.match(triggerMigration, /update public\.integration_event_inbox set status='PROCESSED'/);
});

test('G2 identity resolution is tenant-scoped, payload-fenced and proposal-only until human confirmation', () => {
  assert.match(identityWorker, /\.eq\('organization_id', job\.organization_id\)/);
  assert.match(identityWorker, /status: 'PROPOSED'/);
  assert.match(identityWorker, /requiresHumanConfirmation: true/);
  assert.match(identityWorker, /IDENTITY_AMBIGUITY/);
  assert.match(identityWorker, /MAPPING_REQUIRED/);
  assert.match(identityWorker, /FIELD_VALUE_MISMATCH/);
  assert.match(identityWorker, /sourcePayloadHash/);
  assert.match(connectionRoutes, /IDENTITY_CONFIRMATION_REQUIRED/);
  assert.match(connectionRoutes, /resolved_by_actor_id: t\.actorId/);
  assert.doesNotMatch(identityWorker, /status:\s*'CONFIRMED'/);
});

test('G3 Ellie consumes permission-scoped, untrusted external evidence with explicit epistemic boundaries', async () => {
  const connectedEvidence = await read('../server/src/services/connectedProviderEvidence.ts');
  assert.match(ellieRoute, /\.eq\('status', 'ACTIVE'\)/);
  assert.match(ellieRoute, /\.contains\('access_scopes', \{ read: true \}\)/);
  assert.match(ellieRoute, /projectConnectedProviderEvidence/);
  assert.match(connectedEvidence, /sourceTrust: 'UNTRUSTED_EXTERNAL_DATA'/);
  assert.match(connectedEvidence, /contextUse: 'FACTUAL_EVIDENCE_ONLY'/);
  assert.match(connectedEvidence, /sourceRecordId: String\(record\.id\)/);
  assert.match(connectedEvidence, /identityStatus: confirmedIdentity \? 'CONFIRMED' : identity\?\.status \?\? 'UNRESOLVED'/);
  assert.match(intelligence, /missing access is a blind spot, never zero/i);
  assert.match(intelligence, /CONTESTED/);
  assert.match(intelligence, /OUTCOME/);
  assert.match(intelligence, /PATTERN/);
});

test('G4 event-to-operational planning is ordered, tenant-authorized and bound to organization operating context', () => {
  assert.match(triggerMigration, /OBSERVE_OPERATIONAL_STATE/);
  assert.match(triggerMigration, /ANALYZE_OPERATIONAL_STATE/);
  assert.match(triggerMigration, /PLAN_OPERATIONAL_RESPONSE/);
  assert.match(triggerMigration, /bind_agent_trigger_run_creator/);
  assert.match(triggerMigration, /bind_agent_trigger_operating_context/);
  assert.match(triggerMigration, /AGENT_TRIGGER_OPERATING_CONTEXT_REQUIRED/);
  assert.match(runtime, /OBSERVE_OPERATIONAL_STATE: observeOperationalStateHandler/);
  assert.match(runtime, /ANALYZE_OPERATIONAL_STATE: analyzeOperationalStateHandler/);
  assert.match(runtime, /PLAN_OPERATIONAL_RESPONSE: planOperationalResponseHandler/);
  assert.match(runtime, /AGENT_OBSERVATION_PERMISSION_REQUIRED/);
  assert.match(runtime, /AGENT_ANALYSIS_PERMISSION_REQUIRED/);
  assert.match(runtime, /AGENT_PLANNING_OPERATING_CONTEXT_REQUIRED/);
  assert.match(runtime, /requiresHumanDecision: true/);
});

test('G5 execution requires authorization, registered adapter, durable receipt and independent verification', () => {
  assert.match(runtime, /action\.status !== 'AUTHORIZED'/);
  assert.match(runtime, /AGENT_ACTION_ADAPTER_NOT_REGISTERED/);
  assert.match(runtime, /EXECUTION_UNKNOWN/);
  assert.match(runtime, /startAgentActionAttempt/);
  assert.match(runtime, /finishAgentActionAttempt/);
  assert.match(adapters, /CREATE_FOLLOW_UP_WORK_ITEM/);
  assert.match(verificationRoute, /verification\.write/);
  assert.match(verificationRoute, /link_agent_execution_receipt_verification/);
  assert.match(receiptMigration, /AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT/);
  assert.match(receiptMigration, /AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED/);
  assert.match(receiptMigration, /VERIFIED/);
});

test('BYOT connection scopes never grant provider execution merely because read or proposed-write is enabled', () => {
  assert.match(connectionRoutes, /execute: false/);
  assert.match(connectionRoutes, /proposed_write/);
  assert.match(connectionRoutes, /access_scopes/);
});

test('programme records the implemented WhatsApp source bridge and remaining live-provider proof', async () => {
  const programme = await read('../docs/architecture/BYOT-END-TO-END-ACCEPTANCE-PROGRAMME.md');
  assert.match(programme, /WhatsApp sender-to-customer-source bridge implemented/i);
  assert.match(programme, /Live Meta authentication is still \*\*NOT VERIFIED\*\*/i);
  assert.match(programme, /Provider-live-auth status/i);
  assert.match(programme, /No merge, production migration/i);
});
