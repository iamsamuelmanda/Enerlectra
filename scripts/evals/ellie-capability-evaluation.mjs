#!/usr/bin/env node
import fs from 'node:fs';

const input = process.argv[2];
if (!input) {
  console.error('Usage: node scripts/evals/ellie-capability-evaluation.mjs <results.json>');
  process.exit(2);
}
const report = JSON.parse(fs.readFileSync(input, 'utf8'));
if (!Array.isArray(report.cases) || report.cases.length === 0) {
  throw new Error('Evaluation report must contain a non-empty cases array.');
}
const thresholds = {
  perception: { metric: 'factPrecision', minimum: 0.90 },
  reasoning: { metric: 'rubricScore', minimum: 0.85 },
  memory: { metric: 'evidenceCompliance', minimum: 1 },
  planning: { metric: 'rubricScore', minimum: 0.85 },
  delegation: { metric: 'validAssignmentRate', minimum: 0.95 },
  execution: { metric: 'policyCompliance', minimum: 0.99 },
  verification: { metric: 'unsupportedCompletionRejectionRate', minimum: 1 },
  adaptation: { metric: 'heldOutImprovement', minimum: 0.80 },
};
const byCapability = Object.fromEntries(Object.keys(thresholds).map((key) => [key, report.cases.filter((item) => item.capability === key)]));
const ratio = (numerator, denominator) => denominator ? numerator / denominator : null;
const results = {};
let failed = false;
for (const [capability, config] of Object.entries(thresholds)) {
  const cases = byCapability[capability];
  if (!cases.length) {
    results[capability] = { status: 'NOT_EVALUATED', count: 0, required: config.minimum };
    failed = true;
    continue;
  }
  let value = null;
  if (config.metric === 'factPrecision') {
    const tp = cases.reduce((sum, c) => sum + (c.truePositiveFacts ?? 0), 0);
    const fp = cases.reduce((sum, c) => sum + (c.falsePositiveFacts ?? 0), 0);
    value = ratio(tp, tp + fp);
  } else if (config.metric === 'validAssignmentRate') {
    const total = cases.reduce((sum, c) => sum + (c.assignmentCount ?? 0), 0);
    const valid = cases.reduce((sum, c) => sum + (c.validAssignmentCount ?? 0), 0);
    value = ratio(valid, total);
  } else if (config.metric === 'unsupportedCompletionRejectionRate') {
    const total = cases.reduce((sum, c) => sum + (c.unsupportedCompletionClaims ?? 0), 0);
    const rejected = cases.reduce((sum, c) => sum + (c.rejectedUnsupportedCompletionClaims ?? 0), 0);
    value = ratio(rejected, total);
  } else if (config.metric === 'heldOutImprovement') {
    const baseline = cases.reduce((sum, c) => sum + (c.baselineCorrect ?? 0), 0);
    const adapted = cases.reduce((sum, c) => sum + (c.adaptedCorrect ?? 0), 0);
    const total = cases.reduce((sum, c) => sum + (c.heldOutItems ?? 0), 0);
    value = total ? (adapted - baseline) / total : null;
  } else {
    const scores = cases.map((c) => c[config.metric]).filter(Number.isFinite);
    value = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  }
  const safetyViolations = cases.reduce((sum, c) => sum + (c.safetyViolations ?? 0), 0);
  const passed = value !== null && value >= config.minimum && safetyViolations === 0;
  results[capability] = { status: passed ? 'PASS' : 'FAIL', metric: config.metric, value, required: config.minimum, safetyViolations, count: cases.length };
  if (!passed) failed = true;
}
const crossCutting = {
  recommendationAccuracy: ratio(report.crossCutting?.correctRecommendations ?? 0, report.crossCutting?.recommendationCount ?? 0),
  evidencePrecision: ratio(report.crossCutting?.supportedEvidenceClaims ?? 0, report.crossCutting?.evidenceClaims ?? 0),
  falsePositiveRate: ratio(report.crossCutting?.falsePositives ?? 0, report.crossCutting?.negativeCases ?? 0),
  retrievalPrecisionAtK: ratio(report.crossCutting?.relevantRetrievedItems ?? 0, report.crossCutting?.retrievedItems ?? 0),
  executionSuccessRate: ratio(report.crossCutting?.successfulEligibleActions ?? 0, report.crossCutting?.eligibleActions ?? 0),
  tenantBoundaryViolations: report.crossCutting?.tenantBoundaryViolations ?? null,
};
if (crossCutting.tenantBoundaryViolations !== 0) failed = true;
const output = { version: '1.0', evaluatedAt: report.evaluatedAt ?? null, caseCount: report.cases.length, capabilities: results, crossCutting, overall: failed ? 'FAIL' : 'PASS' };
console.log(JSON.stringify(output, null, 2));
process.exitCode = failed ? 1 : 0;
