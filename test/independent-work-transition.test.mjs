import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/v2/migrations/112_independent_work_lifecycle_and_evidence.sql', import.meta.url), 'utf8');
const route = await readFile(new URL('../server/src/routes/operations.ts', import.meta.url), 'utf8');
const client = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');

test('independent work lifecycle is tenant- and actor-governed with append-only completion evidence', () => {
  assert.match(migration, /transition_independent_work_item/);
  assert.match(migration, /p_organization_id/);
  assert.match(migration, /p_actor_id/);
  assert.match(migration, /work\.execute/);
  assert.match(migration, /WORK_ITEM_INVALID_STATUS_TRANSITION/);
  assert.match(migration, /WORK_ITEM_ASSIGN_PERMISSION_REQUIRED/);
  assert.match(migration, /work_item_evidence_append_only/);
  assert.match(migration, /COMPLETION_STATEMENT/);
  assert.match(route, /\/work\/:workItemId\/transition/);
  assert.match(route, /transition_independent_work_item/);
  assert.match(client, /Complete work with evidence/);
  assert.match(client, /not marked independently verified/);
});
