import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimIntegrationEvents, acknowledgeIntegrationEvent, retryIntegrationEvent,
  runIntegrationEventWorkerBatch, processIntegrationEventBatch,
} from '../server/src/services/integrationEventWorker.ts';

function mockDb(responses) {
  const calls = [];
  return { calls, rpc(name, args) {
    calls.push({ name, args });
    return Promise.resolve(responses.shift());
  } };
}

test('claims a bounded batch with explicit lease and retry policy', async () => {
  const rows = [{ id: 'event-1', lease_token: 'lease-1', attempt_count: 1 }];
  const db = mockDb([{ data: rows, error: null }]);
  assert.deepEqual(await claimIntegrationEvents(db, { limit: 4, leaseSeconds: 90, maxAttempts: 6 }), rows);
  assert.deepEqual(db.calls[0], { name: 'claim_integration_events',
    args: { p_limit: 4, p_lease_seconds: 90, p_max_attempts: 6 } });
});

test('acknowledgement is fenced by lease token', async () => {
  const db = mockDb([{ data: true, error: null }, { data: false, error: null }]);
  assert.equal(await acknowledgeIntegrationEvent(db, 'event-1', 'current'), true);
  assert.equal(await acknowledgeIntegrationEvent(db, 'event-1', 'stale'), false);
  assert.equal(db.calls[1].args.p_lease_token, 'stale');
});

test('retry reports retry, dead-letter and stale lease outcomes', async () => {
  const db = mockDb([{ data: 'RETRY', error: null }, { data: 'DEAD_LETTER', error: null }, { data: null, error: null }]);
  assert.equal(await retryIntegrationEvent(db, 'e1', 'l1', 'UPSTREAM_TIMEOUT'), 'RETRY');
  assert.equal(await retryIntegrationEvent(db, 'e2', 'l2', 'MAX_ATTEMPTS'), 'DEAD_LETTER');
  assert.equal(await retryIntegrationEvent(db, 'e3', 'old', 'STALE'), null);
});

test('worker projects each event and relies on atomic projection acknowledgement', async () => {
  const calls = [];
  const db = { rpc(name, args) {
    calls.push({ name, args });
    if (name === 'claim_integration_events') return Promise.resolve({ data: [
      { id: 'e1', lease_token: 'l1' }, { id: 'e2', lease_token: 'l2' },
    ], error: null });
    return Promise.resolve({ data: [{ observation_id: 'o1', event_id: 'v1' }], error: null });
  } };
  assert.equal(await runIntegrationEventWorkerBatch(db, { limit: 2 }), 2);
  assert.deepEqual(calls.map(x => x.name), [
    'claim_integration_events', 'project_integration_event', 'project_integration_event',
  ]);
  assert.equal(calls[1].args.p_lease_token, 'l1');
});

test('worker retries projection failures with a static safe code and bounded policy', async () => {
  const calls = [];
  const db = { rpc(name, args) {
    calls.push({ name, args });
    if (name === 'claim_integration_events') return Promise.resolve({ data: [{ id: 'e1', lease_token: 'l1' }], error: null });
    if (name === 'project_integration_event') return Promise.resolve({ data: null, error: new Error('sensitive provider detail') });
    return Promise.resolve({ data: 'RETRY', error: null });
  } };
  assert.equal(await runIntegrationEventWorkerBatch(db, { maxAttempts: 3, retryAfterSeconds: 45 }), 1);
  assert.deepEqual(calls.map(x => x.name), ['claim_integration_events', 'project_integration_event', 'retry_integration_event']);
  assert.deepEqual(calls[2].args, {
    p_event_id: 'e1', p_lease_token: 'l1',
    p_error_code: 'INTEGRATION_EVENT_PROJECTION_FAILED',
    p_retry_after_seconds: 45, p_max_attempts: 3,
  });
});

test('worker does not retry a stale projection lease', async () => {
  const calls = [];
  const db = { rpc(name, args) {
    calls.push({ name, args });
    if (name === 'claim_integration_events') return Promise.resolve({ data: [{ id: 'e1', lease_token: 'old' }], error: null });
    return Promise.resolve({ data: [], error: null });
  } };
  assert.equal(await runIntegrationEventWorkerBatch(db), 1);
  assert.deepEqual(calls.map(x => x.name), ['claim_integration_events', 'project_integration_event']);
});

test('claim fails closed on database errors', async () => {
  const db = mockDb([{ data: null, error: new Error('db down') }]);
  await assert.rejects(claimIntegrationEvents(db), /INTEGRATION_EVENT_CLAIM_FAILED/);
});


test('batch reports projected, stale, retried and dead-lettered event outcomes', async () => {
  const calls = [];
  const db = { rpc(name, args) {
    calls.push({ name, args });
    if (name === 'claim_integration_events') return Promise.resolve({ data: [
      { id: 'e1', lease_token: 'l1', attempt_count: 1 },
      { id: 'e2', lease_token: 'l2', attempt_count: 1 },
      { id: 'e3', lease_token: 'l3', attempt_count: 2 },
      { id: 'e4', lease_token: 'l4', attempt_count: 8 },
    ], error: null });
    if (name === 'project_integration_event') {
      if (args.p_event_id === 'e1') return Promise.resolve({ data: [{ observation_id: 'o1', event_id: 'v1' }], error: null });
      if (args.p_event_id === 'e2') return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: new Error('projection failed') });
    }
    if (name === 'retry_integration_event') return Promise.resolve({
      data: args.p_event_id === 'e3' ? 'RETRY' : 'DEAD_LETTER', error: null,
    });
    throw new Error('unexpected RPC ' + name);
  } };
  const result = await processIntegrationEventBatch(db, { limit: 4 });
  assert.deepEqual(result, { claimed: 4, projected: 1, stale: 1, retried: 1, deadLettered: 1 });
  const retries = calls.filter(call => call.name === 'retry_integration_event');
  assert.equal(retries[0].args.p_retry_after_seconds, 120);
  assert.equal(retries[1].args.p_retry_after_seconds, 900);
  assert.equal(retries[0].args.p_error_code, 'INTEGRATION_EVENT_PROJECTION_FAILED');
});
