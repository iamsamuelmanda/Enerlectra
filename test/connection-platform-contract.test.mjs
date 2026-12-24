import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTOR_AUTH_STRATEGIES,
  CONNECTION_STATES,
  CAPABILITY_STATES,
} from '../server/src/services/integrationConnectorContract.ts';

test('provider-neutral authentication strategies remain distinct and extensible', () => {
  assert.deepEqual(CONNECTOR_AUTH_STRATEGIES, [
    'OAUTH2', 'API_KEY', 'CLIENT_CERTIFICATE', 'SERVICE_ACCOUNT',
    'SIGNED_WEBHOOK', 'FILE_IMPORT', 'MANUAL_LINK', 'CUSTOM',
  ]);
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('OAUTH2'));
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('API_KEY'));
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('CLIENT_CERTIFICATE'));
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('SERVICE_ACCOUNT'));
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('SIGNED_WEBHOOK'));
  assert.ok(CONNECTOR_AUTH_STRATEGIES.includes('FILE_IMPORT'));
});

test('connection lifecycle and capability readiness are independent dimensions', () => {
  assert.ok(CONNECTION_STATES.includes('CONNECTED'));
  assert.ok(CONNECTION_STATES.includes('REAUTHORIZATION_REQUIRED'));
  assert.ok(CAPABILITY_STATES.includes('AVAILABLE'));
  assert.ok(CAPABILITY_STATES.includes('CONSENT_REQUIRED'));
  assert.ok(CAPABILITY_STATES.includes('PLANNED'));
  assert.ok(CAPABILITY_STATES.includes('VERIFICATION_REQUIRED'));
  // A connected provider can legitimately have capabilities in different states.
  const google = {
    connection: 'CONNECTED',
    capabilities: { gmail: 'AVAILABLE', drive: 'CONSENT_REQUIRED', sheets: 'PLANNED' },
  };
  assert.equal(google.connection, 'CONNECTED');
  assert.deepEqual(Object.values(google.capabilities), ['AVAILABLE', 'CONSENT_REQUIRED', 'PLANNED']);
});
