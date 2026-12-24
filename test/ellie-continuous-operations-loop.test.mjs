import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');

test('Ellie operational triage supports work-only permissions', () => {
  assert.match(worker, /!permissions\?\.has\('situation\.read'\) && !permissions\?\.has\('work\.read'\)/);
  assert.match(worker, /observation\.independentWorkItems/);
  assert.match(worker, /analysis\.independentWorkFindings/);
});

test('routine work is reviewed without manufacturing situations or executing actions', () => {
  assert.match(worker, /const routineWorkReview =/);
  assert.match(worker, /requiresHumanDecision: true/);
  assert.match(worker, /executionPermitted: false/);
  assert.match(worker, /source work record/);
});
