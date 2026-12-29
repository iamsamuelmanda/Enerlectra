import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('role catalogue is tenant-authorized and reads canonical role-permission relations', async () => {
  const route = await read('server/src/routes/organizationMembers.ts');
  const contextRoute = await read('server/src/routes/organizationContext.ts');
  assert.match(route, /router\.get\('\/roles'/);
  assert.match(route, /tenant\.permissions\.includes\('organization\.manage'\)/);
  assert.match(route, /from\('roles'\)/);
  assert.match(route, /from\('permissions'\)/);
  assert.match(route, /from\('role_permissions'\)/);
  assert.match(contextRoute, /select\('capability_key,status,configuration'\)/);
  assert.match(contextRoute, /capabilityStatuses: Object\.fromEntries/);
  assert.match(contextRoute, /capabilityConfiguration: Object\.fromEntries/);
  assert.match(contextRoute, /includeDisabledConfiguration \|\| row\.status === 'ENABLED'/);
  const contextResolver = await read('server/src/platform/tenant/resolver.ts');
  const getContext = contextRoute.slice(contextRoute.indexOf("router.get('/'"), contextRoute.indexOf("router.put('/'"));
  assert.match(getContext, /tenant\(req, true\)/);
  assert.doesNotMatch(getContext, /loadCapabilitySettings\(/, 'GET must reuse the verified resolver read');
  assert.match(contextResolver, /input\.includeDisabledCapabilityConfigurationForManage && permissions\.includes\('organization\.manage'\)/);
  assert.match(contextRoute, /loadCapabilitySettings\(t\.organizationId, true\)/);
});

test('Workspace exposes roles and receipt-only notification reads', async () => {
  const people = await read('client/src/components/PeopleTeamsSettings.tsx');
  const notifications = await read('client/src/lib/workspace-notifications.ts');
  const consoleSource = await read('client/src/pages/Console.tsx');
  assert.match(people, /Role permissions/);
  assert.match(people, /people<\{\s*roles:\s*RoleDefinition\[\]\s*\}>\('\/roles'\)/);
  assert.match(people, /request<T>\(\{\s*organizationId,\s*userId\s*\},\s*path,\s*init\)/);
  assert.match(people, /'X-Organization-ID':\s*scope\.organizationId/);
  assert.match(notifications, /\/intelligence\/ellie\/notifications/);
  assert.match(notifications, /\/read/);
  // Work areas: every area can be switched on (none is disabled because a task is still coming),
  // each row is a switch that says On or Off, and the groups match Home.
  assert.doesNotMatch(consoleSource, /<button disabled title="Not available yet">/);
  assert.match(consoleSource, /capabilitySelectionPayload/);
  assert.match(consoleSource, /aria-pressed=\{selected\}/);
  assert.match(consoleSource, /\{selected\?'On':'Off'\}/);
  const taxonomy=await read('client/src/lib/work-area-taxonomy.ts');
  assert.match(consoleSource,/WORK_AREA_GROUPS\.map/);
  assert.match(taxonomy,/label: 'Service and repairs',\s*keys: \['FIELD_SERVICE'/);
  assert.doesNotMatch(consoleSource, /Commercial operations|Save business operations|More tasks needed:/);
});
