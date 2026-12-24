import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/v2/migrations/114_fix_disabled_capability_timestamp_not_null.sql', import.meta.url), 'utf8');

test('disabled capabilities retain a non-null enabled_at timestamp', () => {
  assert.match(migration, /enabled_at column is NOT NULL/);
  assert.match(migration, /v_occurrences <> 1/);
  assert.match(migration, /replace\(v_definition, v_old, 'v_now'\)/);
  assert.match(migration, /server_update_organization_context\(uuid,uuid,text,jsonb,jsonb,jsonb,text\)/);
});
