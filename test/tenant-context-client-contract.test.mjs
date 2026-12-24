import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('tenant API client sends one explicit organization context on every scoped request', async () => {
  const source = await read('../client/src/lib/api.ts');
  assert.match(source, /X-Organization-ID/);
  assert.match(source, /X-Request-ID/);
  assert.match(source, /X-Correlation-ID/);
  assert.match(source, /getActiveOrganizationId\(\)/);
  assert.match(source, /ORGANIZATION_CONTEXT_REQUIRED/);
  assert.match(source, /isOrganizationDiscoveryPath\(path\)/);
  assert.match(source, /path === '\/onboarding\/organizations'/);
});

test('workspace validates persisted organization against authenticated memberships before loading queue', async () => {
  const source = await read('../client/src/pages/Console.tsx');
  const api = await read('../client/src/lib/api.ts');
  assert.match(source, /apiGet[\s\S]*?\/onboarding\/organizations/);
  assert.match(source, /some\(item => item\.id === saved\)/);
  assert.match(source, /setActiveOrganizationId\(result\.organizations\[0\]\.id\)/);
  assert.match(source, /getActiveOrganizationId/);
  assert.match(source, /setActiveOrganizationId/);
  assert.match(source, /clearActiveOrganizationId\(\)/);
  assert.match(source, /const needsWork = path\.includes\('\/situation\/'\) \|\| path\.includes\('\/work\/'\) \|\| path\.includes\('\/verify\/'\)/);
  assert.match(source, /if \(session && organizationsReady && organizationId && needsWork\)/);
  assert.match(source, /if \(!organizationsReady\)/);
  assert.match(api, /window\.sessionStorage\.getItem\(ACTIVE_ORGANIZATION_KEY\)/);
  assert.match(api, /window\.sessionStorage\.setItem\(ACTIVE_ORGANIZATION_KEY, organizationId\)/);
  assert.match(api, /window\.sessionStorage\.removeItem\(ACTIVE_ORGANIZATION_KEY\)/);
  assert.doesNotMatch(api, /localStorage/);
  assert.doesNotMatch(source, /localStorage\.(?:getItem|setItem|removeItem)\('enerlectra\.activeOrganizationId'/);
});

test('organization discovery is identity-bound and returns active memberships only', async () => {
  const source = await read('../server/src/routes/onboarding.ts');
  assert.match(source, /router\.get\('\/organizations'/);
  assert.match(source, /verifiedIdentity\(db, bearer\(req\)\)/);
  assert.match(source, /actors!inner\(id,status,auth_user_id\)/);
  assert.match(source, /\.eq\('actors\.auth_user_id', user\.id\)/);
  assert.match(source, /\.eq\('actors\.status', 'ACTIVE'\)/);
  assert.match(source, /Server-Timing/);
  assert.doesNotMatch(source, /organizations!inner\(id,name,status\)/);
  assert.match(source, /\.in\('id', organizationIds\)/);
  assert.match(source, /organizationById\.has\(row\.organization_id\)/);
  assert.match(source, /organizationById\.get\(row\.organization_id\)\.name/);
  const discovery = source.slice(source.indexOf("router.get('/organizations'"), source.indexOf("router.post('/organizations'"));
  assert.match(discovery, /if \(!memberships\?\.length\)/);
  assert.match(discovery, /if \(actor && actor\.status !== 'ACTIVE'\)/);
});

test('atomic context RPC authorizes active membership and organization.manage before writes', async () => {
  const source = await read('../supabase/v2/migrations/063_atomic_organization_context_update.sql');
  const authorization = source.indexOf("raise exception 'ORGANIZATION_MANAGE_PERMISSION_REQUIRED'");
  const firstWrite = source.indexOf('insert into public.operating_model_profiles');
  assert.ok(authorization >= 0 && firstWrite > authorization);
  assert.match(source, /m\.status = 'ACTIVE' and a\.status = 'ACTIVE'/);
  assert.match(source, /p\.key = 'organization\.manage'/);
  assert.match(source, /insert into public\.audit_records/);
  assert.match(source, /revoke execute[\s\S]*?from public, anon, authenticated/i);
  assert.match(source, /grant execute[\s\S]*?to service_role/i);
});

test('capability timestamps distinguish enabled and disabled states in the corrective migration', async () => {
  const source = await read('../supabase/v2/migrations/064_fix_disabled_capability_timestamps.sql');
  assert.match(source, /case when x\.item->>'status' = 'DISABLED' then null else v_now end/);
  assert.match(source, /case when x\.item->>'status' = 'DISABLED' then v_now else null end/);
});

test('Ellie conversation calls the mounted intelligence endpoint', async () => {
  const home = await read('../client/src/components/EllieConversationPage.tsx');
  const server = await read('../server/src/index.ts');
  assert.match(home, /apiPost<EllieResult>\('\/intelligence\/ellie'/);
  assert.match(server, /app\.use\('\/api\/intelligence',\s*createEllieRouter\(supabase\)\)/);
});

test('organization context update uses the canonical RPC signature', async () => {
  const route = await read('../server/src/routes/organizationContext.ts');
  assert.match(route, /db\.rpc\('server_update_organization_context'/);
  assert.match(route, /p_profile_configuration: profileConfiguration/);
  assert.match(route, /p_capabilities: capabilities/);
  assert.match(route, /p_policies: policies/);
  assert.match(route, /p_correlation_id: t\.correlationId/);
  assert.doesNotMatch(route, /p_business_models/);
  assert.doesNotMatch(route, /PGRST202/);
});
