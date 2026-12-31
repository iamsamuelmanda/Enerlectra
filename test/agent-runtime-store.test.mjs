import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAgentRun,
  enqueueAgentWakeup,
  claimAgentRuns,
  releaseAgentRun,
  claimAgentWakeups,
  finishAgentWakeup,
  claimAgentSteps,
  startAgentStep,
  finishAgentStep,
} from '../server/src/services/agentRuntimeStore.ts';

const org = '123e4567-e89b-42d3-a456-426614174000';
const runId = '123e4567-e89b-42d3-a456-426614174001';
const lease = '123e4567-e89b-42d3-a456-426614174002';

function rpcDb(responses) {
  const calls = [];
  return { calls, rpc(name, args) { calls.push({ name, args }); return Promise.resolve(responses.shift()); } };
}

function insertDb({ inserted = null, existing = null, insertError = null, lookupError = null } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      return {
        insert(row) {
          calls.push({ table, operation: 'insert', row });
          return { select() { return { maybeSingle: async () => ({ data: inserted, error: insertError }) }; } };
        },
        select() {
          const filters = {};
          const query = {
            eq(key, value) { filters[key] = value; return query; },
            maybeSingle: async () => { calls.push({ table, operation: 'lookup', filters }); return { data: existing, error: lookupError }; },
          };
          return query;
        },
      };
    },
  };
}

test('creates a tenant-bound durable run with bounded retry policy', async () => {
  const row = { id: runId, organization_id: org, agent_key: 'ellie', objective: 'Resolve payment exception', status: 'QUEUED', attempt_count: 0 };
  const db = insertDb({ inserted: row });
  const result = await createAgentRun(db, { organizationId: org, agentKey: 'ellie', objective: ' Resolve payment exception ', idempotencyKey: 'payment-123', maxAttempts: 4 });
  assert.equal(result.duplicate, false);
  assert.equal(result.run.id, runId);
  assert.equal(db.calls[0].row.objective, 'Resolve payment exception');
  assert.equal(db.calls[0].row.max_attempts, 4);
});

test('returns existing run on tenant-scoped idempotency conflict', async () => {
  const row = { id: runId, organization_id: org, agent_key: 'ellie', objective: 'Resolve payment exception', status: 'RUNNING', attempt_count: 1 };
  const db = insertDb({ existing: row, insertError: { code: '23505' } });
  const result = await createAgentRun(db, { organizationId: org, agentKey: 'ellie', objective: 'Resolve payment exception', idempotencyKey: 'payment-123' });
  assert.equal(result.duplicate, true);
  assert.equal(db.calls[1].filters.organization_id, org);
  assert.equal(db.calls[1].filters.agent_key, 'ellie');
});

test('run retries retain the requester and exact intended operation rather than reusing another request',async()=>{
 const input={organizationId:org,requestedByActorId:lease,agentKey:'ellie',objective:'Create reviewed customer',idempotencyKey:'native-action:'+runId,input:{actionId:runId,source:'NATIVE_CAPABILITY_REQUEST'}};
 const row={id:runId,organization_id:org,requested_by_actor_id:lease,agent_key:'ellie',objective:input.objective,input:{source:'NATIVE_CAPABILITY_REQUEST',actionId:runId},max_attempts:8,status:'QUEUED'};
 assert.equal((await createAgentRun(insertDb({existing:row,insertError:{code:'23505'}}),input)).duplicate,true,'JSON key order does not change the operation');
 for(const patch of [{requested_by_actor_id:org},{objective:'Different purpose'},{input:{actionId:org}},{max_attempts:20},{organization_id:runId},{agent_key:'other'}]){
  await assert.rejects(createAgentRun(insertDb({existing:{...row,...patch},insertError:{code:'23505'}}),input),/AGENT_RUN_IDEMPOTENCY_CONFLICT/);
 }
});

test('rejects untrusted tenant, malformed identity and invalid payload before database access', async () => {
  const db = insertDb();
  await assert.rejects(createAgentRun(db, { organizationId: 'from-request', agentKey: 'ellie', objective: 'Do work' }), /AGENT_RUN_TRUSTED_ORGANIZATION_REQUIRED/);
  await assert.rejects(createAgentRun(db, { organizationId: org, agentKey: 'bad key', objective: 'Do work' }), /AGENT_RUN_INVALID_AGENT_KEY/);
  const wakeDb = insertDb();
  await assert.rejects(enqueueAgentWakeup(wakeDb, { organizationId: org, runId, wakeupType: 'EVENT', deduplicationKey: 'evt-1', payload: [] }), /AGENT_WAKEUP_PAYLOAD_MUST_BE_OBJECT/);
  assert.equal(db.calls.length, 0);
  assert.equal(wakeDb.calls.length, 0);
});

test('enqueues wakeups idempotently using tenant and deduplication key', async () => {
  const row = { id: runId, organization_id: org, agent_run_id: runId, wakeup_type: 'EVENT', deduplication_key: 'evt-1', status: 'PENDING', attempt_count: 0 };
  const db = insertDb({ existing: row, insertError: { code: '23505' } });
  const result = await enqueueAgentWakeup(db, { organizationId: org, runId, wakeupType: 'EVENT', deduplicationKey: 'evt-1' });
  assert.equal(result.duplicate, true);
  assert.equal(db.calls[1].filters.deduplication_key, 'evt-1');
});

test('claims runs and wakeups with explicit bounded leases', async () => {
  const runs = [{ id: runId, lease_token: lease, status: 'RUNNING' }];
  const wakes = [{ id: runId, lease_token: lease, status: 'PROCESSING' }];
  const db = rpcDb([{ data: runs, error: null }, { data: wakes, error: null }]);
  assert.deepEqual(await claimAgentRuns(db, { limit: 2, leaseSeconds: 120 }), runs);
  assert.deepEqual(await claimAgentWakeups(db, { limit: 3, leaseSeconds: 45, maxAttempts: 5 }), wakes);
  assert.deepEqual(db.calls[0], { name: 'claim_agent_runs', args: { p_limit: 2, p_lease_seconds: 120 } });
  assert.deepEqual(db.calls[1], { name: 'claim_agent_wakeups', args: { p_limit: 3, p_lease_seconds: 45, p_max_attempts: 5 } });
});

test('run release is lease-fenced and reports stale workers', async () => {
  const db = rpcDb([{ data: false, error: null }, { data: true, error: null }]);
  assert.equal(await releaseAgentRun(db, runId, lease, 'RECOVERY_REQUIRED', { errorCode: 'WORKER_INTERRUPTED' }), false);
  assert.equal(await releaseAgentRun(db, runId, lease, 'SUCCEEDED', { result: { verified: true } }), true);
  assert.equal(db.calls[0].args.p_lease_token, lease);
  assert.equal(db.calls[1].args.p_status, 'SUCCEEDED');
});

test('wakeup completion distinguishes delivered, retry, dead-letter and stale lease', async () => {
  const db = rpcDb([
    { data: 'DELIVERED', error: null },
    { data: 'RETRY', error: null },
    { data: 'DEAD_LETTER', error: null },
    { data: null, error: null },
  ]);
  assert.equal(await finishAgentWakeup(db, runId, lease, true), 'DELIVERED');
  assert.equal(await finishAgentWakeup(db, runId, lease, false, { errorCode: 'UPSTREAM_TIMEOUT' }), 'RETRY');
  assert.equal(await finishAgentWakeup(db, runId, lease, false, { errorCode: 'MAX_ATTEMPTS' }), 'DEAD_LETTER');
  assert.equal(await finishAgentWakeup(db, runId, lease, true), null);
});

test('database failures fail closed', async () => {
  await assert.rejects(claimAgentRuns(rpcDb([{ data: null, error: new Error('db down') }])), /AGENT_RUN_CLAIM_FAILED/);
  await assert.rejects(releaseAgentRun(rpcDb([{ data: null, error: new Error('db down') }]), runId, lease, 'FAILED'), /AGENT_RUN_RELEASE_FAILED/);
});

test('step lifecycle requires both run and step leases and fences stale workers', async () => {
  const step = { id: runId, agent_run_id: runId, status: 'CLAIMED', lease_token: lease };
  const db = rpcDb([
    { data: [step], error: null },
    { data: true, error: null },
    { data: 'SUCCEEDED', error: null },
    { data: null, error: null },
  ]);
  assert.deepEqual(await claimAgentSteps(db, runId, lease, { limit: 1, leaseSeconds: 75 }), [step]);
  assert.equal(await startAgentStep(db, runId, lease, runId, lease), true);
  assert.equal(await finishAgentStep(db, { runId, runLeaseToken: lease, stepId: runId, stepLeaseToken: lease, status: 'SUCCEEDED', output: { receipt: 'r-1' } }), 'SUCCEEDED');
  assert.equal(await finishAgentStep(db, { runId, runLeaseToken: runId, stepId: runId, stepLeaseToken: lease, status: 'SUCCEEDED' }), null);
  assert.equal(db.calls[0].name, 'claim_agent_steps');
  assert.equal(db.calls[0].args.p_run_lease_token, lease);
  assert.equal(db.calls[2].args.p_step_lease_token, lease);
});

test('step store validates lease identities and object outputs', async () => {
  const db = rpcDb([]);
  await assert.rejects(claimAgentSteps(db, 'not-a-uuid', lease), /AGENT_STEP_RUN_LEASE_REQUIRED/);
  await assert.rejects(startAgentStep(db, runId, lease, runId, 'bad-token'), /AGENT_STEP_LEASE_REQUIRED/);
  await assert.rejects(finishAgentStep(db, { runId, runLeaseToken: lease, stepId: runId, stepLeaseToken: lease, status: 'SUCCEEDED', output: [] }), /AGENT_STEP_OUTPUT_MUST_BE_OBJECT/);
  assert.equal(db.calls.length, 0);
});


test('cancellation request validates trusted actor and persists through the RPC', async () => {
  const { requestAgentRunCancellation } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: 'RUNNING', error: null }]);
  assert.equal(await requestAgentRunCancellation(db, {
    runId, organizationId: org, actorId: '123e4567-e89b-42d3-a456-426614174003', reason: ' operator requested stop ',
  }), 'RUNNING');
  assert.deepEqual(db.calls[0], {
    name: 'request_agent_run_cancellation',
    args: {
      p_run_id: runId, p_organization_id: org,
      p_actor_id: '123e4567-e89b-42d3-a456-426614174003',
      p_reason: 'operator requested stop',
    },
  });
  await assert.rejects(requestAgentRunCancellation(db, {
    runId, organizationId: org, actorId: 'not-trusted', reason: 'stop',
  }), /AGENT_CANCELLATION_TRUSTED_IDENTITIES_REQUIRED/);
  await assert.rejects(requestAgentRunCancellation(db, {
    runId, organizationId: org, actorId: org, reason: '   ',
  }), /AGENT_CANCELLATION_INVALID_REASON/);
});

test('worker cancellation finalization is lease-fenced and fails closed', async () => {
  const { cancelAgentRunIfRequested } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: false, error: null }, { data: true, error: null }]);
  assert.equal(await cancelAgentRunIfRequested(db, runId, lease), false);
  assert.equal(await cancelAgentRunIfRequested(db, runId, lease), true);
  assert.equal(db.calls[0].name, 'cancel_agent_run_if_requested');
  assert.equal(db.calls[0].args.p_lease_token, lease);
  await assert.rejects(cancelAgentRunIfRequested(db, runId, 'invalid'), /AGENT_CANCELLATION_RUN_LEASE_REQUIRED/);
});


test('approval decision is submitted through the authenticated actor client', async () => {
  const { decideAgentApproval } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: { status: 'APPROVED', run_status: 'QUEUED', wakeup_id: runId }, error: null }]);
  const result = await decideAgentApproval(db, { approvalId: runId, organizationId: org, decision: 'APPROVED', reason: 'checked by operator' });
  assert.equal(result.status, 'APPROVED');
  assert.equal(result.run_status, 'QUEUED');
  assert.equal(db.calls[0].name, 'decide_agent_approval');
  assert.deepEqual(db.calls[0].args, {
    p_approval_id: runId, p_organization_id: org, p_decision: 'APPROVED', p_decision_reason: 'checked by operator',
  });
});


test('run and step lease renewals are bounded and cancellation-aware', async () => {
  const { renewAgentRunLease, renewAgentStepLease } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([
    { data: '2026-11-04T20:00:00.000Z', error: null },
    { data: null, error: null },
    { data: '2026-11-04T20:01:00.000Z', error: null },
  ]);
  assert.equal(await renewAgentRunLease(db, runId, lease, 120), '2026-11-04T20:00:00.000Z');
  assert.equal(await renewAgentRunLease(db, runId, lease, 120), null);
  assert.equal(await renewAgentStepLease(db, {
    runId, runLeaseToken: lease, stepId: runId, stepLeaseToken: lease, extendSeconds: 120,
  }), '2026-11-04T20:01:00.000Z');
  assert.equal(db.calls[0].name, 'renew_agent_run_lease');
  assert.equal(db.calls[2].name, 'renew_agent_step_lease');
  await assert.rejects(renewAgentRunLease(db, runId, lease, 9), /AGENT_RUN_INVALID_LEASE_EXTENSION/);
});


test('worker wakeup dispatcher acknowledges approval resumes and retries unknown wakeup types', async () => {
  const { dispatchAgentWakeups } = await import('../server/src/services/agentRuntimeWorker.ts');
  const wakeups = [
    { id: runId, organization_id: org, agent_run_id: runId, wakeup_type: 'APPROVAL_DECISION', status: 'PROCESSING', lease_token: lease },
    { id: '123e4567-e89b-42d3-a456-426614174006', organization_id: org, agent_run_id: runId, wakeup_type: 'RUN_READY', status: 'PROCESSING', lease_token: lease },
    { id: '123e4567-e89b-42d3-a456-426614174004', organization_id: org, agent_run_id: runId, wakeup_type: 'UNSUPPORTED', status: 'PROCESSING', lease_token: lease },
  ];
  const calls = [];
  const db = {
    calls,
    rpc(name, args) {
      calls.push({ name, args });
      if (name === 'claim_agent_wakeups') return Promise.resolve({ data: wakeups, error: null });
      if (name === 'finish_agent_wakeup') return Promise.resolve({ data: args.p_success ? 'DELIVERED' : 'RETRY', error: null });
      throw new Error('unexpected rpc ' + name);
    },
    from(table) {
      return {
        select() {
          const filters = {};
          const query = {
            eq(key, value) { filters[key] = value; return query; },
            maybeSingle: async () => ({ data: { id: runId, status: 'QUEUED' }, error: null }),
          };
          return query;
        },
      };
    },
  };
  assert.equal(await dispatchAgentWakeups(db), 3);
  const finishes = calls.filter(call => call.name === 'finish_agent_wakeup');
  assert.equal(finishes[0].args.p_success, true);
  assert.equal(finishes[1].args.p_success, true);
  assert.equal(finishes[2].args.p_error_code, 'AGENT_WAKEUP_HANDLER_NOT_REGISTERED');
});


test('agent plan persistence validates ordered steps and sends tenant-bound RPC payload', async () => {
  const { createAgentPlan } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: 2, error: null }]);
  const count = await createAgentPlan(db, {
    runId, organizationId: org,
    steps: [
      { stepKey: 'approval-gate', sequenceNumber: 0, stepType: 'REQUEST_APPROVAL', input: { reason: 'operator review', consequenceClass: 'OPERATIONAL' } },
      { stepKey: 'verify-result', sequenceNumber: 1, stepType: 'VERIFY', maxAttempts: 3 },
    ],
  });
  assert.equal(count, 2);
  assert.equal(db.calls[0].name, 'create_agent_plan');
  assert.equal(db.calls[0].args.p_organization_id, org);
  assert.equal(db.calls[0].args.p_steps[0].step_type, 'REQUEST_APPROVAL');
  await assert.rejects(createAgentPlan(db, {
    runId, organizationId: org,
    steps: [{ stepKey: 'same', sequenceNumber: 0, stepType: 'OBSERVE' }, { stepKey: 'same', sequenceNumber: 1, stepType: 'OBSERVE' }],
  }), /AGENT_PLAN_DUPLICATE_STEP_IDENTITY/);
});

test('approval request insertion reuses the latest decision when a worker resumes', async () => {
  const { createAgentApprovalRequest } = await import('../server/src/services/agentRuntimeStore.ts');
  const existing = { id: runId, status: 'APPROVED' };
  const calls = [];
  const db = {
    from(table) {
      return {
        insert(row) {
          calls.push({ table, operation: 'insert', row });
          return { select() { return { maybeSingle: async () => ({ data: null, error: { code: '23505' } }) }; } };
        },
        select() {
          const filters = {};
          const query = {
            eq(key, value) { filters[key] = value; return query; },
            order() { return query; },
            limit() { return query; },
            maybeSingle: async () => { calls.push({ table, operation: 'lookup', filters }); return { data: existing, error: null }; },
          };
          return query;
        },
      };
    },
  };
  const result = await createAgentApprovalRequest(db, {
    organizationId: org, runId, stepId: '123e4567-e89b-42d3-a456-426614174005',
    consequenceClass: 'OPERATIONAL', reason: 'Approval required before action',
  });
  assert.deepEqual(result, existing);
  assert.equal(calls.length, 1, 'an approved decision must not create another pending request');
  assert.equal(calls[0].filters.agent_step_id, '123e4567-e89b-42d3-a456-426614174005');
  assert.equal(calls[0].filters.status, undefined);
});


test('system action attempt claim is tenant-bound, idempotent and uses the trusted RPC', async () => {
  const { startAgentActionAttempt } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: { status: 'STARTED', action_id: runId, attempt_id: lease, action_type: 'PAYMENT_CAPTURE', target: { paymentId: 'p-1' } }, error: null }]);
  const result = await startAgentActionAttempt(db, {
    organizationId: org, actionId: runId, runId, stepId: lease, runLeaseToken: lease, stepLeaseToken: lease,
    idempotencyKey: 'agent-run-step-1',
  });
  assert.equal(result.status, 'STARTED');
  assert.equal(db.calls[0].name, 'start_agent_action_attempt');
  assert.equal(db.calls[0].args.p_organization_id, org);
  assert.equal(db.calls[0].args.p_system_principal, 'enerlectra.ellie');
  await assert.rejects(startAgentActionAttempt(db, {
    organizationId: org, actionId: runId, runId, stepId: lease, runLeaseToken: lease, stepLeaseToken: lease, idempotencyKey: 'bad key',
  }), /AGENT_ACTION_INVALID_IDEMPOTENCY_KEY/);
});

test('system action completion records only typed terminal outcomes through the RPC', async () => {
  const { finishAgentActionAttempt } = await import('../server/src/services/agentRuntimeStore.ts');
  const db = rpcDb([{ data: true, error: null }]);
  assert.equal(await finishAgentActionAttempt(db, {
    organizationId: org, runId, stepId: lease, actionId: runId, attemptId: lease,
    runLeaseToken: lease, stepLeaseToken: lease,
    status: 'EXECUTION_UNKNOWN', errorCode: 'PROVIDER_TIMEOUT',
    evidence: { requestDispatched: true },
  }), true);
  assert.equal(db.calls[0].name, 'finish_agent_action_attempt');
  assert.equal(db.calls[0].args.p_status, 'EXECUTION_UNKNOWN');
  assert.deepEqual(db.calls[0].args.p_evidence, { requestDispatched: true });
});


test('registered action adapter is required before claiming an authorized action', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const calls = [];
  const db = {
    from(table) {
      return {
        select() {
          const query = { eq() { return query; }, maybeSingle: async () => ({
            data: { id: runId, organization_id: org, action_type: 'PAYMENT_CAPTURE', consequence_class: 'FINANCIAL', status: 'AUTHORIZED', target: { paymentId: 'p-1' } },
            error: null,
          }) };
          return query;
        },
      };
    },
    rpc(name, args) { calls.push({ name, args }); return Promise.resolve({ data: { status: 'STARTED', attempt_id: lease }, error: null }); },
  };
  let providerCalled = false;
  const handlers = createAgentStepHandlers({});
  const rejected = await handlers.EXECUTE_ACTION({
    serviceDb: db,
    run: { id: runId, organization_id: org, lease_token: lease },
    step: { id: lease, lease_token: lease, input: { actionId: runId } },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(rejected.errorCode, 'AGENT_ACTION_ADAPTER_NOT_REGISTERED');
  assert.equal(calls.length, 0);

  const enabled = createAgentStepHandlers({
    PAYMENT_CAPTURE: async ({ executionIdempotencyKey }) => {
      providerCalled = true;
      assert.equal(executionIdempotencyKey, `agent:${runId}:${lease}`);
      return { status: 'SUCCEEDED', resultCode: 'CAPTURED', externalSystem: 'test-provider', externalReference: 'txn-1' };
    },
  });
  db.rpc = (name, args) => {
    calls.push({ name, args });
    if (name === 'start_agent_action_attempt') return Promise.resolve({ data: { status: 'STARTED', attempt_id: lease }, error: null });
    if (name === 'finish_agent_action_attempt') return Promise.resolve({ data: true, error: null });
    throw new Error('unexpected rpc ' + name);
  };
  const outcome = await enabled.EXECUTE_ACTION({
    serviceDb: db,
    run: { id: runId, organization_id: org, lease_token: lease },
    step: { id: lease, lease_token: lease, input: { actionId: runId } },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(providerCalled, true);
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.deepEqual(calls.map(call => call.name), ['start_agent_action_attempt','finish_agent_action_attempt']);
});

test('provider adapter exceptions are recorded as unknown and never retried as a fresh action', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const calls = [];
  const db = {
    from() {
      return { select() {
        const query = { eq() { return query; }, maybeSingle: async () => ({
          data: { id: runId, organization_id: org, action_type: 'PAYMENT_CAPTURE', consequence_class: 'FINANCIAL', status: 'AUTHORIZED', target: {} }, error: null,
        }) };
        return query;
      } };
    },
    rpc(name, args) {
      calls.push({ name, args });
      if (name === 'start_agent_action_attempt') return Promise.resolve({ data: { status: 'STARTED', attempt_id: lease }, error: null });
      if (name === 'finish_agent_action_attempt') return Promise.resolve({ data: true, error: null });
      throw new Error('unexpected rpc ' + name);
    },
  };
  const handlers = createAgentStepHandlers({ PAYMENT_CAPTURE: async () => { throw new Error('network timeout'); } });
  const outcome = await handlers.EXECUTE_ACTION({
    serviceDb: db, run: { id: runId, organization_id: org, lease_token: lease }, step: { id: lease, lease_token: lease, input: { actionId: runId } },
    signal: new AbortController().signal, assertActive: async () => {},
  });
  assert.equal(outcome.status, 'FAILED');
  assert.equal(outcome.errorCode, 'AGENT_ACTION_EXECUTION_UNKNOWN');
  assert.equal(calls[1].args.p_status, 'EXECUTION_UNKNOWN');
});

test('worker persists a real action-handler rejection without invoking an unregistered provider', async () => {
  const { createAgentStepHandlers, runAgentWorkerBatch } = await import('../server/src/services/agentRuntimeWorker.ts');
  const calls = [];
  const actionId = '123e4567-e89b-42d3-a456-426614174003';
  const stepId = '123e4567-e89b-42d3-a456-426614174004';
  const stepLease = '123e4567-e89b-42d3-a456-426614174005';
  const action = {
    id: actionId,
    organization_id: org,
    action_type: 'PAYMENT_CAPTURE',
    consequence_class: 'FINANCIAL',
    status: 'AUTHORIZED',
    target: { paymentId: 'synthetic-payment-1' },
  };
  const db = {
    rpc(name, args) {
      calls.push({ name, args });
      const responses = {
        materialize_due_operational_signals: { data: 0, error: null },
        materialize_due_agent_schedules: { data: 0, error: null },
        claim_agent_wakeups: { data: [], error: null },
        claim_agent_runs: { data: [{
          id: runId, organization_id: org, agent_key: 'ellie',
          objective: 'Verify fail-closed action handler behavior',
          status: 'RUNNING', lease_token: lease, attempt_count: 1,
        }], error: null },
        cancel_agent_run_if_requested: { data: false, error: null },
        claim_agent_steps: { data: [{
          id: stepId, organization_id: org, agent_run_id: runId,
          step_key: 'execute-authorized-action', sequence_number: 0,
          step_type: 'EXECUTE_ACTION', status: 'CLAIMED',
          lease_token: stepLease, attempt_count: 1,
          input: { actionId },
        }], error: null },
        start_agent_step: { data: true, error: null },
        renew_agent_run_lease: { data: '2027-01-01T00:00:30Z', error: null },
        renew_agent_step_lease: { data: '2027-01-01T00:00:30Z', error: null },
        finish_agent_step: { data: 'FAILED', error: null },
        release_agent_run: { data: true, error: null },
      };
      if (!(name in responses)) throw new Error('unexpected RPC ' + name);
      return Promise.resolve(responses[name]);
    },
    from(table) {
      if (table !== 'actions') throw new Error('unexpected table ' + table);
      const query = {
        select() { return query; },
        eq() { return query; },
        maybeSingle: async () => ({ data: action, error: null }),
      };
      return query;
    },
  };
  const errors = [];
  const processed = await runAgentWorkerBatch(db, createAgentStepHandlers({}), {
    limit: 1,
    leaseSeconds: 30,
    onError: error => errors.push(error),
  });

  assert.equal(processed, 1);
  assert.deepEqual(errors, []);
  const runFence = calls.find(call => call.name === 'renew_agent_run_lease');
  const stepFence = calls.find(call => call.name === 'renew_agent_step_lease');
  assert.equal(runFence.args.p_lease_token, lease);
  assert.equal(stepFence.args.p_run_lease_token, lease);
  assert.equal(stepFence.args.p_step_lease_token, stepLease);
  const finish = calls.find(call => call.name === 'finish_agent_step');
  assert.ok(finish, 'the worker must persist the handler outcome');
  assert.equal(finish.args.p_status, 'FAILED');
  assert.equal(finish.args.p_error_code, 'AGENT_ACTION_ADAPTER_NOT_REGISTERED');
  const release = calls.find(call => call.name === 'release_agent_run');
  assert.ok(release, 'the worker must release the failed run');
  assert.equal(release.args.p_status, 'FAILED');
  assert.equal(release.args.p_error_code, 'AGENT_ACTION_ADAPTER_NOT_REGISTERED');
  assert.equal(calls.some(call => call.name === 'start_agent_action_attempt'), false,
    'an unregistered provider adapter must not create an action attempt');
});


test('observation handler is registered and fails closed without a requesting actor', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const db = {
    from() { throw new Error('database must not be queried without a trusted actor'); },
  };
  const handlers = createAgentStepHandlers({});
  assert.equal(typeof handlers.OBSERVE_OPERATIONAL_STATE, 'function');
  const outcome = await handlers.OBSERVE_OPERATIONAL_STATE({
    serviceDb: db,
    run: { id: runId, organization_id: org, status: 'RUNNING' },
    step: { id: lease, input: { limit: 10 } },
    signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(outcome.status, 'FAILED');
  assert.equal(outcome.errorCode, 'AGENT_OBSERVATION_PERMISSION_REQUIRED');
});


test('observation handler scopes reads to the actor tenant and omits work without work.read', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const situationId = '123e4567-e89b-42d3-a456-426614174006';

  async function executeObservation(permissionKeys) {
    const calls = [];
    const situation = {
      id: situationId, organization_id: org, situation_type: 'SERVICE_FAILURE',
      status: 'OPEN', severity: 'HIGH', title: 'Pump offline', summary: 'Site pump stopped',
      customer_id: 'customer-1', site_id: 'site-1', asset_id: 'asset-1',
      opened_at: '2026-11-06T10:00:00.000Z', updated_at: '2026-11-06T10:05:00.000Z',
    };
    const workItem = {
      id: 'work-1', situation_id: situationId, work_type: 'INSPECT',
      status: 'OPEN', priority: 'HIGH', title: 'Inspect pump',
    };
    const dataByTable = {
      actors: { id: 'actor-1', status: 'ACTIVE' },
      memberships: { id: 'membership-1', status: 'ACTIVE', organizations: [{ status: 'ACTIVE' }] },
      membership_roles: [{ role_id: 'role-1' }],
      role_permissions: permissionKeys.map(key => ({ permissions: { key } })),
      situations: [situation],
      work_items: [workItem],
    };
    const db = {
      from(table) {
        const filters = {};
        const query = {
          select(columns) { calls.push({ table, columns }); return query; },
          eq(key, value) { filters[key] = value; return this; },
          in(key, value) { filters[key] = value; return this; },
          is(key, value) { filters[key] = value; return this; },
          lt(key, value) { filters[key] = value; return this; },
          order(key, value) { filters.order = [key, value]; return this; },
          limit(value) { filters.limit = value; return query; },
          maybeSingle: async () => {
            calls.push({ table, filters: { ...filters } });
            return { data: dataByTable[table], error: null };
          },
          then(resolve, reject) {
            calls.push({ table, filters: { ...filters } });
            let data = dataByTable[table];
            if (table === 'work_items') {
              data = Array.isArray(filters.situation_id) ? dataByTable.work_items
                : filters.situation_id === null ? [] : dataByTable.work_items;
            }
            return Promise.resolve({ data, error: null }).then(resolve, reject);
          },
        };
        return query;
      },
    };
    let activeChecks = 0;
    const handlers = createAgentStepHandlers({});
    const outcome = await handlers.OBSERVE_OPERATIONAL_STATE({
      serviceDb: db,
      run: { id: runId, organization_id: org, requested_by_actor_id: 'actor-1' },
      step: { id: lease, input: { limit: 10 } },
      signal: new AbortController().signal,
      assertActive: async () => { activeChecks += 1; },
    });
    return { outcome, calls, activeChecks };
  }

  const restricted = await executeObservation(['situation.read']);
  assert.equal(restricted.outcome.status, 'SUCCEEDED');
  assert.equal(restricted.outcome.output.situationCount, 1);
  assert.equal(restricted.outcome.output.openWorkCount, 0);
  assert.deepEqual(restricted.outcome.output.situations[0].workItems, []);
  assert.equal(restricted.calls.some(call => call.table === 'work_items'), false);
  const situationQuery = restricted.calls.find(call => call.table === 'situations' && call.filters);
  assert.equal(situationQuery.filters.organization_id, org);
  assert.deepEqual(situationQuery.filters.status, ['OPEN', 'INVESTIGATING']);
  assert.equal(restricted.activeChecks, 2);

  const permitted = await executeObservation(['situation.read', 'work.read']);
  assert.equal(permitted.outcome.status, 'SUCCEEDED');
  assert.equal(permitted.outcome.output.openWorkCount, 1);
  assert.equal(permitted.outcome.output.situations[0].workItems[0].id, 'work-1');
  const workQuery = permitted.calls.find(call => call.table === 'work_items' && call.filters);
  assert.equal(workQuery.filters.organization_id, org);
  assert.deepEqual(workQuery.filters.situation_id, [situationId]);
});


test('analysis handler derives bounded triage only from the preceding tenant observation', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const observation = { organizationId: org, observedAt: '2026-11-06T10:00:00.000Z', situations: [
    { id: 'situation-high', severity: 'HIGH', status: 'OPEN', workItems: [
      { id: 'work-unassigned', status: 'OPEN', assigned_actor_id: null },
    ] },
    { id: 'situation-low', severity: 'LOW', status: 'OPEN', workItems: [
      { id: 'work-assigned', status: 'IN_PROGRESS', assigned_actor_id: 'actor-1' },
    ] },
  ] };
  const calls = [];
  const db = { from(table) {
    if (table === 'actors') return { select() { return this; }, eq() { return this; },
      maybeSingle: async () => ({ data: { id: 'actor-1', status: 'ACTIVE' }, error: null }) };
    if (table === 'memberships') return { select() { return this; }, eq() { return this; },
      maybeSingle: async () => ({ data: { id: 'membership-1', status: 'ACTIVE', organizations: [{ status: 'ACTIVE' }] }, error: null }) };
    if (table === 'membership_roles') return { select() { return this; }, eq() { return this; },
      then(resolve, reject) { return Promise.resolve({ data: [{ role_id: 'role-1' }], error: null }).then(resolve, reject); } };
    if (table === 'role_permissions') return { select() { return this; }, in() { return this; },
      then(resolve, reject) { return Promise.resolve({ data: [{ permissions: { key: 'situation.read' } }], error: null }).then(resolve, reject); } };
    if (table === 'agent_steps') {
      const filters = {}; const query = { select() { return query; },
        eq(key, value) { filters[key] = value; return query; }, lt(key, value) { filters[key] = value; return query; },
        order() { return query; }, limit() { return query; },
        maybeSingle: async () => { calls.push(filters); return { data: { id: 'observation-step',
          step_type: 'OBSERVE_OPERATIONAL_STATE', sequence_number: 0, status: 'SUCCEEDED', output: observation }, error: null }; } };
      return query;
    }
    throw new Error('unexpected table ' + table);
  } };
  let activeChecks = 0;
  const outcome = await createAgentStepHandlers({}).ANALYZE_OPERATIONAL_STATE({
    serviceDb: db, run: { id: runId, organization_id: org, requested_by_actor_id: 'actor-1' },
    step: { id: lease, sequence_number: 1, input: {} }, signal: new AbortController().signal,
    assertActive: async () => { activeChecks += 1; },
  });
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output.analysisType, 'RULE_BASED_OPERATIONAL_TRIAGE');
  assert.equal(outcome.output.executionPermitted, false);
  assert.equal(outcome.output.findings[0].situationId, 'situation-high');
  assert.deepEqual(outcome.output.findings[0].evidenceRefs, ['situation-high', 'work-unassigned']);
  assert.equal(outcome.output.findings.length, 2);
  assert.equal(calls[0].organization_id, org);
  assert.equal(calls[0].agent_run_id, runId);
  assert.equal(calls[0].sequence_number, 1);
  assert.equal(activeChecks, 2);
});

test('analysis handler rejects cross-tenant observation output', async () => {
  const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
  const db = { from(table) {
    if (table === 'actors') return { select() { return this; }, eq() { return this; },
      maybeSingle: async () => ({ data: { id: 'actor-1', status: 'ACTIVE' }, error: null }) };
    if (table === 'memberships') return { select() { return this; }, eq() { return this; },
      maybeSingle: async () => ({ data: { id: 'membership-1', status: 'ACTIVE', organizations: [{ status: 'ACTIVE' }] }, error: null }) };
    if (table === 'membership_roles') return { select() { return this; }, eq() { return this; },
      then(resolve) { return Promise.resolve({ data: [{ role_id: 'role-1' }], error: null }).then(resolve); } };
    if (table === 'role_permissions') return { select() { return this; }, in() { return this; },
      then(resolve) { return Promise.resolve({ data: [{ permissions: { key: 'situation.read' } }], error: null }).then(resolve); } };
    if (table === 'agent_steps') return { select() { return this; }, eq() { return this; }, lt() { return this; },
      order() { return this; }, limit() { return this; },
      maybeSingle: async () => ({ data: { id: 'observation-step', step_type: 'OBSERVE_OPERATIONAL_STATE',
        sequence_number: 0, status: 'SUCCEEDED', output: { organizationId: 'another-tenant', situations: [] } }, error: null }) };
    throw new Error('unexpected table ' + table);
  } };
  const outcome = await createAgentStepHandlers({}).ANALYZE_OPERATIONAL_STATE({
    serviceDb: db, run: { id: runId, organization_id: org, requested_by_actor_id: 'actor-1' },
    step: { id: lease, sequence_number: 1, input: {} }, signal: new AbortController().signal,
    assertActive: async () => {},
  });
  assert.equal(outcome.status, 'FAILED');
  assert.equal(outcome.errorCode, 'AGENT_ANALYSIS_OBSERVATION_INVALID');
});

// Model a committed ledger separately from the adapter/transport response.
// Queries apply every identity filter, so a foreign receipt cannot satisfy recovery.
function committedActionFixture({ status = 'SUCCEEDED', initialStatus = status, finish = false, alter } = {}) {
  const stepId = '123e4567-e89b-42d3-a456-426614174005';
  const attemptId = '123e4567-e89b-42d3-a456-426614174006';
  const receiptId = '123e4567-e89b-42d3-a456-426614174007';
  const key = `agent:${runId}:${stepId}`;
  const rows = {
    actions: { id: runId, organization_id: org, action_type: 'PAYMENT_CAPTURE',
      status, consequence_class: 'FINANCIAL', target: {} },
    action_attempts: { id: attemptId, organization_id: org, action_id: runId,
      execution_idempotency_key: key, executor_type: 'SYSTEM', status,
      result_code: 'SAVED_RESULT', error_code: status === 'FAILED' ? 'SAVED_FAILURE' : null,
      metadata: { agent_run_id: runId, agent_step_id: stepId } },
    agent_execution_receipts: { id: receiptId, organization_id: org, agent_run_id: runId,
      agent_step_id: stepId, action_id: runId, action_attempt_id: attemptId,
      receipt_type: `SYSTEM_ACTION_${status}`, evidence: { status } },
  };
  alter?.(rows);
  const calls = []; let reads = 0;
  const db = {
    from(table) { return { select() {
      const filters = {};
      const query = {
        eq(k, v) { filters[k] = v; return query; },
        async maybeSingle() {
          calls.push({ table, filters });
          const row = table === 'actions' && reads++ === 0
            ? { ...rows.actions, status: initialStatus } : rows[table];
          return { data: row && Object.entries(filters).every(([k,v]) => row[k] === v) ? row : null, error: null };
        },
      }; return query;
    } }; },
    async rpc(name) {
      calls.push({ name });
      if (name === 'start_agent_action_attempt') return { data: { status: 'STARTED', attempt_id: attemptId }, error: null };
      if (name === 'finish_agent_action_attempt') {
        if (finish === 'lost') return { data: null, error: { message: 'response lost after commit' } };
        return { data: finish, error: null };
      }
      throw new Error(name);
    },
  };
  return { db, calls, rows, context: { serviceDb: db,
    run: { id: runId, organization_id: org, lease_token: lease },
    step: { id: stepId, lease_token: lease, input: { actionId: runId } },
    signal: new AbortController().signal, assertActive: async () => {},
  } };
}

for (const status of ['SUCCEEDED', 'FAILED', 'EXECUTION_UNKNOWN']) {
  test(`committed ${status} replay uses the exact receipt without calling an adapter`, async () => {
    const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
    const fixture = committedActionFixture({ status }); let called = 0;
    const result = await createAgentStepHandlers({ PAYMENT_CAPTURE: async () => { called++; throw Error('must not execute'); } })
      .EXECUTE_ACTION(fixture.context);
    assert.equal(called, 0); assert.equal(result.output.replayed, true);
    assert.equal(result.output.actionStatus, status);
    assert.equal(result.status, status === 'SUCCEEDED' ? 'SUCCEEDED' : 'FAILED');
    if (status === 'FAILED') assert.equal(result.errorCode, 'SAVED_FAILURE');
    if (status === 'EXECUTION_UNKNOWN') assert.equal(result.errorCode, 'AGENT_ACTION_EXECUTION_UNKNOWN');
    assert.equal(fixture.calls.filter(c => c.name).length, 0);
  });
}

for (const finish of [false, 'lost']) {
  test(`finalization ${finish} recovers the committed outcome rather than the adapter claim`, async () => {
    const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
    const fixture = committedActionFixture({ initialStatus: 'AUTHORIZED', finish }); let called = 0;
    const result = await createAgentStepHandlers({ PAYMENT_CAPTURE: async () => {
      called++; return { status: 'EXECUTION_UNKNOWN', errorCode: 'ADAPTER_RESPONSE_LOST' };
    } }).EXECUTE_ACTION(fixture.context);
    assert.equal(called, 1); assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.resultCode, 'SAVED_RESULT'); assert.equal(result.output.recovered, true);
    assert.equal(fixture.calls.filter(c => c.name === 'start_agent_action_attempt').length, 1);
  });
}

for (const [label, alter] of [
  ['foreign tenant', r => { r.agent_execution_receipts.organization_id = lease; }],
  ['foreign run', r => { r.agent_execution_receipts.agent_run_id = lease; }],
  ['foreign step', r => { r.action_attempts.metadata.agent_step_id = lease; }],
  ['foreign action', r => { r.agent_execution_receipts.action_id = lease; }],
  ['foreign attempt', r => { r.agent_execution_receipts.action_attempt_id = lease; }],
  ['human executor', r => { r.action_attempts.executor_type = 'HUMAN'; }],
  ['different request key', r => { r.action_attempts.execution_idempotency_key = 'another-key'; }],
  ['inconsistent action', r => { r.actions.status = 'EXECUTION_UNKNOWN'; }],
  ['inconsistent receipt', r => { r.agent_execution_receipts.evidence.status = 'EXECUTION_UNKNOWN'; }],
  ['missing receipt', r => { r.agent_execution_receipts = null; }],
]) {
  test(`a ${label} cannot turn a lost finalization response into success`, async () => {
    const { createAgentStepHandlers } = await import('../server/src/services/agentRuntimeWorker.ts');
    const fixture = committedActionFixture({ initialStatus: 'AUTHORIZED', finish: 'lost', alter });
    let called = 0;
    await assert.rejects(createAgentStepHandlers({ PAYMENT_CAPTURE: async () => {
      called++; return { status: 'SUCCEEDED', resultCode: 'UNCONFIRMED_CLAIM' };
    } }).EXECUTE_ACTION(fixture.context), /AGENT_ACTION_FINISH_FAILED/);
    assert.equal(called, 1, 'uncertainty must never trigger another execution');
  });
}

test('atomic run admission uses one shared RPC and validates inputs before any write',async()=>{
 const {createAgentRunWithPlan}=await import('../server/src/services/agentRuntimeStore.ts');
 const input={organizationId:org,requestedByActorId:lease,agentKey:'ellie',objective:' Reviewed request ',idempotencyKey:'native-action:test',input:{source:'test'},steps:[{stepKey:'review',sequenceNumber:0,stepType:'REQUEST_APPROVAL',input:{actionId:runId}}]};
 const run={id:runId,organization_id:org,requested_by_actor_id:lease,agent_key:'ellie',objective:'Reviewed request',input:{source:'test'},max_attempts:8,created_at:'2026-12-04T09:00:00Z',status:'QUEUED'};
 const db=rpcDb([{data:{run,duplicate:false},error:null}]);
 assert.equal((await createAgentRunWithPlan(db,input)).run.id,runId);assert.equal(db.calls.length,1);assert.equal(db.calls[0].name,'create_agent_run_with_plan');
 assert.equal(db.calls[0].args.p_steps[0].input.expiresAt,undefined,'the durable transaction fixes the default deadline');
 for(const change of [{organizationId:'foreign'},{agentKey:'x'.repeat(101)},{idempotencyKey:''},{steps:[]},{steps:[{stepKey:'a',sequenceNumber:1,stepType:'EXECUTE_ACTION'}]}]){
  const rejectDb=rpcDb([]);await assert.rejects(createAgentRunWithPlan(rejectDb,{...input,...change}));assert.equal(rejectDb.calls.length,0);
 }
});
test('atomic admission preserves uncertainty and rejects conflicting or malformed recovered identities',async()=>{
 const {createAgentRunWithPlan}=await import('../server/src/services/agentRuntimeStore.ts');
 const input={organizationId:org,agentKey:'ellie',objective:'Request',idempotencyKey:'request-key',steps:[{stepKey:'execute',sequenceNumber:0,stepType:'EXECUTE_ACTION'}]};
 for(const [response,code]of [[{data:null,error:{message:'Connection lost'}},'AGENT_RUN_PLAN_PERSISTENCE_FAILED'],[{data:null,error:{message:'AGENT_PLAN_IDEMPOTENCY_CONFLICT'}},'AGENT_PLAN_IDEMPOTENCY_CONFLICT'],[{data:{duplicate:true,run:{id:runId,organization_id:'foreign',created_at:'2026-12-04T09:00:00Z'}},error:null},'AGENT_RUN_PLAN_RESPONSE_UNCONFIRMED']]){
  const db=rpcDb([response]);await assert.rejects(createAgentRunWithPlan(db,input),new RegExp(code));assert.equal(db.calls.length,1);
 }
});
