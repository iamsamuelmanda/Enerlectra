import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/095_cancellation_authoritative_runtime_transitions.sql', import.meta.url), 'utf8');

test('step claims require a live run lease and no pending cancellation', () => {
  const claim = migration.match(/create or replace function public\.claim_agent_steps\([\s\S]*?\n\$\$;/i)?.[0] ?? '';
  assert.match(claim, /status\s*=\s*'RUNNING'/i);
  assert.match(claim, /lease_token\s*=\s*p_run_lease_token/i);
  assert.match(claim, /lease_expires_at\s*>\s*now\(\)/i);
  assert.match(claim, /cancellation_requested_at\s+is\s+null/i);
  assert.match(claim, /for update/i);
  assert.match(claim, /for update skip locked/i);
});

test('step start is rejected if cancellation was requested after the worker check', () => {
  const start = migration.match(/create or replace function public\.start_agent_step\([\s\S]*?\n\$\$;/i)?.[0] ?? '';
  assert.match(start, /r\.cancellation_requested_at\s+is\s+null/i);
  assert.match(start, /r\.lease_token\s*=\s*p_run_lease_token/i);
  assert.match(start, /s\.lease_token\s*=\s*p_step_lease_token/i);
  assert.match(start, /r\.lease_expires_at\s*>\s*now\(\)/i);
  assert.match(start, /s\.lease_expires_at\s*>\s*now\(\)/i);
});

test('run release cannot requeue or succeed a run after cancellation was requested', () => {
  const release = migration.match(/create or replace function public\.release_agent_run\([\s\S]*?\n\$\$;/i)?.[0] ?? '';
  assert.match(release, /when cancellation_requested_at is not null[\s\S]*?then 'CANCELLED'/i);
  assert.match(release, /v_final_status in \('FAILED','CANCELLED'\)/i);
  assert.match(release, /AGENT_RUN_CANCELLED/);
  assert.match(release, /status in \('PENDING','CLAIMED','RUNNING','WAITING_APPROVAL'\)/i);
  assert.match(release, /status in \('PENDING','RETRY','PROCESSING'\)/i);
});

test('runtime functions remain service-role only', () => {
  assert.match(migration, /revoke all on function public\.claim_agent_steps\(uuid,uuid,integer,integer\) from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.claim_agent_steps\(uuid,uuid,integer,integer\) to service_role/i);
  assert.match(migration, /revoke all on function public\.start_agent_step\(uuid,uuid,uuid,uuid\) from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.release_agent_run\(uuid,uuid,text,timestamptz,jsonb,text\) to service_role/i);
});


test('trigger migration binds creators, trusted context, and exact four-step plans safely', () => {
  const triggerMigration = readFileSync(new URL('../supabase/v2/migrations/096_agent_trigger_actor_and_operating_context.sql', import.meta.url), 'utf8');
  assert.match(triggerMigration, /AGENT_TRIGGER_CREATOR_MISMATCH/);
  assert.match(triggerMigration, /if step_index <> 4 then raise exception 'AGENT_EVENT_TRIGGER_PLAN_INVALID'/);
  assert.match(triggerMigration, /if step_index <> 4 then raise exception 'AGENT_SCHEDULE_PLAN_INVALID'/);
  assert.match(triggerMigration, /revoke all on function public\.bind_agent_trigger_run_creator\(\) from public,anon,authenticated/i);
  assert.match(triggerMigration, /revoke all on function public\.bind_agent_trigger_operating_context\(\) from public,anon,authenticated/i);
});
