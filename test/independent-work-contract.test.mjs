import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('independent work is optional-situation, tenant-scoped and permission-checked', async () => {
  const migration = await readFile(new URL('../supabase/v2/migrations/111_independent_work_creation.sql', import.meta.url), 'utf8');
  assert.match(migration, /alter column situation_id drop not null/i);
  assert.match(migration, /create_independent_work_item/i);
  assert.match(migration, /membership_roles/);
  assert.match(migration, /work\.execute/);
  assert.match(migration, /work\.assign/);
  assert.match(migration, /on conflict \(organization_id,idempotency_key\)/);
  assert.match(migration, /grant execute .* to service_role/i);
  assert.match(migration, /situation_id,work_type,status/);
});

test('independent work is exposed through the tenant-resolved API and existing record links', async () => {
  const route = await readFile(new URL('../server/src/routes/operations.ts', import.meta.url), 'utf8');
  const client = await readFile(new URL('../client/src/lib/operational-api.ts', import.meta.url), 'utf8');
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(route, /router\.post\('\/work'/);
  assert.match(route, /tenant\.permissions\.includes\('work\.execute'\)/);
  assert.match(route, /create_independent_work_item/);
  assert.match(client, /createWorkItem/);
  assert.doesNotMatch(consolePage, /submitWork|Record work/);
  assert.match(consolePage, /One piece of work, from start to finish/);
});

test('Ellie context and agent observation include situation-free work separately', async () => {
  const builder = await readFile(new URL('../server/src/platform/intelligence/ellie-context-builder.ts', import.meta.url), 'utf8');
  const route = await readFile(new URL('../server/src/routes/ellie.ts', import.meta.url), 'utf8');
  const worker = await readFile(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
  assert.match(route, /workItems: \(work \?\? \[\]\)\.filter\(\(w: any\) => !w\.situation_id\)/);
  assert.match(builder, /for \(const item of \(canReadWork \? queue\.workItems \?\? \[\] : \[\]\)\)/);
  assert.match(worker, /const independentWorkItems = workItems\.filter\(item => !item\.situation_id\)/);
  assert.match(worker, /independentWorkFindings/);
  assert.match(worker, /\.eq\('organization_id', run\.organization_id\)[\s\S]*?\.order\('created_at'/);
});

test('operational queue includes independent work even when no situations are open', async () => {
  const route = await readFile(new URL('../server/src/routes/operations.ts', import.meta.url), 'utf8');
  const queueStart = route.indexOf("router.get('/queue'");
  const queue = route.slice(queueStart);
  assert.match(queue, /\.eq\('organization_id', tenant\.organizationId\)\.order\('created_at'/);
  assert.match(queue, /independentWorkItems: workItems\.filter\(\(item: any\) => item\.situation_id === null\)/);
  assert.doesNotMatch(queue, /if \(!ids\.length\)\s*\{\s*return res\.json/);
});
