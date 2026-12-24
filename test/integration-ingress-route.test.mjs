import test from 'node:test';
import assert from 'node:assert/strict';

test('integration ingress route is mounted behind credential authentication and rate limiting', async () => {
  const fs = await import('node:fs/promises');
  const route = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  const root = await fs.readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  assert.match(route, /resolveTrustedConnector\(serviceDb, match\[1\]\)/);
  assert.match(route, /receiveIntegrationEvent\(serviceDb/);
  assert.match(route, /rateLimit\(/);
  assert.match(route, /createHmac\('sha256'/);
  assert.match(route, /timingSafeEqual\(/);
  assert.match(route, /5 \* 60 \* 1000/);
  assert.match(route, /x-enerlectra-signature/);
  assert.match(route, /x-enerlectra-timestamp/);
  assert.match(route, /rawBody/);
  assert.match(route, /Buffer\.concat\(\[signedPrefix, raw\]\)/);
  assert.match(route, /JSON\.stringify\(req\.body\)/);
  assert.match(route, /status\(401\)/);
  assert.match(root, /createIntegrationIngressRouter/);
  assert.match(root, /app\.use\('\/api\/integrations'/);
});

test('webhook ingress derives tenant and connector from the registry, not request body', async () => {
  const fs = await import('node:fs/promises');
  const route = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(route, /organizationId: connector\.organizationId/);
  assert.match(route, /connectorKey: connector\.connectorKey/);
  assert.doesNotMatch(route, /organizationId: body\./);
  assert.doesNotMatch(route, /connectorKey: body\./);
});

test('WhatsApp webhook does not acknowledge actionable events without a routable tenant connection', async () => {
  const fs = await import('node:fs/promises');
  const route = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(route, /let unresolvedEvents = 0/);
  assert.match(route, /const hasEvents =/);
  assert.match(route, /const coexistenceField = \['history', 'smb_app_state_sync', 'smb_message_echoes'\]/);
  assert.match(route, /if \(!phoneId && !\(coexistenceField && wabaId\)\)[\s\S]*?if \(hasEvents\) unresolvedEvents \+= 1/);
  assert.match(route, /if \(unresolvedEvents > 0\)[\s\S]*?return res\.sendStatus\(503\)/);
  assert.match(route, /last_event_at: eventAt, last_error_code: null/);
});


test('WhatsApp webhook tenant routing binds phone-number events to the configured WABA too', async () => {
  const fs = await import('node:fs/promises');
  const route = await fs.readFile(new URL('../server/src/routes/integrationIngress.ts', import.meta.url), 'utf8');
  assert.match(route, /const configuredWabaId = typeof configuration\.waba_id === 'string' \? configuration\.waba_id : null/);
  assert.match(route, /if \(configuredWabaId && \(!wabaId \|\| configuredWabaId !== wabaId\)\) return false/);
  assert.match(route, /const supportedField = field === 'messages' \|\| \['history', 'smb_app_state_sync', 'smb_message_echoes'\]\.includes\(field\)/);
  assert.match(route, /if \(!supportedField && hasEvents\)[\s\S]*?unresolvedEvents \+= 1/);
});
