import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../server/src/routes/verifications.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/v2/migrations/090_agent_receipt_independent_verification.sql', import.meta.url), 'utf8');

test('receipt verification route requires a verified action and canonical observation', () => {
  assert.match(route, /b\.status !== 'VERIFIED'/);
  assert.match(route, /!b\.actionId/);
  assert.match(route, /!b\.observationId/);
  assert.match(route, /p_verified_by_actor_id: tenant\.actorId/);
});

test('receipt verification link is retryable and does not misreport a valid verification as failed', () => {
  assert.match(route, /router\.post\('\/:verificationId\/agent-receipts\/:receiptId'/);
  assert.match(route, /status: 'PENDING', code: 'RECEIPT_VERIFICATION_LINK_FAILED'/);
  assert.match(route, /status: linked\.data === 'ALREADY_LINKED' \? 'ALREADY_LINKED' : 'LINKED'/);
});

test('database link enforces tenant, successful action, evidence and independent verifier', () => {
  assert.match(migration, /foreign key\(organization_id,receipt_id\)/i);
  assert.match(migration, /foreign key\(organization_id,verification_id\)/i);
  assert.match(migration, /v_receipt\.receipt_type<>'SYSTEM_ACTION_SUCCEEDED'/);
  assert.match(migration, /v_verification\.status<>'VERIFIED'/);
  assert.match(migration, /AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT/);
  assert.match(migration, /grant execute on function public\.link_agent_execution_receipt_verification[^;]+to service_role/i);
});
