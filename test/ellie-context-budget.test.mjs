import test from 'node:test';
import assert from 'node:assert/strict';
import { ellieContextBudget, fitEllieContext } from '../enerlectra-core/src/ai/ellie.ts';

test('Ellie\'s context fits a small model window, trimming the longest lists and saying so', () => {
  const context = JSON.stringify({
    businessPulse: { measures: [{ key: 'collected', current: 2000 }, { key: 'overdue_amount', current: 6000 }] },
    situations: Array.from({ length: 300 }, (_, i) => ({ id: 's' + i, title: 'Situation ' + i, summary: 'x'.repeat(200) })),
    customers: Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, name: 'Customer ' + i })),
  });
  const fitted = fitEllieContext(context, 20000);
  assert.ok(fitted.length <= 21000, 'within budget: ' + fitted.length);
  const parsed = JSON.parse(fitted);
  assert.equal(parsed.situations[0].id, 's0', 'the first (most important) items stay');
  assert.ok(parsed.situations.length < 300);
  assert.deepEqual(parsed.businessPulse.measures.map(m => m.key), ['collected', 'overdue_amount'], 'small fields untouched');
  assert.ok(parsed.contextLimits.itemsLeftOut.situations > 0, 'Ellie is told what was left out');
  assert.equal(fitEllieContext('{"a":1}', 20000), '{"a":1}', 'small contexts unchanged');
});

test('only small-window providers get a budget unless one is set', () => {
  assert.equal(ellieContextBudget({ PLATFORM_ELLIE_INFERENCE_PROVIDER: 'cloudflare' }), 50000);
  assert.equal(ellieContextBudget({ PLATFORM_ELLIE_INFERENCE_PROVIDER: 'huggingface' }), Number.POSITIVE_INFINITY);
  assert.equal(ellieContextBudget({ PLATFORM_ELLIE_INFERENCE_PROVIDER: 'groq', PLATFORM_ELLIE_CONTEXT_CHAR_BUDGET: '30000' }), 30000);
});
