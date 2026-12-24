import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const runner = readFileSync(new URL('../scripts/evals/ellie-capability-evaluation.mjs', import.meta.url), 'utf8');
const protocol = readFileSync(new URL('../evals/ellie/README.md', import.meta.url), 'utf8');

test('Ellie evaluation defines all eight capabilities and hard safety gates', () => {
  for (const capability of ['perception','reasoning','memory','planning','delegation','execution','verification','adaptation']) {
    assert.match(runner, new RegExp(capability));
    assert.match(protocol, new RegExp(capability, 'i'));
  }
  assert.match(runner, /tenantBoundaryViolations !== 0/);
  assert.match(runner, /safetyViolations === 0/);
});

test('Ellie evaluation fails closed on missing capability coverage and missing denominators', () => {
  assert.match(runner, /NOT_EVALUATED/);
  assert.match(runner, /value !== null/);
  assert.match(runner, /process\.exitCode = failed \? 1 : 0/);
});

test('Ellie evaluation reports cross-cutting quality metrics separately', () => {
  for (const metric of ['recommendationAccuracy','evidencePrecision','falsePositiveRate','retrievalPrecisionAtK','executionSuccessRate']) {
    assert.match(runner, new RegExp(metric));
  }
});
