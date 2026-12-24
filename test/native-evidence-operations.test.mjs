import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeEvidenceResolver, createNativeSupportEvidenceIntent, createSupportEvidenceOperation } from '../server/src/services/nativeEvidenceOperations.ts';

import { COMMUNICATION_EVIDENCE_KIND, createCommunicationEvidenceAdapter } from '../server/src/services/communicationEvidenceAdapter.ts';

import { createStaffSupportEvidenceOperation } from '../server/src/services/staffSupportEvidence.ts';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [tenant, actor, membership, customer, other, support, ref] = Array.from({ length: 7 }, (_, i) => id(i + 1));
const context = {
  organizationId: tenant, actorId: actor, membershipId: membership,
  permissions: ['customer.read', 'customer.write', 'communication.read', 'evidence.read'],
  operatingContext: { capabilities: ['CUSTOMER_SUPPORT'] },
};
const source = (kind, props = {}) => ({
  organizationId: tenant, reference: { kind, id: ref },
  identity: { status: 'VERIFIED', customerId: customer }, ...props,
});
const resolver = (kind, props, permission = 'communication.read') => ({
  permission, load: async () => source(kind, props),
});

function operation(entries, overrides = {}) {
  const commits = [];
  const run = createSupportEvidenceOperation(createNativeEvidenceResolver(new Map(entries)), {
    loadCaseIdentity: async () => ({ organizationId: tenant, id: support, customerId: customer }),
    attachVerifiedEvidence: async (ctx, binding) => {
      commits.push({ ctx, binding });
      return { caseId: binding.caseId, evidenceLinkId: id(20), duplicate: false };
    }, ...overrides,
  });
  return { run, commits };
}

test('two communication sources and a new kind use the exact same native operation', async () => {
  const kinds = ['test.gmail', 'test.whatsapp', 'sample.new-source'];
  const { run, commits } = operation(kinds.map(kind => [kind, resolver(kind, { text: 'not action input' })]));
  for (const kind of kinds) {
    assert.equal((await run(context, support, { kind, id: ref })).caseId, support);
  }
  assert.deepEqual(commits.map(row => row.binding), kinds.map(kind => ({
    caseId: support, expectedCustomerId: customer, evidence: { kind, id: ref },
  })));
});

test('unknown or malformed sources do not reach a write', async () => {
  const { run, commits } = operation([]);
  await assert.rejects(run(context, support, { kind: 'new', id: ref }), { code: 'EVIDENCE_SOURCE_UNAVAILABLE' });
  await assert.rejects(run(context, support, { kind: 'new', id: ref, customerId: customer }), { code: 'EVIDENCE_REFERENCE_INVALID' });
  assert.deepEqual(commits, []);
});

test('cross-tenant, changed-reference and unverified sources are not attachable', async () => {
  const { run, commits } = operation([
    ['foreign', resolver('foreign', { organizationId: other })],
    ['swapped', resolver('swapped', { reference: { kind: 'swapped', id: other } })],
    ['unverified', resolver('unverified', { identity: { status: 'UNVERIFIED' } })],
    ['different-customer', resolver('different-customer', { identity: { status: 'VERIFIED', customerId: other } })],
  ]);
  for (const [kind, code] of [['foreign','EVIDENCE_SOURCE_UNAVAILABLE'], ['swapped','EVIDENCE_SOURCE_UNAVAILABLE'],
    ['unverified','EVIDENCE_IDENTITY_UNVERIFIED'], ['different-customer','SUPPORT_CASE_CUSTOMER_MISMATCH']]) {
    await assert.rejects(run(context, support, { kind, id: ref }), { code });
  }
  assert.deepEqual(commits, []);
});

test('write permission does not imply access to read the source', async () => {
  let loaded = false;
  const { run, commits } = operation([['message', {
    permission: 'communication.read', load: async () => { loaded = true; return source('message'); },
  }]]);
  await assert.rejects(run({ ...context, permissions: ['customer.read', 'customer.write'] },
    support, { kind: 'message', id: ref }), { code: 'EVIDENCE_SOURCE_FORBIDDEN' });
  assert.equal(loaded, false);
  await assert.rejects(run({ ...context, permissions: ['customer.read', 'communication.read'] },
    support, { kind: 'message', id: ref }), { code: 'SUPPORT_EVIDENCE_FORBIDDEN' });
  assert.deepEqual(commits, []);
});

test('cross-tenant case is withheld even when the source is readable', async () => {
  const { run, commits } = operation([['message', resolver('message')]], {
    loadCaseIdentity: async () => ({ organizationId: other, id: support, customerId: customer }),
  });
  await assert.rejects(run(context, support, { kind: 'message', id: ref }), { code: 'SUPPORT_CASE_UNAVAILABLE' });
  assert.deepEqual(commits, []);
});

test('operation returns the real commit boundary result rather than guessing from an attempted write', async () => {
  const failure = new Error('commit denied after authority changed');
  const { run } = operation([['message', resolver('message')]], { attachVerifiedEvidence: async () => { throw failure; } });
  await assert.rejects(run(context, support, { kind: 'message', id: ref }), error => error === failure);
  const duplicate = { caseId: support, evidenceLinkId: id(20), duplicate: true };
  const replay = operation([['message', resolver('message')]], { attachVerifiedEvidence: async () => duplicate });
  assert.equal(await replay.run(context, support, { kind: 'message', id: ref }), duplicate);
});

test('Gmail and WhatsApp projections use one production evidence adapter', async () => {
  for (const channel of ['EMAIL', 'WHATSAPP']) {
    const connectionId = id(21), contactId = id(22), filters = [];
    const rows = {
      communication_messages: { id: ref, connection_id: connectionId, contact_id: contactId, channel },
      integration_connections: { status: 'ACTIVE', access_scopes: { read: true } },
      communication_contacts: { verification_status: 'VERIFIED', customer_id: customer },
    };
    const db = { from(table) { return {
      select(fields) { assert.doesNotMatch(fields, /text_body|credential/); return this; },
      eq(column, value) { filters.push([table, column, value]); return this; },
      async maybeSingle() { return { data: rows[table], error: null }; },
    }; } };
    const adapter = createCommunicationEvidenceAdapter(db);
    const { run } = operation([[COMMUNICATION_EVIDENCE_KIND, adapter]]);
    const reference = { kind: COMMUNICATION_EVIDENCE_KIND, id: ref };
    assert.equal((await run(context, support, reference)).caseId, support);
    for (const table of Object.keys(rows)) assert.ok(filters.some(x => x[0] === table && x[1] === 'organization_id' && x[2] === tenant));
    assert.ok(filters.some(x => x[0] === 'communication_contacts' && x[1] === 'connection_id' && x[2] === connectionId));
    rows.integration_connections.status = 'REVOKED';
    await assert.rejects(run(context, support, reference), { code: 'EVIDENCE_SOURCE_UNAVAILABLE' });
  }
});

test('staff commit uses only the scoped RPC and requires a real receipt', async () => {
  const connectionId = id(31), contactId = id(32), tracked = [];
  const rows = {
    customer_support_cases: { id: support, organization_id: tenant, customer_id: customer },
    communication_messages: { id: ref, connection_id: connectionId, contact_id: contactId, channel: 'EMAIL' },
    integration_connections: { status: 'ACTIVE', access_scopes: { read: true } },
    communication_contacts: { verification_status: 'VERIFIED', customer_id: customer },
  };
  const readDb = { from(table) { return {
    select() { return this; }, eq() { return this; },
    async maybeSingle() { return { data: rows[table], error: null }; },
  }; } };
  let result = { data: { caseId: support, evidenceLinkId: id(33), duplicate:false }, error:null };
  const callerDb = { async rpc(name,args) { tracked.push([name,args]); return result; } };
  const run = createStaffSupportEvidenceOperation(readDb, callerDb);
  const reference = { kind: COMMUNICATION_EVIDENCE_KIND, id: ref };
  assert.equal((await run(context,support,reference)).evidenceLinkId, id(33));
  assert.deepEqual(tracked[0], ['attach_native_support_evidence', { p_organization:tenant,
    p_case:support, p_expected_customer:customer, p_kind:reference.kind, p_source:ref }]);
  result = { data: null, error: { message:'SUPPORT_EVIDENCE_FORBIDDEN' } };
  await assert.rejects(run(context,support,reference),{ message:'SUPPORT_EVIDENCE_FORBIDDEN' });
  result = { data: { caseId: other, evidenceLinkId: id(33), duplicate:false }, error:null };
  await assert.rejects(run(context,support,reference),{ message:'SUPPORT_EVIDENCE_WRITE_UNCONFIRMED' });
});

test('native intent names the case and evidence, never a generic Work item', async () => {
  const reference = { kind: 'message', id: ref };
  const resolve = createNativeEvidenceResolver(new Map([['message', resolver('message')]]));
  const prepare = createNativeSupportEvidenceIntent(resolve, {
    loadCaseIdentity: async (_ctx, id) => ({ organizationId: tenant, id, customerId: customer }),
    attachVerifiedEvidence: async () => assert.fail('a proposed action must not write'),
  });
  const intent = await prepare(context, support, reference);
  assert.deepEqual(intent, {
    actionType: 'ATTACH_SUPPORT_EVIDENCE', consequenceClass: 'OPERATIONAL',
    scope: { type: 'ORGANIZATION', key: 'customer-support:' + support },
    target: { schemaVersion: 1, capabilityKey: 'CUSTOMER_SUPPORT', operationKey: 'attach_evidence',
      caseId: support, expectedCustomerId: customer, evidence: reference },
  });
  assert.equal(Object.hasOwn(intent, 'workItemId'), false);
  assert.notDeepEqual((await prepare(context, other, reference)).target, intent.target);
  await assert.rejects(prepare(context,support,{...reference,workItemId:other}), {code:'EVIDENCE_REFERENCE_INVALID'});
  await assert.rejects(prepare({...context,permissions:['customer.read','communication.read']},support,reference),
    {code:'SUPPORT_EVIDENCE_FORBIDDEN'});
});
