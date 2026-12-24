import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const migration=readFileSync(new URL('../supabase/v2/migrations/141_operational_execution_and_derived_events.sql',import.meta.url),'utf8');
const worker=readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts',import.meta.url),'utf8');

const evidencePrivilegeMigration=readFileSync(new URL('../supabase/v2/migrations/146_restrict_work_item_evidence_privileges.sql',import.meta.url),'utf8');

const evidenceReadBoundaryMigration=readFileSync(new URL('../supabase/v2/migrations/147_keep_work_item_evidence_server_only.sql',import.meta.url),'utf8');
test('completion evidence is not exposed as a direct authenticated GraphQL surface',()=>{
  assert.match(evidenceReadBoundaryMigration,/revoke select on public\.work_item_evidence from authenticated/);
  assert.doesNotMatch(evidenceReadBoundaryMigration,/grant .*public\.work_item_evidence/);
});

test('completion evidence grants are explicit and prevent client mutation or truncation',()=>{
  assert.match(evidencePrivilegeMigration,/revoke all on public\.work_item_evidence from public, anon, authenticated, service_role/);
  assert.match(evidencePrivilegeMigration,/grant select on public\.work_item_evidence to authenticated/);
  assert.match(evidencePrivilegeMigration,/grant select, insert on public\.work_item_evidence to service_role/);
  assert.doesNotMatch(evidencePrivilegeMigration,/grant (?:all|insert|update|delete|truncate) on public\.work_item_evidence to (?:anon|public|authenticated)/);
});


test('action history, receipts, verification and work evidence project to canonical events',()=>{
  for(const table of ['work_item_history','action_history','agent_execution_receipts','verifications','work_item_evidence'])
    assert.match(migration,new RegExp('after insert on public\\.'+table,'i'));
  assert.match(migration,/source_record_type/);assert.match(migration,/source_record_id/);
  assert.match(migration,/source_observation_id/);assert.match(migration,/causation_id/);
});
test('native events use tenant-scoped Ellie trigger plans and durable wakeups',()=>{
  assert.match(migration,/enqueue_workspace_event_awareness/);assert.match(migration,/native-event:/);
  assert.match(migration,/agent_steps/);assert.match(migration,/agent_wakeups/);assert.match(migration,/connector_key is null/);
});
test('overdue work signals are durable, deduplicated and materialized by the agent worker',()=>{
  assert.match(migration,/operational_signal_occurrences/);assert.match(migration,/materialize_due_operational_signals/);
  assert.match(migration,/for update of w skip locked/i);assert.match(migration,/WORK_ITEM_DEADLINE_OVERDUE/);
  assert.match(migration,/unique\(organization_id,signal_key\)/i);assert.match(worker,/materialize_due_operational_signals/);
});
test('Ellie validates action, receipt, verification and derived signal provenance',()=>{
  for(const source of ['native_action_activity','execution_receipt','verification','derived_signal'])
    assert.match(worker,new RegExp("'" + source + "'"));
  assert.match(worker,/sourceRecordType/);assert.match(worker,/provenance\.source_record_type/);
  assert.match(worker,/permissions\.has\('verification\.read'\)/);assert.match(worker,/SOURCE_WORK_UNAVAILABLE/);
});


test('legacy migration-140 native work events remain readable after source-neutral projection', () => {
  assert.match(worker, /legacyWorkHistory/);
  assert.match(worker, /provenance\.work_item_history_id===sourceRecordId/);
});


test('cancellation can terminate an unstarted action or attempt without falsifying execution timestamps', () => {
  const cancellation = readFileSync(new URL('../supabase/v2/migrations/142_allow_pre_execution_cancellation.sql', import.meta.url), 'utf8');
  assert.match(cancellation, /completed_at is null or started_at is not null or status='CANCELLED'/);
  assert.match(cancellation, /finished_at is null or started_at is not null or status='CANCELLED'/);
});


test('exact event plans may contain up to 30 steps but cannot execute without prior approval', () => {
  const flexible = readFileSync(new URL('../supabase/v2/migrations/143_flexible_workspace_event_trigger_plans.sql', import.meta.url), 'utf8');
  assert.match(flexible, /jsonb_array_length\(rule\.plan\) not between 1 and 30/);
  assert.match(flexible, /'EXECUTE_ACTION'/);
  assert.match(flexible, /plan_step->>'step_type'='EXECUTE_ACTION' and not approval_seen/);
  assert.match(flexible, /approval_seen:=true/);
});


test('execution receipts are treated as executor reports, not independent outcome verification', () => {
  assert.match(worker, /executionSemantics/);
  assert.match(worker, /not independent proof that the intended business outcome occurred/);
  assert.match(worker, /separate outcome-verification record/);
});


test('connected provider message, payment, reconciliation and sync records produce source-attributed events', () => {
  const connected = readFileSync(new URL('../supabase/v2/migrations/144_connected_provider_activity_events.sql', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
  for (const table of ['communication_messages','integration_mobile_money_collections','integration_reconciliation_cases','integration_sync_runs']) {
    assert.match(connected, new RegExp('on public\\.' + table, 'i'));
  }
  assert.match(connected, /enqueue_connected_event_awareness/);
  assert.match(connected, /provider-event:/);
  assert.match(connected, /source_record_type/);
  assert.match(connected, /provider_key/);
  assert.match(connected, /connector_key/);
  assert.match(worker, /communication\.read is required/);
  assert.match(worker, /permissions\.has\('communication\.read'\)/);
  assert.doesNotMatch(connected, /text_body',row_value/);
});

test('provider-specific event rules take precedence over global wildcard rules', () => {
  const connected = readFileSync(new URL('../supabase/v2/migrations/144_connected_provider_activity_events.sql', import.meta.url), 'utf8');
  assert.match(connected, /r\.connector_key=p_connector_key/);
  assert.match(connected, /connector_rule\.connector_key=p_connector_key/);
  assert.match(connected, /r\.event_type='\*'/);
  assert.match(connected, /bind_agent_trigger_run_creator/);
  assert.match(connected, /bind_agent_trigger_operating_context/);
});


test('provider sync source-record changes are materialized without duplicating specialized messaging or collection records', () => {
  const syncProjection = readFileSync(new URL('../supabase/v2/migrations/145_provider_sync_record_events.sql', import.meta.url), 'utf8');
  assert.match(syncProjection, /integration_source_records_capture_activity/);
  assert.match(syncProjection, /PROVIDER_RECORD_CREATED/);
  assert.match(syncProjection, /PROVIDER_RECORD_CHANGED/);
  assert.match(syncProjection, /current_payload_hash/);
  assert.match(syncProjection, /whatsapp_messages','mobile_money_collections/);
});
