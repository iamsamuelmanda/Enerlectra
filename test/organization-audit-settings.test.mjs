import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('organisation audit history is tenant-scoped and requires audit.read', async () => {
  const route = await read('server/src/routes/organizationAudit.ts');
  assert.match(route, /tenant\.permissions\.includes\('audit\.read'\)/);
  assert.match(route, /\.eq\('organization_id', tenant\.organizationId\)/);
  assert.match(route, /\.order\('occurred_at', \{ ascending: false \}\)/);
  assert.match(route, /Math\.min\(100, Math\.max\(1/);
  assert.doesNotMatch(route, /\.select\([^\n]*metadata/);
});

test('audit history is exposed from Settings without weakening administration permissions', async () => {
  const consoleSource = await read('client/src/pages/Console.tsx');
  const componentSource = await read('client/src/components/OrganizationAuditSettings.tsx');
  assert.match(consoleSource, /\['audit', 'Activity log'/);
  assert.match(consoleSource, /settingsSection === 'audit' && permissions\.includes\('audit\.read'\)/);
  assert.match(consoleSource, /setPermissionLookup\(\{ scope: permissionScope, status: 'ready', permissions: result\.permissions/);
  assert.doesNotMatch(consoleSource, /queueResult\.permissions/);
  assert.match(consoleSource, /if \(session && organizationsReady && organizationId\) void loadOperatingContext\(\)/);
  assert.match(componentSource, /\/organization\/audit\?limit=50/);
  assert.match(componentSource, /actor_name/, 'each change names the person who made it');
  assert.doesNotMatch(componentSource, /Reference: \{record.correlation_id\}/, 'no internal reference IDs');
});
