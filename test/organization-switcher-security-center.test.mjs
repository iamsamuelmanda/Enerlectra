import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('organisation switcher is interactive and selects only discovered memberships', async () => {
  const ui = await read('client/src/pages/Console.tsx');
  assert.match(ui, /aria-haspopup="menu"/);
  assert.match(ui, /organizations\.map\(org =>/);
  assert.match(ui, /selectOrganization\(org\.id\)/);
  assert.match(ui, /setActiveOrganizationId\(id\)/);
  assert.match(ui, /setQueue\(\[\]\)/);
  assert.match(ui, /setContext\(null\)/);
  assert.doesNotMatch(ui, /Private organisation/);
  assert.match(ui, /\['security', 'Security'/);
  assert.match(ui, /requestId !== queueRequest\.current|queueRequest\.current !== requestId/);
  assert.match(ui, /requestId !== customerRequest\.current|customerRequest\.current !== requestId/);
  assert.match(ui, /requestId !== contextRequest\.current|contextRequest\.current !== requestId/);
  assert.match(ui, /requestId !== capabilityRequest\.current|capabilityRequest\.current !== requestId/);
});

test('security overview is tenant-resolved and permission-gated', async () => {
  const route = await read('server/src/routes/organizationSecurity.ts');
  assert.match(route, /createTenantContextResolver\(authDb\)/);
  assert.match(route, /organizationId: req\.header\('x-organization-id'\)/);
  assert.match(route, /organization\.manage/);
  assert.match(route, /organization\.members\.manage/);
  assert.match(route, /audit\.read/);
  assert.match(route, /\.eq\('organization_id', tenant\.organizationId\)/);
  assert.match(route, /scope: 'ORGANIZATION_CONFIGURATION_AND_RECORDED_ACTIVITY'/);
  assert.match(route, /not a penetration test/);
});

test('security overview links only to existing permission-scoped settings', async () => {
  const ui = await read('client/src/components/OrganizationSecurityCenter.tsx');
  const consoleSource = await read('client/src/pages/Console.tsx');
  assert.match(ui, /onNavigate\('people'\)/);
  assert.match(ui, /onNavigate\('audit'\)/);
  assert.match(ui, /onNavigate\('sessions'\)/);
  assert.match(consoleSource, /settingsSection === 'security' \? <OrganizationSecurityCenter/);
});
