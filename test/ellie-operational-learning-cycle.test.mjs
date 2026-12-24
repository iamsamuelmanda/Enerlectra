import test from 'node:test';
import assert from 'node:assert/strict';
import { runEllieOperationalLearning } from '../server/src/services/ellieOperationalLearning.ts';

test('Ellie\'s cycle calls only her learning function, bounded, and survives failures', async () => {
  const calls = [];
  const db = { rpc: async (name, args) => { calls.push([name, args]); return { data: [{ organizationId: 'a' }, { organizationId: 'b' }], error: null }; } };
  assert.equal(await runEllieOperationalLearning(db, { limit: 500 }), 2);
  assert.deepEqual(calls, [['ellie_learn_from_operations', { p_limit: 20 }]]);
  const errors = [];
  assert.equal(await runEllieOperationalLearning({ rpc: async () => ({ data: null, error: { message: 'x' } }) }, { onError: e => errors.push(e.message) }), 0);
  assert.equal(await runEllieOperationalLearning({ rpc: async () => { throw new Error('network'); } }, { onError: e => errors.push(e.message) }), 0);
  assert.deepEqual(errors, ['ELLIE_OPERATIONAL_LEARNING_FAILED', 'network']);
  process.env.ELLIE_OPERATIONAL_LEARNING_DISABLED = 'true';
  try { assert.equal(await runEllieOperationalLearning({ rpc: async () => { throw new Error('must not run'); } }), 0); }
  finally { delete process.env.ELLIE_OPERATIONAL_LEARNING_DISABLED; }
});
