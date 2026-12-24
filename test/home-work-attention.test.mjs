import test from 'node:test';
import assert from 'node:assert/strict';
import { getHomeWorkAttention } from '../client/src/lib/home-work-attention.ts';

const now = Date.parse('2026-12-08T18:00:00Z');
const sample = (id, extra = {}) => ({
  id, status: 'OPEN', priority: 'NORMAL', assigned_actor_id: 'sample-operator', ...extra,
});

test('an open normal-priority customer case without a due date still needs attention if it has no owner', () => {
  const paidNoToken = sample('paid-no-token', { assigned_actor_id: null, due_at: null });
  const [entry] = getHomeWorkAttention([paidNoToken], now);
  assert.equal(entry.item, paidNoToken);
  assert.deepEqual(entry.reasons, ['Needs an owner']);
});

test('Home prioritises urgency, does not duplicate records with several reasons, and excludes closed work', () => {
  const result = getHomeWorkAttention([
    sample('unowned', { assigned_actor_id: null }),
    sample('finished', { status: 'COMPLETED', priority: 'URGENT', assigned_actor_id: null }),
    sample('unknown-owner-field', { assigned_actor_id: undefined }),
    sample('routine'),
    sample('overdue', { due_at: '2026-12-08T17:00:00Z' }),
    sample('high', { priority: 'HIGH' }),
    sample('urgent', { priority: 'URGENT', assigned_actor_id: null, due_at: '2026-12-08T16:00:00Z' }),
  ], now);
  assert.deepEqual(result.map(entry => entry.item.id), ['urgent', 'overdue', 'high', 'unowned']);
  assert.deepEqual(result[0].reasons, ['Urgent', 'Overdue', 'Needs an owner']);
});
