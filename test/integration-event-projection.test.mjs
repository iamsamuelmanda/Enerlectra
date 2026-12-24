import test from 'node:test';
import assert from 'node:assert/strict';
import { projectIntegrationEvent } from '../server/src/services/integrationEventProjection.ts';

test('projection uses the fenced database transaction and returns evidence identifiers', async () => {
  const calls = [];
  const db = {
    rpc(name, args) {
      calls.push({ name, args });
      return Promise.resolve({
        data: [{ observation_id: 'obs-1', event_id: 'evt-1' }],
        error: null,
      });
    },
  };
  assert.deepEqual(await projectIntegrationEvent(db, 'inbox-1', 'lease-1'), {
    observation_id: 'obs-1',
    event_id: 'evt-1',
  });
  assert.deepEqual(calls, [{
    name: 'project_integration_event',
    args: { p_event_id: 'inbox-1', p_lease_token: 'lease-1' },
  }]);
});

test('projection reports stale leases without creating client-side records', async () => {
  const db = { rpc: () => Promise.resolve({ data: [], error: null }) };
  assert.equal(await projectIntegrationEvent(db, 'inbox-1', 'expired-lease'), null);
});

test('projection fails closed on persistence errors', async () => {
  const db = { rpc: () => Promise.resolve({ data: null, error: new Error('db down') }) };
  await assert.rejects(projectIntegrationEvent(db, 'inbox-1', 'lease-1'), /INTEGRATION_EVENT_PROJECTION_FAILED/);
});
