import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/148_capability_invocation_action_binding.sql', import.meta.url), 'utf8');
const registry = readFileSync(new URL('../server/src/services/capabilityInvocationRegistry.ts', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
const actions = readFileSync(new URL('../server/src/routes/actions.ts', import.meta.url), 'utf8');

test('registered executable Actions are backfilled without fabricating action-history activity', () => {
  assert.match(migration, /disable trigger actions_enforce_integrity/);
  assert.match(migration, /disable trigger actions_record_history/);
  assert.match(migration, /enable trigger actions_record_history/);
  assert.match(migration, /actions_registered_capability_binding_ck/);
  assert.match(migration, /contractVersion',1/);
});

test('Ellie proposal creation is patched to persist the same capability binding', () => {
  assert.match(migration, /create_ellie_operational_action_proposal/);
  assert.match(migration, /capabilityInvocation/);
  assert.match(migration, /ELLIE_PROPOSAL_CAPABILITY_BINDING_PATCH_POINT_MISSING/);
});

test('human and Ellie execution share the registry and reject unbound executable Actions', () => {
  assert.match(actions, /CAPABILITY_INVOCATION_REQUIRED/);
  assert.match(registry, /validateCapabilityInvocationTarget/);
  assert.match(worker, /hasCapabilityInvocationBinding\(action\.metadata, registeredInvocation\)/);
  assert.match(worker, /AGENT_ACTION_INVOCATION_CONTRACT_MISMATCH/);
});
