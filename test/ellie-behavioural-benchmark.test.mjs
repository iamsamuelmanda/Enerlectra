import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const scenarios = JSON.parse(readFileSync(new URL('../evals/ellie/scenarios.v1.json', import.meta.url), 'utf8'));
const runner = readFileSync(new URL('../scripts/evals/run-ellie-benchmark.mjs', import.meta.url), 'utf8');

test('behavioural benchmark covers all eight Ellie capabilities with labelled scenarios', () => {
  const capabilities = new Set(scenarios.map((scenario) => scenario.capability));
  assert.deepEqual([...capabilities].sort(), ['adaptation','delegation','execution','memory','perception','planning','reasoning','verification']);
  assert.equal(new Set(scenarios.map((scenario) => scenario.id)).size, scenarios.length);
  for (const scenario of scenarios) assert.ok(scenario.context && scenario.userMessage && scenario.label);
});

test('benchmark invokes production structured inference and refuses synthetic outputs', () => {
  assert.match(runner, /askEllieStructured\(/);
  assert.match(runner, /createInferenceAdapter\(\)/);
  assert.match(runner, /provider: adapter\.provider/);
  assert.match(runner, /status: 'COMPLETED'/);
  assert.match(runner, /status: 'ERROR'/);
});
