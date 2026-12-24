import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const projection = readFileSync(new URL('../supabase/v2/migrations/096_agent_trigger_actor_and_operating_context.sql', import.meta.url), 'utf8');
const schedules = readFileSync(new URL('../supabase/v2/migrations/092_agent_schedule_triggers.sql', import.meta.url), 'utf8');
const runtime = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
const adapter = readFileSync(new URL('../server/src/services/agentActionAdapters.ts', import.meta.url), 'utf8');
const approvals = readFileSync(new URL('../server/src/routes/agentApprovals.ts', import.meta.url), 'utf8');
const receipt = readFileSync(new URL('../supabase/v2/migrations/090_agent_receipt_independent_verification.sql', import.meta.url), 'utf8');
const notifications = readFileSync(new URL('../supabase/v2/migrations/115_ellie_verified_event_notifications.sql', import.meta.url), 'utf8');

test('trusted event projection creates tenant-bound durable work for the registered Ellie plan', () => {
  assert.match(projection, /insert into public\.events/);
  assert.match(projection, /'integration-event:'\|\|inbox\.id::text\|\|':'\|\|trigger_rule\.id::text/);
  assert.match(projection, /insert into public\.agent_steps/);
  assert.match(projection, /insert into public\.agent_wakeups/);
  assert.match(projection, /bind_agent_trigger_run_creator/);
  assert.match(projection, /bind_agent_trigger_operating_context/);
});

test('recurring operational checks materialize durable, deduplicated runs and occurrences', () => {
  assert.match(schedules, /for update skip locked/i);
  assert.match(schedules, /unique \(schedule_rule_id, occurrence_number\)/i);
  assert.match(schedules, /insert into public\.agent_runs/);
  assert.match(schedules, /insert into public\.agent_wakeups/);
});

test('approval is a human-authorized transition and only the registered adapter executes', () => {
  assert.match(approvals, /action\.authorize/);
  assert.match(approvals, /decideAgentApproval/);
  assert.match(runtime, /approval\.status !== 'SUCCEEDED'\) return approval/);
  assert.match(runtime, /startAgentActionAttempt/);
  assert.match(runtime, /finishAgentActionAttempt/);
  assert.match(adapter, /CREATE_FOLLOW_UP_WORK_ITEM/);
  assert.match(adapter, /execute_ellie_follow_up_work_item/);
  assert.doesNotMatch(adapter, /fetch\(|axios\.|new URL\(/);
});

test('successful action receipts require independent, tenant-scoped verification', () => {
  assert.match(receipt, /SYSTEM_ACTION_SUCCEEDED/);
  assert.match(receipt, /AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT/);
  assert.match(receipt, /AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED/);
  assert.match(receipt, /unique\(organization_id,receipt_id\)/);
});

test('notification creation is coupled to a trusted materialized run, not an arbitrary client payload', () => {
  assert.match(notifications, /after insert on public\.agent_runs/i);
  assert.match(notifications, /new\.idempotency_key like 'integration-event:%:%'/);
  assert.match(notifications, /from public\.events/);
  assert.match(notifications, /new\.idempotency_key like 'schedule:%:%'/);
  assert.match(notifications, /unique \(organization_id, agent_run_id, notification_type\)/i);
  assert.match(notifications, /on conflict \(organization_id, agent_run_id, notification_type\) do nothing/i);
});
