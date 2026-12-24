import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('work API resolves custom work types from the authenticated tenant operating profile', async () => {
  const route = await readFile(new URL('../server/src/routes/operations.ts', import.meta.url), 'utf8');
  assert.match(route, /isOrganizationWorkTypeAllowed\(workType, tenant\.operatingContext\.profileConfiguration\)/);
  assert.match(route, /WORK_TYPE_NOT_CONFIGURED/);
  assert.match(route, /tenant\.permissions\.includes\('work\.execute'\)/);
});

test('database work creation keeps tenant membership, permission, assignment and idempotency guards', async () => {
  const migration = await readFile(new URL('../supabase/v2/migrations/155_tenant_defined_operational_work_types.sql', import.meta.url), 'utf8');
  assert.match(migration, /work_types/);
  assert.match(migration, /WORK_TYPE_NOT_CONFIGURED/);
  assert.match(migration, /WORK_EXECUTE_PERMISSION_REQUIRED/);
  assert.match(migration, /WORK_ASSIGN_PERMISSION_REQUIRED/);
  assert.match(migration, /organization_id,idempotency_key/);
  assert.match(migration, /grant execute[\s\S]*?to service_role/i);
  assert.match(migration, /length\(btrim\(work_type\)\) between 1 and 100/i);
});

test('custom work types do not create a company-specific workflow or capability dependency', async () => {
  const service = await readFile(new URL('../server/src/services/organizationWorkTypes.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(service, /Renwasol|DS Solar|Solar Move|MK Energy|PAYGO/i);
  assert.doesNotMatch(service, /business_model|operating_model_key/i);
  assert.match(service, /PLATFORM_WORK_TYPES/);
  assert.match(service, /source: 'ORGANIZATION'/);
});
