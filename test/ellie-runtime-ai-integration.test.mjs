import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');

test('agent runtime invokes provider-neutral Ellie reasoning only behind an explicit feature flag', () => {
  assert.match(worker, /PLATFORM_ELLIE_AI_REASONING_ENABLED === 'true'/);
  assert.match(worker, /createInferenceAdapter/);
  assert.match(worker, /runEllieReasoning/);
  assert.match(worker, /DETERMINISTIC_FALLBACK/);
});

test('runtime reasoning tools are tenant-snapshot read-only and permission gated', () => {
  assert.match(worker, /ellie\.inspect_situation/);
  assert.match(worker, /ellie\.inspect_work_item/);
  assert.match(worker, /ellie\.inspect_organizational_intelligence/);
  assert.match(worker, /loadTenantEllieMemories/);
  assert.match(worker, /buildOrganizationalIntelligence/);
  assert.match(worker, /loadOrganizationSnapshot/);
  assert.match(worker, /snapshot: observation\.organizationalIntelligence/);
  assert.match(worker, /operatingContext: typeof \(observation\.organizationalIntelligence/);
  assert.match(worker, /knownUnknowns/);
  assert.match(worker, /recommendation\.read/);
  assert.match(worker, /permission: 'situation\.read'/);
  assert.match(worker, /permission: 'work\.read'/);
  assert.match(worker, /execution: 'READ_ONLY'/);
  assert.match(worker, /reasoningEvidenceRefs/);
  assert.match(worker, /ELLIE_REASONING_EVIDENCE_INVALID/);
});
