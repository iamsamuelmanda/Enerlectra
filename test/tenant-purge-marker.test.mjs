import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/150_persist_tenant_purge_marker.sql', import.meta.url), 'utf8');

test('tenant aggregate purge marker survives the BEFORE DELETE trigger for cascading evidence cleanup', () => {
  assert.match(migration, /private\.mark_tenant_aggregate_purge/);
  assert.match(migration, /security definer/i);
  assert.match(migration, /pg_catalog\.set_config\('app\.tenant_aggregate_purge_id',old\.id::text,true\)/);
  assert.doesNotMatch(migration, /set search_path/i);
});
