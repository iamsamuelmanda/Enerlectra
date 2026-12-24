// Remote-service safety-check attempts — recovered from !237.
//
// Migration 185 recorded exactly one immutable result per (organisation,
// session, check key): a failed check could not be re-recorded, failed attempts
// left no audit trail, and activation read the checks before updating the
// session, so a late attempt could race a stale activation read.
//
// Migrations 215 and 216 preserve every attempt, allocate attempt numbers
// atomically, and make activation a single serialised operation that evaluates
// the latest attempt for each mandatory check. The behaviour is behind
// REMOTE_SERVICE_SAFETY_RETRIES_ENABLED so the application can be released
// before the schema is deployed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const routeUrl = new URL('../server/src/routes/capabilityOperations.ts', import.meta.url);
const attemptsUrl = new URL('../supabase/v2/migrations/215_remote_service_safety_check_attempts.sql', import.meta.url);
const validationUrl = new URL('../supabase/v2/migrations/216_remote_service_safety_rpc_validation.sql', import.meta.url);
const baseUrl = new URL('../supabase/v2/migrations/185_remote_service_attributed_safety_checks.sql', import.meta.url);

test('the safety-check route records attempts through the serialised RPC when enabled', async () => {
  const route = await readFile(routeUrl, 'utf8');
  assert.ok(route.includes('REMOTE_SERVICE_SAFETY_RETRIES_ENABLED'));
  assert.ok(route.includes("rpc('record_remote_service_safety_check_attempt'"));
  assert.ok(route.includes("rpc('activate_remote_service_session_with_safety_checks'"));
  assert.ok(route.includes('REMOTE_SERVICE_SAFETY_CHECKS_REQUIRED'));
});

test('attempt recording preserves history and serialises writers per check key', async () => {
  const migration = await readFile(attemptsUrl, 'utf8');
  assert.ok(migration.includes('attempt_number integer not null default 1'));
  assert.ok(migration.includes('remote_service_safety_checks_attempt_uidx'));
  assert.ok(migration.includes('pg_advisory_xact_lock'));
  assert.ok(migration.includes('security definer'));
  assert.ok(migration.includes('select coalesce(max(attempt_number), 0) + 1'));
  assert.ok(migration.includes("v_session_status not in ('REQUESTED','APPROVAL_PENDING','APPROVED')"));
});

test('activation evaluates the latest attempt for every mandatory check', async () => {
  const migration = await readFile(attemptsUrl, 'utf8');
  assert.ok(migration.includes('select distinct on (check_key)'));
  assert.ok(migration.includes('order by check_key, attempt_number desc'));
  assert.ok(migration.includes('activate_remote_service_session_with_safety_checks'));
  assert.ok(migration.includes('for update'));
  assert.ok(migration.includes("v_session.status <> 'APPROVED'"));
});

test('the activation checklist matches the application canonical checklist', async () => {
  const route = await readFile(routeUrl, 'utf8');
  const migration = await readFile(attemptsUrl, 'utf8');
  const applicationKeys = [...route.matchAll(/'([a-z_]+)'/g)]
    .map((match) => match[1])
    .filter((key) => key.includes('_') && !key.startsWith('REMOTE_'));
  const required = [
    'operator_and_customer_authority',
    'target_identity',
    'customer_consent_and_scope',
    'risk_assessment_and_controls',
    'safe_state_and_control_measures',
    'stop_and_recovery_plan',
    'communications_and_supervision',
  ];
  for (const key of required) {
    assert.ok(applicationKeys.includes(key), `the route must require ${key}`);
    assert.ok(migration.includes(`'${key}'`), `the activation RPC must require ${key}`);
  }
  const declared = migration.match(/v_required text\[\]\s*:=\s*array\[([\s\S]*?)\];/);
  assert.ok(declared, 'the activation RPC must declare its mandatory checklist');
  const declaredKeys = [...declared[1].matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
  assert.deepEqual(declaredKeys.sort(), [...required].sort());
});

test('the safety RPCs independently validate active actors and traceable evidence', async () => {
  const migration = await readFile(validationUrl, 'utf8');
  assert.ok(migration.includes("m.status='ACTIVE'"));
  assert.ok(migration.includes("a.status='ACTIVE'"));
  assert.ok(migration.includes('jsonb_array_elements(p_evidence)'));
  assert.ok(migration.includes("jsonb_typeof(item->'type')"));
  assert.ok(migration.includes("jsonb_typeof(item->'reference')"));
  assert.ok(migration.includes("p_expected_status<>'APPROVED'"));
  assert.ok(migration.includes('p_outcome is null'));
  assert.ok(migration.includes('remote_service_safety_evidence_is_valid'));
});

test('the attributed safety checks remain append-only and separately attributed', async () => {
  const base = await readFile(baseUrl, 'utf8');
  assert.ok(base.includes('performed_by uuid not null'));
  assert.ok(base.includes('force row level security'));
  assert.ok(base.includes('before update or delete'));
  assert.ok(base.includes('unique (organization_id, session_id, check_key)'));
});

test('the one-result-per-check constraint is replaced by per-attempt uniqueness', async () => {
  const migration = await readFile(attemptsUrl, 'utf8');
  assert.ok(migration.includes('drop constraint if exists remote_service_safety_checks_organization_id_session_id_check_key_key'));
  assert.ok(
    migration.includes(
      'on public.remote_service_safety_checks(organization_id,session_id,check_key,attempt_number)',
    ),
  );
});

test('the repair locates the old constraint by columns and preserves the attempt index', async () => {
  const repair = await readFile(new URL('../supabase/v2/migrations/225_remote_service_retry_constraint_repair.sql', import.meta.url), 'utf8');
  assert.match(repair, /pg_catalog\.pg_index[\s\S]*indisvalid[\s\S]*indisunique/);
  assert.match(repair, /REMOTE_SERVICE_ATTEMPT_UNIQUENESS_REQUIRED[\s\S]*c\.conkey = base_columns/);
  assert.match(repair, /drop constraint %I/);
});

test('the page keeps the failed attempt retryable and uses only the latest verified evidence', async () => {
  const {readRemoteSafetyChecklist}=await import('../client/src/lib/remote-safety-checklist.ts');
  const requirements=[{key:'identity'},{key:'consent'}];
  const proof=[{type:'CASE',reference:'verified test source'}];
  const failed={check_key:'identity',attempt_number:1,passed:false,evidence:proof};
  const passed={...failed,attempt_number:2,passed:true};
  const consent={...passed,check_key:'consent',attempt_number:1};
  const old=readRemoteSafetyChecklist([failed,consent],requirements,true);
  assert.equal(old.requiredComplete,false);
  assert.equal(old.failed,true);
  assert.ok(old.pickable.some(x=>x.key==='identity'));
  const current=readRemoteSafetyChecklist([passed,failed,consent],requirements,true);
  assert.equal(current.requiredComplete,true);
  assert.equal(current.failed,false);
  assert.equal(current.latest.get('identity').attempt_number,2);
  assert.equal(readRemoteSafetyChecklist([passed,failed,consent,{...passed,attempt_number:3,passed:false}],requirements,true).requiredComplete,false);
  assert.equal(readRemoteSafetyChecklist([failed,consent],requirements,false).pickable.length,0);
  assert.equal(readRemoteSafetyChecklist([passed,{...consent,evidence:[]}],requirements,true).requiredComplete,false);
});

test('malformed persisted evidence is incomplete without crashing either checklist mode', async () => {
  const {readRemoteSafetyChecklist}=await import('../client/src/lib/remote-safety-checklist.ts');
  const proof={type:'CASE',reference:'verified test source'};
  const requirement={key:'identity'};
  const check={check_key:requirement.key,attempt_number:1,passed:true};
  for(const retries of [false,true]) {
    for(const evidence of [[null],[{type:1,reference:'record'}],[{type:'CASE',reference:1}],[proof,null],[{...proof,reference:'  '}],{},null]) {
      const state=readRemoteSafetyChecklist([{...check,evidence}],[requirement],retries);
      assert.equal(state.requiredComplete,false,JSON.stringify({retries,evidence}));
      assert.equal(state.failed,true);
      assert.deepEqual(state.pickable,retries?[requirement]:[]);
    }
    assert.equal(readRemoteSafetyChecklist([{...check,evidence:[proof]}],[requirement],retries).requiredComplete,true);
  }
});
