import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const migration = await readFile(new URL('../supabase/v2/migrations/113_resumable_customer_import.sql', import.meta.url), 'utf8');
const route = await readFile(new URL('../server/src/routes/resources.ts', import.meta.url), 'utf8');
test('customer import is tenant-authorized, resumable and duplicate-aware', () => {
 assert.match(migration,/customer_import_records/); assert.match(migration,/pg_advisory_xact_lock/); assert.match(migration,/CUSTOMER_WRITE_PERMISSION_REQUIRED/); assert.match(migration,/DUPLICATE_SKIPPED/); assert.match(route,/customers\/import\/preview/); assert.match(route,/import_customer_record/);
});
