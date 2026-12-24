import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deriveOperatingModelPlan } from '../server/src/services/operatingModelPlanner.ts';

function tenant(capabilities) {
  return {
    organizationId: '123e4567-e89b-42d3-a456-426614174000',
    permissions: ['situation.read'],
    operatingContext: { profileId: 'profile-1', capabilities, policies: {} },
  };
}

test('planner routes supported work from demonstrated capabilities and evidence', () => {
  const plan = deriveOperatingModelPlan(tenant(['FIELD_SERVICE','CUSTOMER_SUPPORT','PAYMENT_RECONCILIATION']), {
    situationId: 'situation-1', severity: 'HIGH', evidenceRefs: ['situation-1','evidence-1'],
    workItems: [
      { id: 'work-field', type: 'VISIT_SITE' },
      { id: 'work-customer', type: 'CONTACT_CUSTOMER' },
      { id: 'work-finance', type: 'RECONCILE_PAYMENT' },
    ],
  });
  assert.deepEqual(plan.tasks.map(task => task.function), ['FIELD_OPERATIONS','CUSTOMER_OPERATIONS','FINANCE_OPERATIONS']);
  assert.ok(plan.tasks.every(task => task.requiresApproval));
  assert.ok(plan.tasks.every(task => task.evidenceRefs.includes('evidence-1')));
  assert.equal(plan.executionPermitted, false);
  assert.equal(plan.planningMode, 'RULE_BASED_CAPABILITY_ROUTING');
  assert.ok(plan.tasks.every(task => !('businessModel' in task)));
});

test('planner fails closed to human review when a required capability is absent', () => {
  const plan = deriveOperatingModelPlan(tenant([]), {
    situationId: 'situation-2', severity: 'CRITICAL', evidenceRefs: ['situation-2'],
    workItems: [{ id: 'work-repair', type: 'REPAIR' }],
  });
  assert.equal(plan.tasks[0].function, 'ORGANIZATIONAL_REVIEW');
  assert.equal(plan.tasks[0].operation, 'VALIDATE_REQUIRED_CAPABILITY_AND_ASSIGN_OWNER');
  assert.equal(plan.tasks[0].requiredCapability, 'MAINTENANCE');
});

test('planner accepts the canonical database work_type field', () => {
  const plan = deriveOperatingModelPlan(tenant(['MAINTENANCE']), {
    situationId: 'situation-3', severity: 'HIGH', evidenceRefs: ['situation-3'],
    workItems: [{ id: 'work-repair', work_type: 'REPAIR' }],
  });
  assert.equal(plan.tasks[0].function, 'FIELD_OPERATIONS');
  assert.equal(plan.tasks[0].operation, 'ASSESS_REPAIR_REQUIREMENT');
});

test('planner does not invent a workflow for unsupported work types', () => {
  const plan = deriveOperatingModelPlan(tenant(['FIELD_SERVICE']), {
    situationId: 'situation-4', severity: 'LOW', evidenceRefs: ['situation-4'],
    workItems: [{ id: 'work-unknown', type: 'UNKNOWN_EXTERNAL_PROCESS' }],
  });
  assert.equal(plan.tasks.length, 1);
  assert.equal(plan.tasks[0].operation, 'REVIEW_EVIDENCE_AND_ASSIGN_ACCOUNTABLE_OWNER');
});

test('planner rejects missing tenant authorization and missing evidence', () => {
  assert.throws(() => deriveOperatingModelPlan({
    ...tenant(['FIELD_SERVICE']), permissions: [],
  }, { situationId: 'situation-5', severity: 'HIGH', evidenceRefs: ['situation-5'] }),
  /OPERATING_MODEL_PLAN_CONTEXT_NOT_AUTHORIZED/);
  assert.throws(() => deriveOperatingModelPlan(tenant(['FIELD_SERVICE']), {
    situationId: 'situation-5', severity: 'HIGH', evidenceRefs: [],
  }), /OPERATING_MODEL_PLAN_EVIDENCE_REQUIRED/);
});

test('planner is registered behind tenant authorization and canonical analysis', () => {
  const workerSource = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
  assert.match(workerSource, /PLAN_OPERATIONAL_RESPONSE: planOperationalResponseHandler/);
  assert.match(workerSource, /AGENT_PLANNING_PERMISSION_REQUIRED/);
  assert.match(workerSource, /AGENT_PLANNING_ANALYSIS_REQUIRED/);
  assert.match(workerSource, /AGENT_PLANNING_OPERATING_CONTEXT_REQUIRED/);
  assert.match(workerSource, /executionPermitted: false/);
  assert.doesNotMatch(workerSource, /businessModelDependencies|workTypeBusinessModels|blockedByBusinessModels/);
});
