import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const fixtureLeaseTokens = [randomUUID(), randomUUID()];

const worker = readFileSync(new URL('../server/src/services/agentRuntimeWorker.ts', import.meta.url), 'utf8');
const store = readFileSync(new URL('../server/src/services/agentRuntimeStore.ts', import.meta.url), 'utf8');
const proposalMigration = readFileSync(new URL('../supabase/v2/migrations/099_ellie_evidence_backed_action_proposals.sql', import.meta.url), 'utf8');
const executionMigration = readFileSync(new URL('../supabase/v2/migrations/098_ellie_follow_up_work_item_action.sql', import.meta.url), 'utf8');
const roleGuardMigration = readFileSync(new URL('../supabase/v2/migrations/101_lock_ellie_roles_to_system_actor.sql', import.meta.url), 'utf8');
const approvalMigration = readFileSync(new URL('../supabase/v2/migrations/075_agent_approval_decision_resume.sql', import.meta.url), 'utf8');

test('Ellie creates proposals only from supported evidence-backed operational plan tasks', () => {
  assert.match(worker, /create_ellie_operational_action_proposal/);
  assert.match(worker, /task\.consequenceClass === 'OPERATIONAL'/);
  assert.match(worker, /task\.requiresApproval === true/);
  assert.match(worker, /task\.function === 'FIELD_OPERATIONS'/);
  assert.doesNotMatch(worker, /blockedByBusinessModels|businessModelDependencies|workTypeBusinessModels/);
  assert.match(proposalMigration, /ELLIE_PROPOSAL/);
  assert.match(proposalMigration, /ELLIE_PROPOSAL_EVIDENCE_NOT_IN_ANALYSIS/);
  assert.match(proposalMigration, /requested_by_actor_id/);
  assert.match(proposalMigration, /'PROPOSED'/);
});

test('Ellie proposal identity can create but cannot authorize or execute actions', () => {
  assert.match(proposalMigration, /values \('action\.create'/);
  assert.doesNotMatch(proposalMigration, /values \('action\.authorize'/);
  assert.doesNotMatch(proposalMigration, /values \('work\.execute'/);
  assert.match(approvalMigration, /AGENT_APPROVAL_SEPARATION_OF_DUTIES_REQUIRED/);
  assert.match(proposalMigration, /grant execute on function public\.create_ellie_operational_action_proposal[\s\S]*to service_role/);
});

test('approval resume reuses the decided approval row instead of creating a second request', () => {
  assert.match(store, /order\('created_at', \{ ascending: false \}\)/);
  assert.match(store, /if \(existing\.data\) return existing\.data/);
  assert.match(worker, /approval\.status === 'PENDING'/);
  assert.match(worker, /approval\.status === 'APPROVED'/);
  assert.match(worker, /approval\.status === 'REJECTED' \|\| approval\.status === 'EXPIRED'/);
});

test('the approval step continues into the registered action adapter only after approval', () => {
  assert.match(worker, /const approvalAndExecute: AgentStepHandler/);
  assert.match(worker, /if \(approval\.status !== 'SUCCEEDED'\) return approval/);
  assert.match(worker, /REQUEST_APPROVAL: approvalAndExecute/);
  assert.match(worker, /startAgentActionAttempt/);
  assert.match(worker, /finishAgentActionAttempt/);
  assert.match(worker, /finishAgentActionAttempt/);
});

// Exact receipt recovery is exercised through real handlers in agent-runtime-store.test.mjs

test('approved proposal resumes the same approval step into the action adapter', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const organizationId = '123e4567-e89b-42d3-a456-426614174000';
  const runId = '123e4567-e89b-42d3-a456-426614174001';
  const stepId = '123e4567-e89b-42d3-a456-426614174002';
  const actionId = '123e4567-e89b-42d3-a456-426614174003';
  const attemptId = '123e4567-e89b-42d3-a456-426614174004';
  let approvalStatus = 'APPROVED';
  let adapterCalls = 0;
  const rpcCalls = [];
  const planStep = { id: 'plan-step', output: { proposedActionId: actionId, proposedActionConsequenceClass: 'OPERATIONAL', proposedActionRationale: 'Evidence-backed follow-up.' } };
  const action = {
    id: actionId, organization_id: organizationId, action_type: 'CREATE_FOLLOW_UP_WORK_ITEM',
    consequence_class: 'OPERATIONAL', status: 'AUTHORIZED',
    metadata: { capabilityInvocation: { capabilityKey: 'enerlectra.work', operationKey: 'create_follow_up', contractVersion: 1 } },
    target: { workType: 'INVESTIGATE', priority: 'HIGH', title: 'Follow up', description: 'Evidence-backed follow-up.' },
  };
  const serviceDb = {
    from(table) {
      let hasSequenceFilter = false;
      const query = {
        select() { return query; },
        eq() { return query; }, is() { return query; },
        gt() { hasSequenceFilter = true; return query; },
        lt() { return query; },
        order() { return query; },
        limit() { return query; },
        maybeSingle: async () => ({
          data: table === 'agent_steps' && hasSequenceFilter ? null
            : table === 'agent_steps' ? planStep
              : table === 'agent_approval_requests' ? { id: 'approval-1', status: approvalStatus }
                : table === 'actions' ? action : null,
          error: null,
        }),
      };
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'start_agent_action_attempt') {
        return { data: { status: 'STARTED', attempt_id: attemptId }, error: null };
      }
      if (name === 'finish_agent_action_attempt') return { data: true, error: null };
      throw new Error('Unexpected RPC: ' + name);
    },
  };
  const handler = createAgentStepHandlers({
    CREATE_FOLLOW_UP_WORK_ITEM: async context => {
      adapterCalls += 1;
      assert.equal(context.actionId, actionId);
      assert.equal(context.runId, runId);
      assert.equal(context.stepId, stepId);
      assert.ok(context.runLeaseToken);
      assert.ok(context.stepLeaseToken);
      return { status: 'SUCCEEDED', resultCode: 'FOLLOW_UP_CREATED', evidence: { workItemId: 'work-1' } };
    },
  }).REQUEST_APPROVAL;
  const context = {
    serviceDb,
    run: { id: runId, organization_id: organizationId, requested_by_actor_id: '123e4567-e89b-42d3-a456-426614174005', lease_token: fixtureLeaseTokens[0] },
    step: { id: stepId, organization_id: organizationId, sequence_number: 3, step_type: 'REQUEST_APPROVAL', input: { consequenceClass: 'OPERATIONAL', reason: 'Review proposal.' }, lease_token: fixtureLeaseTokens[1] },
    signal: new AbortController().signal,
    assertActive: async () => {},
  };

  const outcome = await handler(context);
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(adapterCalls, 1);
  assert.deepEqual(rpcCalls.map(call => call.name), ['start_agent_action_attempt', 'finish_agent_action_attempt']);
});

test('an explicit EXECUTE_ACTION step owns execution after approval and prevents duplicate adapter calls', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const organizationId = '123e4567-e89b-42d3-a456-426614174000';
  let adapterCalls = 0;
  let sequenceFilter = false;
  const actionId = '123e4567-e89b-42d3-a456-426614174003';
  const serviceDb = {
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, is() { return query; },
        gt() { sequenceFilter = true; return query; },
        lt() { return query; }, order() { return query; }, limit() { return query; },
        maybeSingle: async () => ({
          data: table === 'agent_steps' && sequenceFilter
            ? { id: 'explicit-execute-step' }
            : table === 'agent_steps'
              ? { id: 'plan-step', output: { proposedActionId: actionId, proposedActionConsequenceClass: 'OPERATIONAL', proposedActionRationale: 'Approved follow-up.' } }
              : { id: 'approval-1', status: 'APPROVED' },
          error: null,
        }),
      };
      return query;
    },
    async rpc() { throw new Error('REQUEST_APPROVAL must not execute when a later EXECUTE_ACTION step exists'); },
  };
  const handlers = createAgentStepHandlers({
    CREATE_FOLLOW_UP_WORK_ITEM: async () => { adapterCalls += 1; return { status: 'SUCCEEDED' }; },
  });
  const outcome = await handlers.REQUEST_APPROVAL({
    serviceDb,
    run: { id: '123e4567-e89b-42d3-a456-426614174001', organization_id: organizationId, requested_by_actor_id: '123e4567-e89b-42d3-a456-426614174005', lease_token: fixtureLeaseTokens[0] },
    step: { id: '123e4567-e89b-42d3-a456-426614174002', organization_id: organizationId, sequence_number: 3, step_type: 'REQUEST_APPROVAL', input: { consequenceClass: 'OPERATIONAL', reason: 'Review proposal.', actionId }, lease_token: fixtureLeaseTokens[1] },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output?.approved, true);
  assert.equal(adapterCalls, 0);
});

test('pending approval does not invoke the action adapter', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const organizationId = '123e4567-e89b-42d3-a456-426614174000';
  let adapterCalls = 0;
  const serviceDb = {
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, is() { return query; }, lt() { return query; },
        order() { return query; }, limit() { return query; },
        maybeSingle: async () => ({
          data: table === 'agent_steps'
            ? { id: 'plan-step', output: { proposedActionId: '123e4567-e89b-42d3-a456-426614174003', proposedActionConsequenceClass: 'OPERATIONAL', proposedActionRationale: 'Review evidence.' } }
            : { id: 'approval-1', status: 'PENDING' },
          error: null,
        }),
      };
      return query;
    },
    async rpc() { throw new Error('Execution must not start while approval is pending'); },
  };
  const handler = createAgentStepHandlers({
    CREATE_FOLLOW_UP_WORK_ITEM: async () => { adapterCalls += 1; return { status: 'SUCCEEDED' }; },
  }).REQUEST_APPROVAL;
  const outcome = await handler({
    serviceDb,
    run: { id: '123e4567-e89b-42d3-a456-426614174001', organization_id: organizationId, requested_by_actor_id: '123e4567-e89b-42d3-a456-426614174005', lease_token: fixtureLeaseTokens[0] },
    step: { id: '123e4567-e89b-42d3-a456-426614174002', organization_id: organizationId, sequence_number: 3, step_type: 'REQUEST_APPROVAL', input: { consequenceClass: 'OPERATIONAL', reason: 'Review proposal.' }, lease_token: fixtureLeaseTokens[1] },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(outcome.status, 'WAITING_APPROVAL');
  assert.equal(adapterCalls, 0);
});



test('rejected approval fails the step without invoking the action adapter', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const organizationId = '123e4567-e89b-42d3-a456-426614174000';
  let adapterCalls = 0;
  const serviceDb = {
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, is() { return query; }, lt() { return query; },
        order() { return query; }, limit() { return query; },
        maybeSingle: async () => ({
          data: table === 'agent_steps'
            ? { id: 'plan-step', output: { proposedActionId: '123e4567-e89b-42d3-a456-426614174003', proposedActionConsequenceClass: 'OPERATIONAL', proposedActionRationale: 'Review evidence.' } }
            : { id: 'approval-1', status: 'REJECTED' },
          error: null,
        }),
      };
      return query;
    },
    async rpc() { throw new Error('Execution must never start after rejected approval'); },
  };
  const handler = createAgentStepHandlers({
    CREATE_FOLLOW_UP_WORK_ITEM: async () => { adapterCalls += 1; return { status: 'SUCCEEDED' }; },
  }).REQUEST_APPROVAL;
  const outcome = await handler({
    serviceDb,
    run: { id: '123e4567-e89b-42d3-a456-426614174001', organization_id: organizationId, requested_by_actor_id: '123e4567-e89b-42d3-a456-426614174005', lease_token: fixtureLeaseTokens[0] },
    step: { id: '123e4567-e89b-42d3-a456-426614174002', organization_id: organizationId, sequence_number: 3, step_type: 'REQUEST_APPROVAL', input: { consequenceClass: 'OPERATIONAL', reason: 'Review proposal.' }, lease_token: fixtureLeaseTokens[1] },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(outcome.status, 'FAILED');
  assert.equal(outcome.errorCode, 'AGENT_ACTION_REJECTED');
  assert.equal(adapterCalls, 0);
});


test('Ellie proposal and execution roles cannot be assigned to ordinary human members', () => {
  assert.match(roleGuardMigration, /ELLIE_SYSTEM_ROLE_REQUIRES_ELLIE_SYSTEM_ACTOR/);
  assert.match(roleGuardMigration, /ELLIE_SYSTEM_ACTOR_CANNOT_RECEIVE_HUMAN_ROLE/);
  assert.match(roleGuardMigration, /memberships_ellie_system_role_guard/);
  assert.match(roleGuardMigration, /membership_roles_ellie_system_role_guard/);
});

const executionBindingMigration = readFileSync(new URL('../supabase/v2/migrations/107_ellie_follow_up_action_run_step_binding.sql', import.meta.url), 'utf8');

const executionBindingMigrationV2 = readFileSync(new URL('../supabase/v2/migrations/108_ellie_follow_up_action_proposal_step_binding.sql', import.meta.url), 'utf8');

test('database execution binds the proposal PLAN step to the same tenant and run, not the later execution step', () => {
  assert.match(executionBindingMigrationV2, /v_action\.metadata->>'proposalSource' is distinct from 'ELLIE_EVIDENCE_BACKED_OPERATIONAL_PLAN'/);
  assert.match(executionBindingMigrationV2, /v_action\.metadata->>'agentRunId' is distinct from p_agent_run_id::text/);
  assert.match(executionBindingMigrationV2, /proposal_step\.id::text=v_action\.metadata->>'planStepId'/);
  assert.match(executionBindingMigrationV2, /proposal_step\.organization_id=p_organization_id/);
  assert.match(executionBindingMigrationV2, /proposal_step\.agent_run_id=p_agent_run_id/);
  assert.match(executionBindingMigrationV2, /proposal_step\.step_type='PLAN_OPERATIONAL_RESPONSE'/);
  assert.match(executionBindingMigrationV2, /proposal_step\.status='SUCCEEDED'/);
  assert.match(executionBindingMigrationV2, /proposal_step\.sequence_number<v_step\.sequence_number/);
  assert.match(executionBindingMigrationV2, /ELLIE_ACTION_PROPOSAL_RUN_STEP_BINDING_MISMATCH/);
  assert.doesNotMatch(executionBindingMigrationV2, /metadata->>'planStepId' is distinct from p_agent_step_id::text/);
  assert.match(executionBindingMigrationV2, /grant execute on function public\.execute_ellie_follow_up_work_item[\s\S]*to service_role/);
});
