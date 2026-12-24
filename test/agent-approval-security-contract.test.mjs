import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migrationPath = new URL('../supabase/v2/migrations/100_resume_approval_step_for_action_execution.sql', import.meta.url);
const routePath = new URL('../server/src/routes/agentApprovals.ts', import.meta.url);

test('agent approval SECURITY DEFINER RPC retains its hardened privilege boundary', async () => {
  const sql = await readFile(migrationPath, 'utf8');

  assert.match(sql, /create\s+or\s+replace\s+function\s+public\.decide_agent_approval\s*\(\s*p_approval_id\s+uuid,\s*p_organization_id\s+uuid/is);
  assert.match(sql, /security\s+definer/i);
  assert.match(sql, /set\s+search_path\s*=\s*''/i);
  assert.match(sql, /private\.current_actor_id\(\)/);
  assert.match(sql, /private\.is_active_member\(p_organization_id\)/);
  assert.match(sql, /private\.has_org_permission\(p_organization_id,\s*'action\.authorize'\)/);
  assert.match(sql, /where\s+id\s*=\s*p_approval_id\s+and\s+organization_id\s*=\s*p_organization_id/is);
  assert.match(sql, /where\s+id\s*=\s*v_approval\.agent_run_id\s+and\s+organization_id\s*=\s*p_organization_id/is);
  assert.match(sql, /v_actor\s*=\s*v_approval\.requested_by_actor_id\s+or\s+v_actor\s*=\s*v_run\.requested_by_actor_id/is);
  assert.match(sql, /v_action\.requested_by_actor_id\s*=\s*v_actor/is);
  assert.match(sql, /v_action\.consequence_class\s*<>\s*v_approval\.consequence_class/is);
  assert.match(sql, /v_approval\.expires_at\s+is\s+not\s+null/i);
  assert.match(sql, /revoke\s+all\s+on\s+function\s+public\.decide_agent_approval\(uuid,uuid,text,text\)\s+from\s+public,\s*anon,\s*service_role/i);
  assert.match(sql, /grant\s+execute\s+on\s+function\s+public\.decide_agent_approval\(uuid,uuid,text,text\)\s+to\s+authenticated/i);
});

test('approval HTTP route independently binds tenant identity and permission before RPC', async () => {
  const route = await readFile(routePath, 'utf8');

  const tenantResolution = route.indexOf('resolver.resolve(');
  const permissionCheck = route.indexOf("tenant.permissions.includes('action.authorize')");
  const rpcInvocation = route.indexOf('decideAgentApproval(createRequestScopedSupabaseClient(token)');

  assert.notEqual(tenantResolution, -1, 'route must resolve authenticated tenant context');
  assert.notEqual(permissionCheck, -1, 'route must enforce action.authorize');
  assert.notEqual(rpcInvocation, -1, 'route must call the approval RPC with a request-scoped client');
  assert.ok(tenantResolution < permissionCheck && permissionCheck < rpcInvocation,
    'tenant resolution and permission enforcement must precede the RPC invocation');
  assert.match(route, /organizationId:\s*tenant\.organizationId/);
});
