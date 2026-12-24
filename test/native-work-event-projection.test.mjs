import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/141_operational_execution_and_derived_events.sql', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
const baseMigration = readFileSync(new URL('../supabase/v2/migrations/140_native_work_event_projection.sql', import.meta.url), 'utf8');

test('native work history is projected into canonical observations and events', () => {
  assert.match(migration, /create trigger work_item_history_project_native_event/);
  assert.match(migration, /project_operational_source_record/);
  assert.match(migration, /insert into public\.observations/);
  assert.match(migration, /insert into public\.events/);
  assert.match(migration, /source_observation_id/);
  assert.match(migration, /work_item_history_id/);
});

test('native workspace activity uses the same wildcard and exact event trigger rules', () => {
  assert.match(migration, /enqueue_workspace_event_awareness/);
  assert.match(migration, /r\.event_type=event_row\.event_type/);
  assert.match(migration, /r\.event_type='\*'/);
  assert.match(migration, /native-event:/);
  assert.match(migration, /agent_wakeups/);
});

test('native event runs retain trusted actor and operating context binding', () => {
  assert.ok(migration.includes("dedupe_key:='native-event:'||p_source_record_id::text||':'||rule.id::text;"));
  assert.match(baseMigration, /bind_agent_trigger_run_creator/);
  assert.match(baseMigration, /bind_agent_trigger_operating_context/);
});

test('Ellie validates native work provenance separately from provider inbox provenance', () => {
  assert.match(worker, /native_workspace_activity/);
  assert.match(worker, /sourceRecordType/);
  assert.match(worker, /provenance\.work_item_history_id/);
  assert.match(worker, /sourceRecordId/);
  assert.match(worker, /permissions\.has\('work\.read'\)/);
  assert.match(worker, /work_item_history/);
});
