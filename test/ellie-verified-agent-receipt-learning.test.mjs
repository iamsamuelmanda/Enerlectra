import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/118_ellie_verified_agent_outcome_learning.sql', import.meta.url), 'utf8');
const receiptVerification = readFileSync(new URL('../supabase/v2/migrations/090_agent_receipt_independent_verification.sql', import.meta.url), 'utf8');
const feedback = readFileSync(new URL('../supabase/v2/migrations/062_atomic_ellie_feedback_learning.sql', import.meta.url), 'utf8');
const promotion = readFileSync(new URL('../supabase/v2/migrations/061_controlled_ellie_knowledge_promotion.sql', import.meta.url), 'utf8');

test('Ellie learns from the append-only link between a successful receipt and independent verification', () => {
  assert.match(migration, /after insert on public\.agent_execution_receipt_verifications/i);
  assert.match(migration, /SYSTEM_ACTION_SUCCEEDED/);
  assert.match(migration, /v_verification\.status <> 'VERIFIED'/);
  assert.match(migration, /v_verification\.action_id is distinct from v_receipt\.action_id/);
  assert.match(migration, /v_action\.status <> 'SUCCEEDED'/);
  assert.match(receiptVerification, /AGENT_RECEIPT_VERIFIER_NOT_INDEPENDENT/);
  assert.match(receiptVerification, /AGENT_RECEIPT_VERIFIER_NOT_AUTHORIZED/);
});

test('learning uses the independent verifier summary and canonical observation/event provenance', () => {
  assert.match(migration, /v_verification\.result ->> 'summary'/);
  assert.doesNotMatch(migration, /v_receipt\.evidence ->> 'result_summary'/);
  assert.match(migration, /v_verification\.observation_id/);
  assert.match(migration, /v_verification\.event_id/);
  assert.match(migration, /v_receipt\.action_attempt_id/);
  assert.match(migration, /new\.organization_id/);
});

test('learning event is idempotent and outcome memory remains an instance-level OUTCOME', () => {
  assert.match(migration, /agent-receipt:/);
  assert.match(migration, /on conflict \(organization_id, idempotency_key\)/);
  assert.match(migration, /'OUTCOME_PATTERN',\s*'OUTCOME'/);
  assert.match(migration, /'INDEPENDENT_AGENT_RECEIPT_VERIFICATION'/);
  assert.match(migration, /occurrence_count = current_memory\.occurrence_count \+ 1/);
  assert.match(migration, /valid_until = v_now \+ interval '180 days'/);
  assert.doesNotMatch(migration, /knowledge_type\s*=\s*'PATTERN'/);
  assert.match(promotion, /v_memory\.occurrence_count < 3/);
  assert.match(promotion, /v_verified_verification_count < 3/);
});

test('learning and evidence audit are committed in the same database trigger transaction', () => {
  assert.match(migration, /insert into public\.intelligence_learning_events/);
  assert.match(migration, /insert into public\.intelligence_memories/);
  assert.match(migration, /insert into public\.audit_records/);
  assert.match(migration, /security definer\s+set search_path = ''/i);
  assert.match(migration, /revoke all on function public\.learn_from_verified_agent_execution_receipt\(\)/);
});
