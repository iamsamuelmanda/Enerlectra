import test from 'node:test';
import assert from 'node:assert/strict';
import { dropUnknownInferenceReferences, validateInferenceAgainstContext } from '../server/src/routes/ellie.ts';

const context = {
  evidence: [{ id: 'ev-1', resourceId: 'asset-1' }], situations: [{ id: 'sit-1', resourceId: 'asset-1' }],
  work: [{ id: 'work-1' }], memories: [], operationalDigest: { customers: [{ id: 'cust-1' }], sites: [], assets: [] },
};

test('an answer that cites unknown records keeps its text and loses only the unknown references', () => {
  const inference = { summary: 'Collections fell.', rationale: 'Money collected is down 78%.', recommendationType: 'INVESTIGATE', confidence: 0.7,
    evidenceUsed: ['ev-1', 'made-up'], targetSituationId: 'sit-unknown', targetResourceIds: ['cust-1', 'not-in-context'],
    proposedWorkType: 'FIELD_CHECK', learningSignal: 'x' };
  assert.throws(() => validateInferenceAgainstContext(structuredClone(inference), context));
  const kept = dropUnknownInferenceReferences(inference, context);
  assert.deepEqual(kept.evidenceUsed, ['ev-1']);
  assert.deepEqual(kept.targetResourceIds, ['cust-1']);
  assert.equal(kept.targetSituationId, '');
  assert.equal(kept.proposedWorkType, undefined);
  assert.equal(kept.summary, 'Collections fell.');
  assert.doesNotThrow(() => validateInferenceAgainstContext(kept, context));
});
