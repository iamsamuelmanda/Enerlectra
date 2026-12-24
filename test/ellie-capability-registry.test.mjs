import test from 'node:test';
import assert from 'node:assert/strict';
import { EllieCapabilityRegistry } from '../enerlectra-core/src/ai/capability-registry.ts';
import { runEllieReasoning } from '../enerlectra-core/src/ai/ellie-reasoning.ts';

const schema = {
  type: 'object',
  properties: { query: { type: 'string', maxLength: 80 } },
  required: ['query'],
  additionalProperties: false,
};
const readCapability = {
  id: 'organization.search', version: 2, description: 'Search tenant-scoped operational records.',
  permission: 'organization.read', inputSchema: schema, execution: 'READ_ONLY',
  approvalPolicy: 'NEVER', verificationRequirements: ['source_record_ids'],
};
const mutationCapability = {
  id: 'work.create', version: 1, description: 'Propose an operational work item.',
  permission: 'work.create', inputSchema: schema, execution: 'MUTATING',
  approvalPolicy: 'POLICY', verificationRequirements: ['work_item_receipt'],
};

test('registry exposes only permission- and operating-context-compatible capabilities', () => {
  const registry = new EllieCapabilityRegistry([
    readCapability,
    { ...mutationCapability, applicableOperatingContexts: ['FIELD_SERVICE'] },
  ]);
  const tools = registry.toolDefinitions({
    organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['organization.read']),
    operatingContext: 'FIELD_SERVICE',
  });
  assert.deepEqual(tools.map((tool) => tool.function.name), ['organization.search']);
});

test('registry validates tool inputs and rejects additional properties', async () => {
  const registry = new EllieCapabilityRegistry([readCapability], {
    'organization.search': async ({ query }) => ({ query }),
  });
  const context = { organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['organization.read']) };
  assert.equal((await registry.invoke('organization.search', { query: 'supplier' }, context)).status, 'SUCCEEDED');
  assert.equal((await registry.invoke('organization.search', { query: 'supplier', organizationId: 'org-2' }, context)).errorCode,
    'ELLIE_CAPABILITY_INPUT_INVALID');
});

test('mutating tools request approval and never execute their handler in the model loop', async () => {
  let executed = false;
  let requested = false;
  const registry = new EllieCapabilityRegistry([mutationCapability], {
    'work.create': async () => { executed = true; return { created: true }; },
  }, async (capability) => {
    requested = capability.id === 'work.create';
    return { status: 'APPROVAL_REQUIRED', output: { approvalId: 'approval-1' } };
  });
  const result = await registry.invoke('work.create', { query: 'create task' }, {
    organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['work.create']),
  });
  assert.equal(result.status, 'APPROVAL_REQUIRED');
  assert.equal(requested, true);
  assert.equal(executed, false);
});

test('model tool requests are dispatched by application code with tenant context', async () => {
  const dispatched = [];
  const registry = new EllieCapabilityRegistry([readCapability], {
    'organization.search': async (input, context) => {
      dispatched.push({ input, organizationId: context.organizationId });
      return { records: ['record-1'] };
    },
  });
  let turn = 0;
  const adapter = {
    provider: 'fake',
    async complete(request) {
      turn += 1;
      if (turn === 1) {
        assert.equal(request.tools[0].function.name, 'organization.search');
        return { content: '', model: 'test-model', provider: 'fake',
          toolCalls: [{ id: 'call-1', name: 'organization.search', arguments: JSON.stringify({ query: 'inventory' }) }] };
      }
      assert.equal(request.messages.at(-1).role, 'tool');
      return { content: 'Found one relevant record.', model: 'test-model', provider: 'fake' };
    },
  };
  const result = await runEllieReasoning({
    adapter, model: 'test-model', systemPrompt: 'You are Ellie.', userPrompt: 'Find inventory records.',
    registry, context: { organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['organization.read']) },
  });
  assert.equal(result.content, 'Found one relevant record.');
  assert.equal(result.toolCallsExecuted, 1);
  assert.deepEqual(dispatched, [{ input: { query: 'inventory' }, organizationId: 'org-1' }]);
});

test('unregistered and unauthorized tool requests fail closed', async () => {
  const registry = new EllieCapabilityRegistry([readCapability], {
    'organization.search': async () => ({ leaked: true }),
  });
  assert.equal((await registry.invoke('system.drop_database', {}, {
    organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['*']),
  })).status, 'DENIED');
  assert.equal((await registry.invoke('organization.search', { query: 'x' }, {
    organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(),
  })).errorCode, 'ELLIE_CAPABILITY_PERMISSION_DENIED');
});


test('approval callback cannot report a mutation as successfully executed', async () => {
  const registry = new EllieCapabilityRegistry([mutationCapability], {}, async () => ({
    status: 'SUCCEEDED',
    output: { workItemId: 'work-1' },
  }));
  const result = await registry.invoke('work.create', { query: 'create task' }, {
    organizationId: 'org-1', actorId: 'actor-1', permissions: new Set(['work.create']),
  });
  assert.equal(result.status, 'DENIED');
  assert.equal(result.errorCode, 'ELLIE_APPROVAL_CALLBACK_CANNOT_EXECUTE_MUTATION');
});
