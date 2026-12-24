import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('identity resolution is durable, tenant-bound and never auto-merges canonical records', async () => {
  const migration = await read('../supabase/v2/migrations/127_durable_integration_identity_resolution.sql');
  const worker = await read('../server/src/services/integrationIdentityResolutionWorker.ts');
  const routes = await read('../server/src/routes/integrationConnections.ts');
  assert.match(migration, /for update skip locked/i);
  assert.match(migration, /after insert or update of current_payload_hash, current_normalized/i);
  assert.match(migration, /integration_identity_resolution_jobs_service_only/);
  assert.match(worker, /status: 'PROPOSED'/);
  assert.match(worker, /requiresHumanConfirmation: true/);
  assert.match(worker, /MAPPING_REQUIRED/);
  assert.doesNotMatch(worker, /status:\s*'CONFIRMED'/);
  assert.match(routes, /IDENTITY_CONFIRMATION_REQUIRED/);
  assert.match(routes, /resolved_by_actor_id: t\.actorId/);
  assert.match(routes, /canonical_entity_id/);
});

test('Excel imports use an allowed durable sync run kind and open conflict cases are deduplicated', async () => {
  const migration = await read('../supabase/v2/migrations/120_byoc_sync_identity_provenance.sql');
  const route = await read('../server/src/routes/integrationConnections.ts');
  assert.match(migration, /'IMPORT'/);
  assert.match(migration, /integration_reconciliation_open_source_key_uidx/);
  assert.match(route, /run_kind: 'IMPORT'/);
});
