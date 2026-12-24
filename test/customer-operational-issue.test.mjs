import test from 'node:test';
import assert from 'node:assert/strict';
import { createCustomerOperationalIssue } from '../server/src/services/customerOperationalIssues.js';

function mockDb() {
  const rpcCalls = [];
  const auditCalls = [];
  return {
    rpcCalls,
    auditCalls,
    rpc: async (name, args) => {
      rpcCalls.push({ name, args });
      return {
        data: [{
          observation_id: 'observation-1',
          event_id: 'event-1',
          situation_id: 'situation-1',
          work_item_id: 'work-item-1',
        }],
        error: null,
      };
    },
    from: (table) => ({
      insert: async (record) => {
        auditCalls.push({ table, record });
        return { error: null };
      },
    }),
  };
}

test('customer operational issue service delegates atomically to the tenant-scoped DB transaction and records its audit event', async () => {
  const db = mockDb();
  const tenant = {
    actorId: 'actor-1',
    organizationId: 'org-1',
    membershipId: 'membership-1',
    roles: ['OPERATOR'],
    permissions: ['situation.manage', 'work.execute', 'work.assign'],
    correlationId: 'corr-1',
    requestId: 'req-1',
    source: 'web',
    operatingContext: {
      profileId: 'profile-1',
      profileName: 'Test profile',
      profileConfiguration: {},
            capabilities: ['FIELD_SERVICE', 'CUSTOMER_SUPPORT'],
      capabilityConfiguration: {},
      policies: {},
    },
  };

  const result = await createCustomerOperationalIssue(db, tenant, {
    title: 'Pump stopped providing service',
    summary: 'Customer reports pump stopped after initially working.',
    customerId: 'customer-1',
    siteId: 'site-1',
    assetId: 'asset-1',
    observationValue: { report: 'pump stopped' },
    assignedActorId: 'actor-2',
    idempotencyKey: 'issue-1',
  });

  assert.deepEqual(result, {
    observationId: 'observation-1',
    eventId: 'event-1',
    situationId: 'situation-1',
    workItemId: 'work-item-1',
  });

  assert.equal(db.rpcCalls.length, 1);
  assert.equal(db.rpcCalls[0].name, 'create_customer_operational_issue');
  assert.equal(db.rpcCalls[0].args.p_organization_id, 'org-1');
  assert.equal(db.rpcCalls[0].args.p_actor_id, 'actor-1');
  assert.equal(db.rpcCalls[0].args.p_assigned_actor_id, 'actor-2');
  assert.equal(db.rpcCalls[0].args.p_idempotency_key, 'issue-1');
  assert.equal(db.rpcCalls[0].args.p_recommendation_type, 'OPERATIONAL_INVESTIGATION');
  assert.match(db.rpcCalls[0].args.p_recommendation_summary, /evidence|operational step/i);
  assert.deepEqual(db.rpcCalls[0].args.p_recommendation_context.capabilities, ['FIELD_SERVICE', 'CUSTOMER_SUPPORT']);

  assert.equal(db.auditCalls.length, 1);
  assert.equal(db.auditCalls[0].table, 'audit_records');
  assert.equal(db.auditCalls[0].record.organization_id, 'org-1');
  assert.equal(db.auditCalls[0].record.actor_id, 'actor-1');
  assert.equal(db.auditCalls[0].record.action, 'OPERATIONAL_ISSUE_CREATED');
  assert.equal(db.auditCalls[0].record.resource_id, 'situation-1');
  assert.equal(db.auditCalls[0].record.outcome, 'SUCCESS');
});

test('customer operational issue service rejects an invalid database transaction result without writing an audit record', async () => {
  const auditCalls = [];
  const db = {
    rpc: async () => ({
      data: [{ observation_id: 'only-one-id' }],
      error: null,
    }),
    from: (table) => ({
      insert: async (record) => {
        auditCalls.push({ table, record });
        return { error: null };
      },
    }),
  };

  await assert.rejects(
    createCustomerOperationalIssue(db, {
      actorId: 'actor-1',
      organizationId: 'org-1',
      membershipId: 'membership-1',
      roles: ['OPERATOR'],
      permissions: ['situation.manage', 'work.execute'],
      correlationId: 'corr-1',
      requestId: 'req-1',
      source: 'web',
      operatingContext: {
        profileId: 'profile-1',
        profileName: 'Test profile',
        profileConfiguration: {},
                capabilities: ['FIELD_SERVICE', 'CUSTOMER_SUPPORT'],
        capabilityConfiguration: {},
        policies: {},
      },
    }, {
      title: 'Invalid result test',
      observationValue: { report: 'test' },
    }),
    /invalid result/,
  );

  assert.equal(auditCalls.length, 0);
});
