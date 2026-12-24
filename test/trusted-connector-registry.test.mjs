import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolveTrustedConnector } from '../server/src/services/trustedConnectorRegistry.ts';

function queryDb(result) {
  const calls = [];
  const query = {
    select(columns) { calls.push(['select', columns]); return this; },
    eq(column, value) { calls.push(['eq', column, value]); return this; },
    maybeSingle() { calls.push(['maybeSingle']); return Promise.resolve(result); },
  };
  return { calls, from(table) { calls.push(['from', table]); return query; } };
}

test('tenant identity is resolved from a stored credential digest, not request fields', async () => {
  const credential = 'test-connector-secret-with-at-least-32-bytes';
  const digest = createHash('sha256').update(credential, 'utf8').digest('hex');
  const db = queryDb({ data: {
    id: 'connection-1',
    organization_id: 'org-trusted',
    connector_key: 'erp.webhook',
    provider_key: 'generic-webhook',
    configuration: { region: 'africa' },
    status: 'ACTIVE',
  }, error: null });
  const resolved = await resolveTrustedConnector(db, credential);
  assert.equal(db.calls[0][1], 'integration_connections');
  assert.ok(db.calls.some(call => call[1] === 'credential_digest' && call[2] === digest));
  assert.deepEqual(resolved, {
    connectionId: 'connection-1',
    organizationId: 'org-trusted',
    connectorKey: 'erp.webhook',
    providerKey: 'generic-webhook',
    configuration: { region: 'africa' },
    fieldMappings: {},
    accessScopes: { read: false, proposed_write: false, execute: false },
  });
});

test('unknown, revoked or suspended credentials fail closed', async () => {
  await assert.rejects(resolveTrustedConnector(queryDb({ data: null, error: null }), 'a'.repeat(40)), /CONNECTOR_AUTHENTICATION_FAILED/);
  await assert.rejects(resolveTrustedConnector(queryDb({ data: { status: 'SUSPENDED' }, error: null }), 'b'.repeat(40)), /CONNECTOR_AUTHENTICATION_FAILED/);
});

test('short credentials and registry errors fail closed', async () => {
  await assert.rejects(resolveTrustedConnector(queryDb({ data: null, error: null }), 'short'), /INVALID_CONNECTOR_CREDENTIAL/);
  await assert.rejects(resolveTrustedConnector(queryDb({ data: null, error: new Error('db down') }), 'c'.repeat(40)), /CONNECTOR_AUTHENTICATION_FAILED/);
});
