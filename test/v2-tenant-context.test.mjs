import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantContextResolver, TenantContextError } from '../server/src/platform/tenant/resolver.ts';

function chain(data, error = null) {
  const value = {
    data,
    error,
    select() { return this; },
    is() { return this; },
    eq() { return this; },
    in() { return this; },
    maybeSingle() { return Promise.resolve({ data, error }); },
    then(resolve, reject) { return Promise.resolve({ data, error }).then(resolve, reject); },
  };
  return value;
}

function makeClient({
  user, actor, memberships, membershipRoles = [], permissions = [],
  profile = null, capabilities = [], policies = [], organization = { id: 'org-1', status: 'ACTIVE' },
}) {
  return {
    auth: {
      async getUser(token) {
        if (token !== 'valid-token') return { data: { user: null }, error: new Error('invalid') };
        return { data: { user }, error: null };
      },
    },
    from(table) {
      if (table === 'actors') return chain(actor);
      if (table === 'memberships') return chain(memberships);
      if (table === 'organizations') return chain(organization);
      if (table === 'membership_roles') return chain(membershipRoles);
      if (table === 'role_permissions') return chain(permissions.map((key) => ({ permissions: { key } })));
      if (table === 'operating_model_profiles') return chain(profile);
      if (table === 'organization_capabilities') return chain(capabilities);
      if (table === 'organization_policies') return chain(policies);
      throw new Error(`unexpected table: ${table}`);
    },
  };
}

const baseUser = { id: 'auth-user-1' };
const baseActor = { id: 'actor-1', auth_user_id: 'auth-user-1', status: 'ACTIVE' };
const baseMembership = {
  id: 'membership-1',
  organization_id: 'org-1',
  role_id: 'role-operator',
  status: 'ACTIVE',
};
const operatorRole = { role_id: 'role-operator', roles: { key: 'OPERATOR' } };

function resolveWith(client, requiredPermission) {
  return createTenantContextResolver(client).resolve({
    accessToken: 'valid-token',
    organizationId: 'org-1',
    correlationId: 'corr-1',
    requestId: 'req-1',
    source: 'web',
    requiredPermission,
  });
}

test('resolves authenticated user to verified tenant context using canonical membership roles', async () => {
  const context = await resolveWith(makeClient({
    user: baseUser,
    actor: baseActor,
    memberships: [baseMembership],
    membershipRoles: [operatorRole],
    permissions: ['organization.read', 'customer.read'],
  }));

  assert.deepEqual(context.roles, ['OPERATOR']);
  assert.deepEqual(context.permissions, ['customer.read', 'organization.read']);
  assert.equal(context.membershipId, 'membership-1');
});

test('aggregates permissions across every assigned role, not the primary compatibility pointer', async () => {
  const context = await resolveWith(makeClient({
    user: baseUser,
    actor: baseActor,
    // Compatibility pointer remains OPERATOR while OWNER is an additional assignment.
    memberships: [baseMembership],
    membershipRoles: [
      operatorRole,
      { role_id: 'role-owner', roles: { key: 'OWNER' } },
      { role_id: 'role-finance', roles: { key: 'FINANCE' } },
    ],
    permissions: [
      'organization.read',
      'work.execute',
      'organization.ownership.manage',
      'audit.read',
    ],
  }));

  assert.deepEqual(context.roles, ['FINANCE', 'OPERATOR', 'OWNER']);
  assert.ok(context.permissions.includes('organization.ownership.manage'));
  assert.ok(context.permissions.includes('work.execute'));
  assert.ok(context.permissions.includes('audit.read'));
});

test('does not infer roles or permissions from memberships.role_id when the canonical assignment is absent', async () => {
  await assert.rejects(
    () => resolveWith(makeClient({
      user: baseUser,
      actor: baseActor,
      memberships: [baseMembership],
      membershipRoles: [],
      permissions: ['organization.read', 'organization.ownership.manage'],
    })),
    (error) => error instanceof TenantContextError && error.code === 'ROLE_NOT_FOUND',
  );
});

test('rejects an unverified organization claim', async () => {
  const resolver = createTenantContextResolver(makeClient({
    user: baseUser, actor: baseActor, memberships: [], membershipRoles: [], permissions: [],
  }));
  await assert.rejects(
    () => resolver.resolve({
      accessToken: 'valid-token', organizationId: 'org-attacker',
      correlationId: 'corr-1', requestId: 'req-1', source: 'whatsapp',
    }),
    (error) => error instanceof TenantContextError && error.code === 'MEMBERSHIP_NOT_FOUND',
  );
});

test('rejects inactive actors', async () => {
  const resolver = createTenantContextResolver(makeClient({
    user: baseUser, actor: { ...baseActor, status: 'SUSPENDED' },
    memberships: [baseMembership], membershipRoles: [operatorRole], permissions: [],
  }));
  await assert.rejects(
    () => resolver.resolve({
      accessToken: 'valid-token', correlationId: 'corr-1',
      requestId: 'req-1', source: 'api',
    }),
    (error) => error instanceof TenantContextError && error.code === 'ACTOR_INACTIVE',
  );
});

test('rejects ambiguous organization context', async () => {
  const secondMembership = {
    ...baseMembership, id: 'membership-2', organization_id: 'org-2',
  };
  const resolver = createTenantContextResolver(makeClient({
    user: baseUser, actor: baseActor,
    memberships: [baseMembership, secondMembership],
    membershipRoles: [operatorRole], permissions: [],
  }));
  await assert.rejects(
    () => resolver.resolve({
      accessToken: 'valid-token', correlationId: 'corr-1',
      requestId: 'req-1', source: 'api',
    }),
    (error) => error instanceof TenantContextError && error.code === 'AMBIGUOUS_ORGANIZATION',
  );
});

test('resolves mixed operating context without changing authorization semantics', async () => {
  const context = await createTenantContextResolver(makeClient({
    user: baseUser, actor: baseActor, memberships: [baseMembership],
    membershipRoles: [operatorRole], permissions: ['organization.read', 'situation.manage'],
    profile: {
      id: 'profile-1', name: 'Mixed energy operator',
      configuration: { business_activities: ['INSTALLATION', 'MAINTENANCE', 'ENERGY_SERVICE'] },
    },
    capabilities: [
      { capability_key: 'INSTALLATION', status: 'ENABLED', configuration: {} },
      { capability_key: 'FIELD_SERVICE', status: 'ENABLED', configuration: { dispatch_window_hours: 24 } },
      { capability_key: 'PAYMENT_RECONCILIATION', status: 'DISABLED', configuration: {} },
      { capability_key: 'CONTRACT_MANAGEMENT', status: 'CONFIGURED', configuration: { template: 'standard' } },
    ],
    policies: [{ policy_key: 'fault_escalation_hours', value: 24 }],
  })).resolve({
    accessToken: 'valid-token', organizationId: 'org-1',
    correlationId: 'corr-mixed', requestId: 'req-mixed', source: 'api',
  });

  assert.deepEqual(context.operatingContext.capabilities, ['INSTALLATION', 'FIELD_SERVICE']);
  assert.equal(context.operatingContext.capabilities.includes('CONTRACT_MANAGEMENT'), false);
  assert.equal(context.operatingContext.capabilityConfiguration.CONTRACT_MANAGEMENT, undefined);
  assert.equal(context.operatingContext.capabilityStatuses.CONTRACT_MANAGEMENT, 'CONFIGURED');
  assert.equal(context.operatingContext.capabilityStatuses.PAYMENT_RECONCILIATION, 'DISABLED');
  assert.deepEqual(context.operatingContext.capabilityConfiguration.FIELD_SERVICE, { dispatch_window_hours: 24 });
  assert.deepEqual(context.operatingContext.policies, { fault_escalation_hours: 24 });
});

test('confirmed absence of action authorization is returned without reading operating settings', async () => {
  const client = makeClient({
    user: baseUser, actor: baseActor, memberships: [baseMembership],
    membershipRoles: [operatorRole], permissions: ['action.create'],
  });
  const from = client.from.bind(client);
  const requested = [];
  client.from = (table) => {
    requested.push(table);
    if (table === 'organization_capabilities') return chain(null, { message: 'network unavailable' });
    return from(table);
  };
  await assert.rejects(() => resolveWith(client, 'action.authorize'), {
    message: 'MISSING_PERMISSION:action.authorize',
  });
  assert.ok(requested.includes('role_permissions'));
  for (const table of ['operating_model_profiles', 'organization_capabilities', 'organization_policies']) {
    assert.ok(!requested.includes(table));
  }
});

test('a failed permission lookup is not treated as a confirmed denial or allowed through', async () => {
  const client = makeClient({
    user: baseUser, actor: baseActor, memberships: [baseMembership],
    membershipRoles: [operatorRole], permissions: ['action.authorize'],
  });
  const from = client.from.bind(client);
  client.from = (table) => table === 'role_permissions' ? chain(null, { message: 'network unavailable' }) : from(table);
  await assert.rejects(() => resolveWith(client, 'action.authorize'), /Tenant permission lookup failed/);
});

test('an authorized action still receives operating settings', async () => {
  const context = await resolveWith(makeClient({
    user: baseUser, actor: baseActor, memberships: [baseMembership],
    membershipRoles: [operatorRole], permissions: ['action.authorize'],
    capabilities: [{ capability_key: 'MONITORING', status: 'ENABLED', configuration: {} }],
  }), 'action.authorize');
  assert.deepEqual(context.permissions, ['action.authorize']);
  assert.deepEqual(context.operatingContext.capabilities, ['MONITORING']);
});

test('settings can read disabled capability configuration from the same authoritative read, only for managers', async () => {
  for (const [manage, optIn] of [[true, true], [true, false], [false, true]]) {
    const client = makeClient({
      user: baseUser, actor: baseActor, memberships: [baseMembership],
      membershipRoles: [operatorRole], permissions: manage ? ['organization.manage'] : ['organization.read'],
      capabilities: [
        { capability_key: 'FIELD_SERVICE', status: 'ENABLED', configuration: { dispatch_window_hours: 24 } },
        { capability_key: 'CONTRACT_MANAGEMENT', status: 'DISABLED', configuration: { template: 'standard' } },
      ],
    });
    const original = client.from.bind(client);
    let capabilityReads = 0;
    client.from = table => { if (table === 'organization_capabilities') capabilityReads++; return original(table); };
    const result = await createTenantContextResolver(client).resolve({
      accessToken: 'valid-token', organizationId: 'org-1', requestId: 'r', correlationId: 'c',
      source: 'api', includeDisabledCapabilityConfigurationForManage: optIn,
    });
    assert.equal(capabilityReads, 1);
    assert.deepEqual(result.operatingContext.capabilities, ['FIELD_SERVICE']);
    assert.deepEqual(result.operatingContext.capabilityConfiguration.CONTRACT_MANAGEMENT,
      manage && optIn ? { template: 'standard' } : undefined);
  }
});

test('a confirmed timeout reading monitoring capability recovers once without repeating other authority lookups', async () => {
  const client = makeClient({ user:baseUser, actor:baseActor, memberships:[baseMembership],membershipRoles:[operatorRole], permissions:['monitoring.read'], capabilities:[{ capability_key:'MONITORING', status:'ENABLED',configuration:{} }] });
  const original=client.from.bind(client), reads=[]; let pauses=0;
  client.from=table=>{
    reads.push(table);
    if(table==='organization_capabilities' && reads.filter(x=>x===table).length===1) return chain(null,{code:'57014',message:'canceling statement due to statement timeout'});
    return original(table);
  };
  const context=await createTenantContextResolver(client,async()=>{pauses++;}).resolve({accessToken:'valid-token',organizationId:'org-1',requestId:'r',correlationId:'c',source:'api'});
  assert.deepEqual(context.operatingContext.capabilities,['MONITORING']);
  assert.deepEqual(context.permissions,['monitoring.read']);
  assert.equal(pauses,1);
  assert.equal(reads.filter(x=>x==='organization_capabilities').length,2);
  for(const table of ['actors','memberships','organizations','membership_roles','role_permissions','operating_model_profiles','organization_policies']) assert.equal(reads.filter(x=>x===table).length,1,table);
});

test('operating setting timeout recovery is bounded and never converts cancellation or denied access into a grant',async()=>{
  for(const [error, expected] of [
    [{code:'57014',message:'canceling statement due to statement timeout'},2],
    [{code:'57014',message:'canceling statement due to user request'},1],
    [{code:'42501',message:'permission denied'},1],
    [{code:'',message:'fetch failed'},1],
  ]){
    const client=makeClient({user:baseUser,actor:baseActor,memberships:[baseMembership],membershipRoles:[operatorRole],permissions:['monitoring.read']});
    const original=client.from.bind(client);let attempts=0,pauses=0;
    client.from=table=>{if(table==='organization_capabilities'){attempts++;return chain(null,error);}return original(table);};
    await assert.rejects(()=>createTenantContextResolver(client,async()=>{pauses++;}).resolve({accessToken:'valid-token',organizationId:'org-1',requestId:'r',correlationId:'c',source:'api'}),/Tenant capability lookup failed/);
    assert.equal(attempts,expected);assert.equal(pauses,expected-1);
  }
});
