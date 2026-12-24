import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/154_ellie_completed_action_replay.sql', import.meta.url), 'utf8');

test('completed Ellie action replay is inserted before live lease validation', () => {
  assert.match(migration, /v_replay text :=/);
  assert.match(migration, /v_action\.status='SUCCEEDED'/);
  assert.match(migration, /status='SUCCEEDED' and executor_type='SYSTEM'/);
  assert.match(migration, /receipt_type='SYSTEM_ACTION_SUCCEEDED'/);
  assert.match(migration, /proposal_step\.step_type='PLAN_OPERATIONAL_RESPONSE'/);
  assert.match(migration, /v_existing\.created_by_actor_id=v_system_actor_id/);
  assert.match(migration, /replace\(v_def, v_marker, v_replay \|\| v_marker\)/);
  assert.match(migration, /ELLIE_REPLAY_MIGRATION_ANCHOR_NOT_FOUND/);
});

test('completed replay remains bound to tenant, action, run and execution step', () => {
  assert.match(migration, /where id=p_action_id and organization_id=p_organization_id/);
  assert.match(migration, /where r\.id=p_agent_run_id and r\.organization_id=p_organization_id/);
  assert.match(migration, /where execution_step\.id=p_agent_step_id/);
  assert.match(migration, /execution_step\.agent_run_id=p_agent_run_id/);
  assert.match(migration, /v_action\.metadata->>'agentRunId'=p_agent_run_id::text/);
});
