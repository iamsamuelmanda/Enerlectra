import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/149_tenant_aggregate_purge_cascade.sql', import.meta.url), 'utf8');

test('append-only evidence can be removed only under the organization aggregate-purge marker', () => {
  assert.match(migration, /current_setting\('app\.tenant_aggregate_purge_id',true\)/);
  assert.match(migration, /old\.organization_id::text/);
  assert.match(migration, /AGENT_EVIDENCE_IS_APPEND_ONLY/);
  assert.doesNotMatch(migration, /pg_trigger_depth\(\)\s*>\s*1/);
});
