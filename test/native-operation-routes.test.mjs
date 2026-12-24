import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeOperationRoutes } from '../server/src/services/nativeOperationRoutes.ts';
import { createAgentStepHandlers } from '../server/src/services/agentRuntimeWorker.ts';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const context = { actorId: id(1), organizationId: id(2), permissions: ['action.create','organization.read'],
  operatingContext: { capabilities: ['PAYMENT_RECONCILIATION', 'MONITORING'] } };
const collected = [];
const fixtures = [
  { capabilityKey: 'PAYMENT_RECONCILIATION', operationKey: 'confirm_collection', actionType: 'CONFIRM_COLLECTION',
    table: 'integration_mobile_money_collections', field: 'caseId', recordType: 'PROVIDER_CONFIRMED_COLLECTION', provider: 'MOBILE_MONEY_SAMPLE' },
  { capabilityKey: 'MONITORING', operationKey: 'verify_observation', actionType: 'REVIEW_MONITORING_EVIDENCE',
    table: 'integration_source_records', field: 'alertId', recordType: 'INVERTER_SAMPLE', provider: 'NEW_FLEET_PLUGIN' },
];
const key = f => f.capabilityKey + '/' + f.operationKey;
const request = f => ({ schemaVersion: 1, capabilityKey: f.capabilityKey, operationKey: f.operationKey, targetId: id(3) });
const source = f => ({ status: 'AVAILABLE', sourceKind: 'connected_provider_activity', event: { id: id(4) }, sourceActivity: {
  occurrence: { id: id(5), connection_id: id(6), source_table: f.table, source_record_id: id(7), provider_key: f.provider, connector_key: 'test-adapter' },
  connection: { id: id(6), status: 'ACTIVE', provider_key: f.provider, connector_key: 'test-adapter' },
  record: { id: id(7), connection_id: id(6), recordType: f.recordType, providerPrivateContent: 'not part of provenance' },
}});
const route = f => ({ key: key(f), actionType: f.actionType, consequenceClass: 'OPERATIONAL', rationale: 'Review sample evidence',
  targetRecordId: target => target[f.field],
  prepare: async (_, targetId, ev) => {
    if (ev.sourceActivity.occurrence.source_table !== f.table || (ev.sourceActivity.record.current_normalized?.recordType ?? ev.sourceActivity.record.recordType) !== f.recordType) {
      throw new Error('DOMAIN_EVIDENCE_REQUIRED');
    }
    return { actionType: f.actionType, consequenceClass: 'OPERATIONAL',
      target: { schemaVersion: 1, capabilityKey: f.capabilityKey, operationKey: f.operationKey, [f.field]: targetId, evidenceId: ev.sourceActivity.record.id } };
  },
  async admit(input) {
    collected.push(input);
    return { data: { status: 'PROPOSED', action_id: id(8) }, error: null };
  },
});
const registry = () => createNativeOperationRoutes(fixtures.map(route));

test('the same route contract admits payments and a new monitoring plugin without passing raw payloads', async () => {
  const routes = registry();
  for (const f of fixtures) {
    const plan = await routes.prepare(key(f), context, request(f), source(f));
    assert.equal(plan.executionPermitted, false);
    assert.equal(plan.intent.target[f.field], id(3));
    assert.deepEqual(plan.sourceEvidence, { schemaVersion: 1, eventId: id(4), occurrenceId: id(5), connectionId: id(6),
      providerKey: f.provider, connectorKey: 'test-adapter', sourceTable: f.table, sourceRecordId: id(7) });
    assert.doesNotMatch(JSON.stringify(plan), /not part of provenance/);
    assert.equal(collected.filter(x => x.source.providerKey === f.provider).length, 0);
    const result = await plan.admit({ runId: id(9), stepId: id(10), runLease: id(11), stepLease: id(12) });
    assert.equal(result.data.status, 'PROPOSED');
    assert.equal(collected.at(-1).organizationId, context.organizationId);
  }
});

test('unknown routes, incomplete provenance and the wrong sort of evidence never reach admission', async () => {
  const [payment, monitoring] = fixtures;
  const routes = registry();
  await assert.rejects(routes.prepare('NOT_REGISTERED/guess',context,request(payment),source(payment)), /NATIVE_PLAN_ROUTE_INVALID/);
  const incomplete = source(monitoring);
  delete incomplete.sourceActivity.occurrence.connection_id;
  await assert.rejects(routes.prepare(key(monitoring),context,request(monitoring),incomplete), /NATIVE_PLAN_VERIFIED_SOURCE_REQUIRED/);
  await assert.rejects(routes.prepare(key(monitoring),context,request(monitoring),source(payment)), /DOMAIN_EVIDENCE_REQUIRED/);
  const otherRecord = { ...route(monitoring), targetRecordId: () => id(30) };
  await assert.rejects(createNativeOperationRoutes([otherRecord]).prepare(
    key(monitoring),context,request(monitoring),source(monitoring)), /NATIVE_PLAN_TARGET_REQUIRED/);
  assert.throws(() => createNativeOperationRoutes([route(payment),route(payment)]), /NATIVE_PLAN_DUPLICATE_REGISTRATION/);
});

test('the real worker sends the new plugin through its ordinary pending approval step', async () => {
  const f = fixtures[1];
  const plan = await registry().prepare(key(f), context, request(f), source(f));
  let lookedUp = false;
  let pendingApproval = false;
  const db = { from(table) {
    const query = { select: () => query, is: () => query,
      eq(name,value) { if (table === 'agent_steps' && name === 'step_type') lookedUp = value === 'PLAN_NATIVE_OPERATION'; return query; },
      lt: () => query, order: () => query, limit: () => query,
      maybeSingle: async () => {
        if (table === 'agent_steps') return { data: { output: { intent: plan.intent,
          proposedActionId: id(8), proposedActionConsequenceClass: 'OPERATIONAL', proposedActionRationale: plan.rationale } } };
        if (table === 'organization_policies') return { data: null };
        if (table === 'agent_approval_requests') { pendingApproval = true; return { data: { id: id(20), status: 'PENDING' } }; }
        throw new Error('Unexpected table ' + table);
      }};
    return query;
  }};
  const handler = createAgentStepHandlers({}, registry).REQUEST_APPROVAL;
  const outcome = await handler({ serviceDb: db, run: { id: id(9), organization_id: context.organizationId,
    requested_by_actor_id: context.actorId, input: { nativeOperationKey: key(f) } },
    step: { id: id(10), sequence_number: 2, input: {} }, assertActive: async () => {},
    signal: new AbortController().signal });
  assert.equal(lookedUp, true);
  assert.equal(pendingApproval, true);
  assert.equal(outcome.status, 'WAITING_APPROVAL');
  assert.equal(outcome.output.actionId, id(8));
});

test('the real planning handler can use a newly registered operation and the standard connected record projection', async t => {
  const f = fixtures[1];
  const trusted = source(f);
  const keyOf = key(f);
  const run = { id: id(9), organization_id: context.organizationId, requested_by_actor_id: context.actorId,
    lease_token: id(11), input: { nativeOperationKey: keyOf, source: 'connected_provider_activity',
      eventId: id(4), observationId: id(14), sourceRecordType: 'connected_activity_occurrences', sourceRecordId: id(5),
      connectionId: id(6), connectorKey: 'test-adapter', providerKey: f.provider } };
  const fixturesByTable = {
    actors: { id: context.actorId, status: 'ACTIVE' },
    memberships: { id: id(15), status: 'ACTIVE', organizations: { status: 'ACTIVE' } },
    membership_roles: [{ role_id: id(16) }],
    role_permissions: [...context.permissions, 'event.read'].map(key => ({ permissions: { key } })),
    organization_capabilities: { capability_key: f.capabilityKey },
    events: { id: id(4), source: f.provider, source_observation_id: id(14), provenance: {
      kind: 'connected_provider_activity', provider_key: f.provider, connector_key: 'test-adapter',
      connection_id: id(6), source_record_type: 'connected_activity_occurrences', source_record_id: id(5),
    } },
    integration_connections: trusted.sourceActivity.connection,
    connected_activity_occurrences: { ...trusted.sourceActivity.occurrence, payload: { resourceKey: 'fleet_readings' } },
    integration_source_records: { id: id(7), connection_id: id(6), resource_key: 'fleet_readings',
      current_normalized: { recordType: f.recordType, privateMemo: 'not in the plan' } },
  };
  const db = { from(table) {
    assert.ok(Object.hasOwn(fixturesByTable, table), 'Unexpected read ' + table);
    const response = { data: fixturesByTable[table] };
    const query = { select: () => query, eq: () => query, in: async () => response,
      maybeSingle: async () => response, then: (resolve, reject) => Promise.resolve(response).then(resolve, reject) };
    return query;
  }};
  const flag = 'PLATFORM_ELLIE_NATIVE_OPERATION_PLANNING_ENABLED';
  const before = process.env[flag];
  process.env[flag] = 'true';
  t.after(() => { if (before === undefined) delete process.env[flag]; else process.env[flag] = before; });
  const handler = createAgentStepHandlers({}, registry).PLAN_NATIVE_OPERATION;
  const result = await handler({ serviceDb: db, run, step: { id: id(10), input: { nativeOperation: request(f) }, lease_token: id(12) },
    assertActive: async () => {}, signal: new AbortController().signal });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.proposedActionId, id(8));
  assert.equal(result.output.sourceEvidence.providerKey, f.provider);
  assert.equal(result.output.sourceEvidence.sourceRecordId, id(7));
  assert.equal(result.output.executionPermitted, false);
  assert.doesNotMatch(JSON.stringify(result), /not in the plan/);

  const saved = new Map();
  let calls = 0;
  const recoverable = () => createNativeOperationRoutes([{
    ...route(f),
    async admit(input) {
      calls++;
      const key = JSON.stringify([input.organizationId, input.runId, input.stepId, input.target]);
      if (!saved.has(key)) {
        saved.set(key, id(8));
        return { data: null, error: { code: '' }, status: 0 }; // response lost after save
      }
      return { data: { status: 'PROPOSED', action_id: saved.get(key) }, error: null };
    },
  }]);
  const runPlanning = (routes, lease = id(12)) => createAgentStepHandlers({}, routes).PLAN_NATIVE_OPERATION({
    serviceDb: db, run, step: { id: id(10), input: { nativeOperation: request(f) }, lease_token: lease },
    assertActive: async () => {}, signal: new AbortController().signal,
  });
  const waiting = await runPlanning(recoverable);
  assert.deepEqual(waiting, { status: 'PENDING', retryAfterSeconds: 15, errorCode: 'NATIVE_ACTION_PROPOSAL_UNCONFIRMED' });
  const recovered = await runPlanning(recoverable, id(31));
  assert.equal(recovered.status, 'SUCCEEDED');
  assert.equal(recovered.output.proposedActionId, id(8));
  assert.equal(recovered.output.executionPermitted, false);
  assert.equal(calls, 2);
  assert.equal(saved.size, 1);

  const denied = () => createNativeOperationRoutes([{
    ...route(f), admit: async () => ({ data: null, error: { code: '42501' }, status: 403 }),
  }]);
  assert.deepEqual(await runPlanning(denied), { status: 'FAILED', errorCode: 'NATIVE_ACTION_PROPOSAL_PERSISTENCE_FAILED' });
});
