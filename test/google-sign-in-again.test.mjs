import test from 'node:test';
import assert from 'node:assert/strict';
import { syncIntegrationConnection } from '../server/src/services/integrationSyncWorker.ts';
import { googleWorkspaceAdapter } from '../server/src/services/googleWorkspaceAdapter.ts';
import { encryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';
import { discoverWorkspaceCapabilityRegistry, canCheckSavedGmail } from '../server/src/services/workspaceCapabilityDiscovery.ts';
import { connectionStatusLabel, connectionStatusDetail } from '../client/src/lib/connection-status.ts';

process.env.BYOC_CREDENTIAL_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const READ = 'https://www.googleapis.com/auth/gmail.readonly', SEND = 'https://www.googleapis.com/auth/gmail.send';
const connection = extra => ({ id: 'c1', organization_id: 'o1', provider_key: 'GOOGLE_WORKSPACE', connector_key: 'google', display_name: 'Google', status: 'ACTIVE',
  sync_status: 'HEALTHY', last_error_code: null, last_sync_at: '2026-12-16T17:00:00Z', access_scopes: { read: true },
  configuration: { granted_provider_scopes: [READ, SEND], provider_identity: { subject: 's', email: 'ops@example.invalid', email_verified: true }, gmail_send_authorized_subject: 's' },
  credential_ciphertext: encryptConnectorCredentials({ access_token: 'old', refresh_token: 'r', scope: READ, expires_at: 1 }), ...extra });

async function sync(tokenReply) {
  const row = connection(), updates = [], original = globalThis.fetch, warn = console.warn;
  const db = { from(table) {
    const filters = {}; let value = null;
    const q = { select: () => q, eq(k, v) { filters[k] = v; return q; }, maybeSingle: async () => ({ data: row, error: null }),
      insert() { assert.fail('no run starts without a working sign-in'); }, update(v) { value = v; return q; },
      then(resolve) { updates.push({ table, value, filters }); return Promise.resolve({ error: null }).then(resolve); } };
    return q;
  } };
  globalThis.fetch = async url => String(url).includes('oauth2.googleapis.com/token') ? tokenReply() : new Response('{}', { status: 401 });
  console.warn = () => {};
  try { await assert.rejects(syncIntegrationConnection(db, 'c1', { GOOGLE_WORKSPACE: googleWorkspaceAdapter }, { resourceKey: 'gmail_messages' }), error => { updates.code = error.message; return true; }); }
  finally { globalThis.fetch = original; console.warn = warn; }
  return { updates, row };
}

test('when Google ends the permission, the account says so instead of staying ready', async () => {
  const { updates, row } = await sync(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  assert.equal(updates.code, 'GOOGLE_REFRESH_FAILED');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].value.sync_status, 'ERROR');
  assert.equal(updates[0].value.last_error_code, 'GOOGLE_REFRESH_FAILED');
  assert.equal(updates[0].value.last_sync_at, undefined, 'the last real check keeps its own time');
  assert.deepEqual(updates[0].filters, { id: 'c1', organization_id: 'o1', credential_ciphertext: row.credential_ciphertext }, 'only the permission that failed is marked');
});

test('a slow Google or a fault on our side never asks the person to sign in again', async () => {
  for (const [reply, code] of [
    [() => new Response('', { status: 503 }), 'PROVIDER_UNAVAILABLE'],
    [() => { throw new TypeError('fetch failed'); }, 'PROVIDER_UNAVAILABLE'],
    [() => new Response('', { status: 429 }), 'RATE_LIMITED'],
    [() => Response.json({ error: 'invalid_client' }, { status: 401 }), 'GOOGLE_TOKEN_EXCHANGE_FAILED'],
  ]) {
    const { updates } = await sync(reply);
    assert.equal(updates.code, code);
    assert.equal(updates.length, 0, code + ' must not change the account');
  }
});

test('saved email stays readable while Google waits for a new sign-in, and sending is off', () => {
  const broken = connection({ sync_status: 'ERROR', last_error_code: 'GOOGLE_REFRESH_FAILED', has_saved_gmail: true });
  assert.equal(canCheckSavedGmail(broken), true);
  const seen = discoverWorkspaceCapabilityRegistry([], [broken], ['communication.read', 'communication.send', 'organization.read', 'organization.manage']);
  const gmail = seen.connectedCapabilities.find(item => item.key === 'google.gmail');
  assert.equal(gmail.savedOnly, true); assert.equal(gmail.signInNeeded, true); assert.equal(gmail.canReply, false);
  assert.equal(seen.connections[0].signInNeeded, true);
  assert.equal(seen.entries.find(item => item.key === 'google.gmail').signInNeeded, true, 'Home shows one message, not two');
  assert.equal(canCheckSavedGmail({ ...broken, last_error_code: 'SOMETHING_ELSE' }), false);
  const well = discoverWorkspaceCapabilityRegistry([], [connection()], ['communication.read', 'organization.read', 'organization.manage']);
  assert.equal(well.connections[0].signInNeeded, undefined);
  assert.equal(connectionStatusLabel(broken), 'Google access ended');
  assert.match(connectionStatusDetail(broken), /new email isn’t coming in/);
});
