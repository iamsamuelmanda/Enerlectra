import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const routes = readFileSync(new URL('../server/src/routes/ellie.ts', import.meta.url), 'utf8');
const migration = readFileSync(new URL('../supabase/v2/migrations/170_ellie_recurring_review_schedule_identity.sql', import.meta.url), 'utf8');

test('recurring monitoring is opt-in, tenant-bound and requires trusted operating context', () => {
  assert.match(routes, /router\.post\('\/ellie\/monitoring'/);
  assert.match(routes, /recommendation\.generate/);
  assert.match(routes, /situation\.read.*work\.read/s);
  assert.match(routes, /created_by_actor_id: tenant\.actorId/);
  assert.match(routes, /operating_context: operatingContext/);
  assert.match(routes, /OBSERVE_OPERATIONAL_STATE/);
  assert.match(routes, /ANALYZE_OPERATIONAL_STATE/);
  assert.match(routes, /PLAN_OPERATIONAL_RESPONSE/);
  assert.match(routes, /REQUEST_APPROVAL/);
  assert.match(routes, /\[3600, 21600, 86400\]/);
});

test('initiative evidence identifiers are reduced to source identity without observation-read permission', () => {
  assert.match(routes, /const canReadEvidence = tenant\.permissions\.includes\('observation\.read'\)/);
  assert.match(routes, /evidence_refs: canReadEvidence \? item\.evidence_refs : \(item\.source_ref \? \[item\.source_ref\] : \[\]\)/);
});
test('initiative lifecycle requires scoped permissions and active same-tenant assignees', () => {
  assert.match(routes, /router\.patch\('\/ellie\/initiatives\/:initiativeId'/);
  assert.match(routes, /work\.assign/);
  assert.match(routes, /recommendation\.generate/);
  assert.match(routes, /\.eq\('organization_id', tenant\.organizationId\)/);
  assert.match(routes, /Assignee must be an active member of this organisation/);
  assert.match(routes, /ELLIE_INITIATIVE_CONCURRENT_UPDATE/);
});

test('initiative assignment requires both an active membership and an active actor', () => {
  assert.match(routes, /Assignee actor must be active/);
  assert.match(routes, /assigneeActor\.status !== 'ACTIVE'/);
});
test('one recurring Ellie review schedule is allowed per organisation', () => {
  assert.match(migration, /create unique index if not exists agent_schedule_ellie_continuous_review_org_uidx/);
  assert.match(migration, /organization_id, agent_key/);
});
