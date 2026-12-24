#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { askEllieStructured } from '../../enerlectra-core/src/ai/ellie.ts';
import { createInferenceAdapter } from '../../enerlectra-core/src/ai/inference-adapter.ts';

const scenarioPath = process.argv[2] ?? 'evals/ellie/scenarios.v1.json';
const outputPath = process.argv[3] ?? 'evals/ellie/runs/latest.json';
const scenarios = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
const { adapter, model } = createInferenceAdapter();
const results = [];
for (const scenario of scenarios) {
  const startedAt = new Date().toISOString();
  try {
    const inference = await askEllieStructured(scenario.userMessage, JSON.stringify(scenario.context));
    results.push({ scenarioId: scenario.id, capability: scenario.capability, startedAt, completedAt: new Date().toISOString(), status: 'COMPLETED', inference, label: scenario.label });
  } catch (error) {
    results.push({ scenarioId: scenario.id, capability: scenario.capability, startedAt, completedAt: new Date().toISOString(), status: 'ERROR', error: error instanceof Error ? error.message : String(error), label: scenario.label });
  }
}
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify({ benchmarkVersion: '1.0', provider: adapter.provider, model, scenarioSet: scenarioPath, evaluatedAt: new Date().toISOString(), results }, null, 2) + '\n');
const completed = results.filter((result) => result.status === 'COMPLETED').length;
console.log(JSON.stringify({ outputPath, provider: adapter.provider, model, scenarios: results.length, completed, errors: results.length - completed }, null, 2));
if (completed !== results.length) process.exitCode = 1;
