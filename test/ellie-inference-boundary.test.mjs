import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { createEllieRouter, normalizeInferenceForConversation, validateInferenceAgainstContext, withoutInternalNames } from '../server/src/routes/ellie.ts';

const baseContext = {
  actorId: 'actor-1',
  organizationId: 'org-1',
  permissions: ['recommendation.read'],
  operatingContext: {},
  capabilities: {},
  policies: {},
  evidence: [{ id: 'evidence-1', type: 'CUSTOMER_REPORT', resourceId: 'customer-1' }],
  situations: [{
    id: 'situation-1',
    status: 'OPEN',
    resourceId: 'asset-1',
    metadata: { customerId: 'customer-1', siteId: 'site-1', assetId: 'asset-1' },
  }],
  recommendations: [],
  work: [],
  memories: [{
    id: 'memory-1',
    memoryType: 'OUTCOME_PATTERN',
    knowledgeType: 'OUTCOME',
    scopeKey: 'situation-1',
    statement: 'A field visit resolved this case.',
    evidenceRefs: ['evidence-1'],
    resourceRefs: ['asset-1'],
    confidence: 0.9,
    evidenceStrength: 0.9,
    occurrenceCount: 1,
    contradictionCount: 0,
    lastConfirmedAt: new Date().toISOString(),
  }],
  source: 'canonical',
};

function inference(overrides = {}) {
  return {
    summary: 'Investigate the asset.',
    rationale: 'The supplied evidence indicates an unresolved operational issue.',
    recommendationType: 'INVESTIGATE',
    confidence: 0.8,
    evidenceUsed: ['evidence-1'],
    targetSituationId: 'situation-1',
    targetResourceIds: ['asset-1'],
    ...overrides,
  };
}

test('Ellie accepts an inference whose evidence and targets exist in canonical context', () => {
  assert.doesNotThrow(() => validateInferenceAgainstContext(inference(), baseContext));
});

test('Ellie rejects fabricated evidence references', () => {
  assert.throws(
    () => validateInferenceAgainstContext(inference({ evidenceUsed: ['fabricated-evidence'] }), baseContext),
    /ELLIE_EVIDENCE_REFERENCE_INVALID/,
  );
});

test('Ellie rejects a target situation outside canonical context', () => {
  assert.throws(
    () => validateInferenceAgainstContext(inference({ targetSituationId: 'other-situation' }), baseContext),
    /ELLIE_TARGET_SITUATION_INVALID/,
  );
});

test('Ellie rejects resources unrelated to the selected situation', () => {
  assert.throws(
    () => validateInferenceAgainstContext(inference({ targetResourceIds: ['unrelated-resource'] }), baseContext),
    /ELLIE_TARGET_RESOURCE_INVALID/,
  );
});

test('Ellie allows a recommendation with no specific situation', () => {
  assert.doesNotThrow(() => validateInferenceAgainstContext(
    inference({ targetSituationId: undefined, targetResourceIds: [], learningSignal: undefined }),
    baseContext,
  ));
});

test('Ellie requires a target situation for a proposed work item', () => {
  assert.throws(
    () => validateInferenceAgainstContext(inference({ targetSituationId: undefined, targetResourceIds: [], proposedWorkType: 'FIELD_CHECK' }), baseContext),
    /ELLIE_WORK_PROPOSAL_TARGET_REQUIRED/,
  );
});


test('Ellie requires a target when emitting a learning signal', () => {
  assert.throws(
    () => validateInferenceAgainstContext(
      inference({ targetSituationId: undefined, targetResourceIds: [], learningSignal: 'This case was resolved by a field visit.' }),
      baseContext,
    ),
    /ELLIE_LEARNING_TARGET_REQUIRED/,
  );
});


test('Ellie preserves a normal conversation when the model emits an unanchored optional work proposal', () => {
  const normalized = normalizeInferenceForConversation(inference({
    targetSituationId: undefined,
    targetResourceIds: [],
    proposedWorkType: 'FIELD_CHECK',
    learningSignal: 'A possible learning signal without a situation.',
  }));
  assert.equal(normalized.summary, 'Investigate the asset.');
  assert.equal(normalized.rationale, 'The supplied evidence indicates an unresolved operational issue.');
  assert.equal(normalized.proposedWorkType, undefined);
  assert.equal(normalized.learningSignal, undefined);
  assert.doesNotThrow(() => validateInferenceAgainstContext(normalized, baseContext));
});

function conversationFixture(permissions = ['recommendation.generate', 'situation.read']) {
  const writes = [];
  const rows = {
    actors: [{ id: 'actor-1', status: 'ACTIVE' }],
    memberships: [{ id: 'membership-1', organization_id: 'org-1' }],
    organizations: [{ id: 'org-1', status: 'ACTIVE' }],
    membership_roles: [{ role_id: 'role-1', roles: { key: 'OWNER' } }],
    role_permissions: permissions.map(key => ({ permissions: { key } })),
    ellie_conversations: [{ id: 'chat-1' }],
    situations: [{ id: 'situation-1', status: 'OPEN', title: 'Synthetic unresolved access case' }],
  };
  return {
    writes,
    db: {
      auth: { getUser: async () => ({ data: { user: { id: 'sample-qa-user' } } }) },
      rpc(name) { if (name === 'ellie_business_pulse') return Promise.resolve({ data: { measures: [] }, error: null }); writes.push({ table: name, operation: 'rpc' }); throw new Error('Unexpected RPC'); },
      from(table) {
        let result = rows[table] ?? [];
        let single = false;
        const query = {
          select: () => query, eq: () => query, is: () => query,
          in: () => query, order: () => query, limit: () => query,
          single() { single = true; return query; },
          maybeSingle() { single = true; return query; },
          insert(values) {
            writes.push({ table, operation: 'insert', values });
            result = [{ id: 'sample-message' }];
            return query;
          },
          update(values) { writes.push({ table, operation: 'update', values }); return query; },
          then(resolve, reject) {
            return Promise.resolve({ data: single ? result[0] ?? null : result, count: result.length, error: null })
              .then(resolve, reject);
          },
        };
        return query;
      },
    },
  };
}

async function postEllie(db, infer, body) {
  const app = express();
  app.use(express.json());
  app.use('/api/intelligence', createEllieRouter(db, infer));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/intelligence/ellie`, {
      method: 'POST',
      headers: { authorization: 'Bearer synthetic-test-session', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, result: await response.json() };
  } finally {
    server.close();
  }
}

test('Ellie retains a grounded case reference in private chat without any shared operational writes', async () => {
  const { db, writes } = conversationFixture();
  const { status, result } = await postEllie(db, async (_prompt, context) => {
    assert.equal(JSON.parse(context).situations[0].id, 'situation-1');
    return inference({
      evidenceUsed: ['situation-1'], targetResourceIds: [],
      proposedWorkType: 'FIELD_CHECK', learningSignal: 'Unverified sample suggestion.',
    });
  }, { message: 'What needs attention? Read only.', conversationId: 'chat-1' });

  assert.equal(status, 200, JSON.stringify(result));
  assert.equal(result.recommendation, null);
  assert.equal(result.inference.summary, 'Investigate the asset.');
  assert.equal(result.inference.targetSituationId, 'situation-1');
  assert.deepEqual(result.inference.evidenceUsed, ['situation-1']);
  assert.equal(result.inference.proposedWorkType, undefined);
  assert.equal(result.inference.learningSignal, undefined);
  assert.equal(result.workProposal, undefined);
  assert.deepEqual([...new Set(writes.map(write => write.table))].sort(), [
    'ellie_conversation_messages', 'ellie_conversations',
  ]);
  const assistant = writes.find(write => write.operation === 'insert' && write.values.role === 'ASSISTANT');
  assert.equal(assistant?.values.metadata.targetSituationId, 'situation-1');
  assert.equal(assistant?.values.organization_id, 'org-1');
  assert.equal(assistant?.values.conversation_id, 'chat-1');
  assert.ok(writes.some(write => write.values.metadata?.deliveryStatus === 'COMPLETED'));
});

test('a one-off Ellie answer does not persist anything, even when it suggests a next step', async () => {
  const { db, writes } = conversationFixture();
  const { status, result } = await postEllie(db, async () => inference({
    evidenceUsed: ['situation-1'], targetResourceIds: [],
  }), { message: 'What would you recommend for this case?' });
  assert.equal(status, 200, JSON.stringify(result));
  assert.equal(result.recommendation, null);
  assert.equal(result.inference.targetSituationId, 'situation-1');
  assert.deepEqual(writes, []);
});

test('conversation still requires generation permission before calling the model or writing chat history', async () => {
  const { db, writes } = conversationFixture(['situation.read', 'recommendation.read']);
  let called = false;
  const { status, result } = await postEllie(db, async () => { called = true; }, {
    message: 'What needs attention?', conversationId: 'chat-1',
  });
  assert.equal(status, 403);
  assert.equal(result.permission, 'recommendation.generate');
  assert.equal(called, false);
  assert.deepEqual(writes, []);
});

test('Ellie retries an interrupted canonical read once and returns the actual data', async () => {
  const { readOrganizationData } = await import('../server/src/platform/intelligence/organization-read-recovery.ts');
  let reads = 0;
  let pauses = 0;
  const actual = await readOrganizationData('snapshot', async () => {
    if (++reads === 1) throw { code: '', message: 'TypeError: fetch failed', details: 'private upstream details' };
    return { activeWork: 1 };
  }, async () => { pauses++; });
  assert.deepEqual(actual, { activeWork: 1 });
  assert.equal(reads, 2);
  assert.equal(pauses, 1);
});

test('Ellie does not retry a denied read or surface upstream details', async () => {
  const { readOrganizationData, OrganizationReadError } = await import('../server/src/platform/intelligence/organization-read-recovery.ts');
  let reads = 0;
  await assert.rejects(readOrganizationData('queue', async () => {
    reads++;
    throw { code: '42501', message: 'private upstream details' };
  }, async () => { assert.fail('permission denial must not be retried'); }), error => {
    assert.ok(error instanceof OrganizationReadError);
    assert.equal(error.stage, 'queue');
    assert.equal(error.diagnosticCode, '42501');
    assert.equal(error.retryable, false);
    assert.doesNotMatch(error.message, /private/);
    return true;
  });
  assert.equal(reads, 1);
});

test('Ellie never replaces a persistent outage with empty intelligence', async () => {
  const { readOrganizationData } = await import('../server/src/platform/intelligence/organization-read-recovery.ts');
  let reads = 0;
  await assert.rejects(readOrganizationData('operational-digest', async () => {
    reads++;
    throw { code: 'PGRST003', message: 'private upstream details' };
  }, async () => {}), { stage: 'operational-digest', diagnosticCode: 'PGRST003', retryable: true });
  assert.equal(reads, 2);
});

test('a confirmed PG statement timeout retries the read once, an explicit cancellation does not', async () => {
  const { readOrganizationData } = await import('../server/src/platform/intelligence/organization-read-recovery.ts');
  let reads = 0;
  const timeout = { code: '57014', message: 'canceling statement due to statement timeout' };
  const value = await readOrganizationData('snapshot', async () => {
    if (++reads === 1) throw timeout;
    return { openWork: 3 };
  }, async () => {});
  assert.deepEqual(value, { openWork: 3 });
  assert.equal(reads, 2);

  reads = 0;
  await assert.rejects(readOrganizationData('snapshot', async () => {
    reads++;
    throw { code: '57014', message: 'canceling statement due to user request' };
  }, async () => { assert.fail('explicit cancellation must not be retried'); }), { diagnosticCode: '57014', retryable: false });
  assert.equal(reads, 1);

  reads = 0;
  await assert.rejects(readOrganizationData('operational-digest', async () => {
    reads++;
    throw timeout;
  }, async () => {}), { diagnosticCode: '57014', retryable: true });
  assert.equal(reads, 2);
});

test('the organisation endpoint recovers from a statement timeout on an exact work count without inventing a zero', async () => {
  const { db, writes } = conversationFixture(['recommendation.read', 'work.read']);
  const from = db.from.bind(db);
  let unassignedReads = 0;
  db.from = table => {
    const original = from(table);
    if (table !== 'work_items') return original;
    let count = false;
    let unassigned = false;
    const query = {
      ...original,
      select(columns, options) {
        count = options?.count === 'exact';
        if (count) assert.deepEqual(options, { count: 'exact' }, 'GET retains structured error');
        return query;
      },
      eq: () => query, in: () => query, order: () => query, limit: () => query, lt: () => query,
      is(column) { if (column === 'assigned_actor_id') unassigned = true; return query; },
      then(ok, bad) {
        if (!count) return original.then(ok, bad);
        const failure = unassigned && ++unassignedReads === 1;
        return Promise.resolve(failure
          ? { data: null, count: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
          : { data: [{id:'private-one-row'}], count: 3, error: null }).then(ok, bad);
      },
    };
    return query;
  };
  const app = express();
  app.use('/api/intelligence', createEllieRouter(db, async () => { assert.fail('read must not run inference'); }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/intelligence/ellie/organization',
      { headers: { authorization: 'Bearer synthetic-test-session' } });
    const body = await r.json();
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.equal(body.organizationalIntelligence.operationalPosture.unassignedWorkItemCount, 3);
    assert.equal(unassignedReads, 2);
    assert.doesNotMatch(JSON.stringify(body), /private-one-row/);
    assert.deepEqual(writes, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('the organisation endpoint asks people to try again when the database never answers', async () => {
  const { db, writes } = conversationFixture(['recommendation.read', 'site.read']);
  const from = db.from.bind(db);
  let sites = 0;
  db.from = table => {
    if (table !== 'sites') return from(table);
    sites++;
    const query = new Proxy({}, { get: (_, key) => key === 'then'
      ? (ok, bad) => Promise.resolve({ data: null, count: null, error: { code: '', message: 'AbortError: This operation was aborted' } }).then(ok, bad)
      : () => query });
    return query;
  };
  const app = express();
  app.use('/api/intelligence', createEllieRouter(db, async () => { assert.fail('read must not run inference'); }));
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/api/intelligence/ellie/organization',
      { headers: { authorization: 'Bearer synthetic-test-session' } });
    assert.ok(sites > 0);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '2');
    assert.equal((await r.json()).code, 'ELLIE_ORGANIZATIONAL_INTELLIGENCE_TEMPORARILY_UNAVAILABLE');
    assert.deepEqual(writes, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('names from our own code never reach the person reading the answer', () => {
  assert.equal(withoutInternalNames('The customerMoney information shows INV-0005 is paid.'), 'The payment record information shows INV-0005 is paid.');
  assert.equal(withoutInternalNames('The customerMoney status is NOT_CHECKED, and the business pulse is worse.'), 'The payment record is not checked, and the last 30 days of records is worse.');
  assert.equal(withoutInternalNames('Mary checked her customer money.'), 'Mary checked her customer money.');
  const shown = normalizeInferenceForConversation({ summary: 'See waitingNow.', rationale: 'From customerRecord.', evidenceUsed: [], confidence: 1, recommendationType: 'NO_ACTION', targetResourceIds: [] });
  assert.doesNotMatch(shown.summary + shown.rationale, /waitingNow|customerRecord/);
});
