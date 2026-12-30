import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { discoverWorkspaceCapabilityRegistry } from '../server/src/services/workspaceCapabilityDiscovery.ts';
import { getOrganizationCapabilityActivation } from '../server/src/services/organizationCapabilityRegistry.ts';

test('readiness reflects the workflows already available in the workspace', async () => {
  const activation = getOrganizationCapabilityActivation(['SITE_MANAGEMENT','MAINTENANCE','CUSTOMER_MANAGEMENT']);
  const site = activation.find(item => item.key === 'SITE_MANAGEMENT');
  const maintenance = activation.find(item => item.key === 'MAINTENANCE');
  const relationships = activation.find(item => item.key === 'CUSTOMER_MANAGEMENT');
  const collections = activation.find(item => item.key === 'COLLECTIONS');
  const support = activation.find(item => item.key === 'CUSTOMER_SUPPORT');
  const contracts = activation.find(item => item.key === 'CONTRACT_MANAGEMENT');
  const warranty = activation.find(item => item.key === 'WARRANTY');
  assert.equal(site.state, 'AVAILABLE');
  assert.deepEqual(site.missingWorkflows, []);
  assert.ok(site.supportedWorkflows.some(item => item.includes('service history')));
  assert.equal(maintenance.state, 'AVAILABLE');
  assert.deepEqual(maintenance.missingWorkflows, []);
  assert.ok(maintenance.supportedWorkflows.some(item => item.includes('recurring maintenance')));
  assert.equal(relationships.state, 'AVAILABLE');
  assert.deepEqual(relationships.missingWorkflows, []);
  assert.ok(relationships.supportedWorkflows.some(item => item.includes('reusable groups')));
  assert.equal(collections.state, 'PARTIAL');
  assert.deepEqual(collections.missingWorkflows, ['send automatic payment reminders to customers']);
  assert.ok(collections.supportedWorkflows.some(item => item.includes('in workspace follow-up reminders')));
  assert.ok(collections.supportedWorkflows.some(item => item.includes('overdue')));
  assert.equal(support.state, 'PARTIAL');
  assert.deepEqual(support.missingWorkflows, ['send and sync messages automatically across connected channels']);
  assert.ok(support.supportedWorkflows.some(item => item.includes('first recorded reply')));
  assert.equal(contracts.state, 'PARTIAL');
  assert.ok(contracts.supportedWorkflows.some(item => item.includes('completion evidence')));
  assert.ok(contracts.supportedWorkflows.some(item => item.includes('amendments')));
  assert.ok(contracts.supportedWorkflows.some(item => item.includes('renew active agreements')));
  assert.deepEqual(contracts.missingWorkflows, ['send automatic deadline notifications to action owners','link agreement deliverables to project and service plans']);
  assert.ok(contracts.supportedWorkflows.some(item => item.includes('overdue and upcoming action dates')));
  assert.ok(warranty.supportedWorkflows.some(item => item.includes('create linked review work')));
  const operations = await readFile(new URL('../client/src/components/NativeDomainOperations.tsx', import.meta.url), 'utf8');
  assert.match(operations, /function collectionDueLabel\(/);
  assert.match(operations, /collectionDueLabel\(row\)/);
  assert.match(operations, /Overdue by '\+Math\.max\(1,Math\.floor/);
  assert.match(operations, /recordCustomerSupportResponse/);
  assert.match(operations, /First reply recorded/);
  const customerExperience = await readFile(new URL('../client/src/components/CustomerExperience.tsx', import.meta.url), 'utf8');
  const consolePage = await readFile(new URL('../client/src/pages/Console.tsx', import.meta.url), 'utf8');
  assert.match(customerExperience, /updateCustomerGroups/);
  assert.match(consolePage, /Filter by group/);
});

test('monitoring readiness includes durable alert to work handoff but keeps provider work partial', async () => {
  const activation = getOrganizationCapabilityActivation(['MONITORING']);
  const monitoring = activation.find(item => item.key === 'MONITORING');
  assert.equal(monitoring.state, 'PARTIAL');
  assert.ok(monitoring.supportedWorkflows.some(item => item.includes('linked follow-up work item')));
  assert.deepEqual(monitoring.missingWorkflows, ['receive live equipment readings', 'choose which alerts to receive']);
});

test('one registry combines native Enerlectra and connected provider capabilities', () => {
  const registry = discoverWorkspaceCapabilityRegistry(
    ['CUSTOMER_MANAGEMENT', 'INSTALLATION'],
    [{
      id: '123e4567-e89b-42d3-a456-426614174010',
      provider_key: 'GOOGLE_WORKSPACE',
      credential_ciphertext: 'fixture-encrypted-credential',
      connector_key: 'GOOGLE_WORKSPACE',
      display_name: 'Operations Gmail',
      status: 'ACTIVE',
      sync_status: 'HEALTHY',
      last_sync_at: '2026-11-19T12:00:00Z',
      access_scopes: { read: true },
      configuration: { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
    }],
    ['relationship.read', 'customer.read', 'work.read', 'communication.read'],
  );

  const customer = registry.entries.find(entry => entry.kind === 'NATIVE' && entry.key === 'CUSTOMER_MANAGEMENT');
  const installation = registry.entries.find(entry => entry.kind === 'NATIVE' && entry.key === 'INSTALLATION');
  const gmail = registry.entries.find(entry => entry.kind === 'CONNECTED' && entry.key === 'google.gmail');
  assert.equal(customer.enabled, true);
  assert.equal(customer.label, 'Customers');
  assert.equal(customer.readiness, 'AVAILABLE');
  assert.equal(installation.enabled, true);
  assert.equal(installation.label, 'Installations');
  assert.equal(installation.readiness, 'AVAILABLE');
  assert.ok(installation.supportedWorkflows.some(workflow => workflow.includes('checklist steps')));
  assert.ok(installation.supportedWorkflows.some(workflow => workflow.includes('customer handover')));
  assert.ok(installation.supportedWorkflows.some(workflow => workflow.includes('assign an active team')));
  assert.deepEqual(installation.missingWorkflows, []);
  assert.equal(gmail.enabled, true);
  assert.equal(gmail.connectionId, '123e4567-e89b-42d3-a456-426614174010');
  assert.ok(registry.nativeCapabilities.length >= 2);
  assert.ok(registry.nativeCapabilities.some(entry => entry.key === 'CUSTOMER_MANAGEMENT'));
  assert.ok(registry.nativeCapabilities.some(entry => entry.key === 'INSTALLATION'));
  assert.equal(registry.connectedCapabilities.length, 1);
});

test('registry never invents connected capability availability from an inactive or unscoped connection', () => {
  const registry = discoverWorkspaceCapabilityRegistry(
    ['CUSTOMER_MANAGEMENT'],
    [{
      id: '123e4567-e89b-42d3-a456-426614174010',
      provider_key: 'GOOGLE_WORKSPACE',
      credential_ciphertext: 'fixture-encrypted-credential',
      display_name: 'Inactive Gmail',
      status: 'INACTIVE',
      sync_status: 'HEALTHY',
      last_sync_at: null,
      access_scopes: { read: true },
      configuration: { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
    }],
    ['customer.read', 'communication.read'],
  );
  assert.equal(registry.connectedCapabilities.length, 0);
  assert.equal(registry.entries.some(entry => entry.kind === 'CONNECTED'), false);
  assert.equal(registry.connections[0].readiness, 'NOT_AVAILABLE');
  assert.ok(registry.connections[0].missingRequirements.includes('CONNECTION_NOT_ACTIVE'));
});

test('native capability inventory is permission-filtered and preserves disabled state', () => {
  const registry = discoverWorkspaceCapabilityRegistry([], [], ['relationship.read']);
  assert.ok(registry.entries.some(entry => entry.key === 'CUSTOMER_MANAGEMENT' && entry.authorized));
  assert.ok(registry.entries.some(entry => entry.kind === 'NATIVE' && !entry.authorized && entry.access === 'RESTRICTED'));
  assert.equal(registry.entries[0].enabled, false);
});


test('connection inventory distinguishes a provider relationship from usable capabilities', () => {
  const registry = discoverWorkspaceCapabilityRegistry([], [{
    id: '123e4567-e89b-42d3-a456-426614174010',
    connector_key: 'GOOGLE_WORKSPACE',
    provider_key: 'GOOGLE_WORKSPACE',
    credential_ciphertext: 'fixture-encrypted-credential',
    display_name: 'Google Workspace',
    status: 'ACTIVE',
    sync_status: 'HEALTHY',
    last_sync_at: null,
    access_scopes: { read: true },
    configuration: { granted_provider_scopes: [] },
  }], ['organization.read']);
  assert.equal(registry.connections.length, 1);
  assert.equal(registry.connections[0].readiness, 'NOT_AVAILABLE');
  assert.ok(registry.connections[0].missingRequirements.includes('NO_CATALOGUE_CAPABILITY_AVAILABLE_FOR_CURRENT_SCOPES_AND_PERMISSIONS'));
});


test('a payment account with no screen of its own is not reported as a tool that stopped opening', () => {
  const pawapay = { id: '123e4567-e89b-42d3-a456-426614174011', connector_key: 'pawapay', provider_key: 'PAWAPAY_MOBILE_MONEY',
    credential_ciphertext: 'fixture-encrypted-credential', display_name: 'pawaPay', status: 'ACTIVE', sync_status: 'HEALTHY',
    last_sync_at: null, access_scopes: { read: true, proposed_write: false }, configuration: { account_verified: true } };
  const read = overrides => discoverWorkspaceCapabilityRegistry([], [{ ...pawapay, ...overrides }], ['organization.read']).connections[0];
  assert.equal(read({}).readiness, 'AVAILABLE');
  assert.deepEqual(read({}).missingRequirements, []);
  // Real faults still show.
  assert.equal(read({ status: 'ERROR' }).readiness, 'NOT_AVAILABLE');
  assert.equal(read({ credential_ciphertext: null }).readiness, 'PARTIAL');
});


test('connection details are hidden unless the actor has organisation or communication read access', () => {
  const registry = discoverWorkspaceCapabilityRegistry([], [{
    id: '123e4567-e89b-42d3-a456-426614174010',
    connector_key: 'GOOGLE_WORKSPACE',
    provider_key: 'GOOGLE_WORKSPACE',
    credential_ciphertext: 'fixture-encrypted-credential',
    display_name: 'Google Workspace',
    status: 'ACTIVE',
    sync_status: 'HEALTHY',
    last_sync_at: null,
    access_scopes: { read: true },
    configuration: {},
  }], ['work.read']);
  assert.equal(registry.connectionsVisible, false);
  assert.equal(registry.connections.length, 0);
});


test('a connected read capability remains authorised but is marked partial when sync health is degraded', () => {
  const registry = discoverWorkspaceCapabilityRegistry(
    [],
    [{
      id: '123e4567-e89b-42d3-a456-426614174010',
      connector_key: 'GOOGLE_WORKSPACE',
      provider_key: 'GOOGLE_WORKSPACE',
      credential_ciphertext: 'fixture-encrypted-credential',
      display_name: 'Google Workspace',
      status: 'ACTIVE',
      sync_status: 'FAILED',
      last_sync_at: null,
      access_scopes: { read: true },
      configuration: { granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly'] },
    }],
    ['communication.read'],
  );
  const gmail = registry.entries.find(entry => entry.kind === 'CONNECTED' && entry.key === 'google.gmail');
  assert.equal(gmail.authorized, true);
  assert.equal(gmail.access, 'READ');
  assert.equal(gmail.readiness, 'PARTIAL');
  assert.ok(gmail.missingWorkflows.includes('PROVIDER_SYNC_NOT_HEALTHY'));
});

test('Relationships supports party and customer operations with their respective read permissions', () => {
  const relationshipAccess = discoverWorkspaceCapabilityRegistry([], [], ['relationship.read']);
  const customerOnly = discoverWorkspaceCapabilityRegistry([], [], ['customer.read']);
  assert.equal(relationshipAccess.entries.find(entry => entry.key === 'CUSTOMER_MANAGEMENT').authorized, true);
  assert.equal(customerOnly.entries.find(entry => entry.key === 'CUSTOMER_MANAGEMENT').authorized, true);
});

test('native capability registry points to the capability environment, never a generic Work destination', () => {
  const registry = discoverWorkspaceCapabilityRegistry(['INSTALLATION','COMMISSIONING','MAINTENANCE'], [], ['work.read']);
  for (const entry of registry.nativeCapabilities.filter(item => item.enabled)) {
    assert.equal(entry.routeKey, '/workspace/capabilities');
  }
});


test('money work areas open for the owner and the finance role only',()=>{
  for(const permissions of [['payments.manage'],['organization.read','work.read']]){
    const registry=discoverWorkspaceCapabilityRegistry(['PAYMENT_RECONCILIATION','COLLECTIONS'],[],permissions);
    for(const key of ['PAYMENT_RECONCILIATION','COLLECTIONS']){
      const entry=registry.nativeCapabilities.find(item=>item.key===key);
      assert.equal(entry.requiredPermission,'payments.manage');
      assert.equal(entry.authorized,permissions.includes('payments.manage'));
    }
  }
});
