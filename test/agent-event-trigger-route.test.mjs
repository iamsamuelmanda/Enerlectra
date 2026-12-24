import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const route=readFileSync(new URL('../server/src/routes/agentEventTriggers.ts',import.meta.url),'utf8');
const root=readFileSync(new URL('../server/src/index.ts',import.meta.url),'utf8');
test('event trigger management requires authenticated tenant context and organization.manage',()=>{
 assert.match(route,/createTenantContextResolver\(authDb\)/);
 assert.match(route,/accessToken:bearer\(req\)/);
 assert.match(route,/permissions\.includes\('organization\.manage'\)/);
 assert.match(route,/\.eq\('organization_id',t\.organizationId\)/);
 assert.match(route,/MISSING_PERMISSION/);
});
test('trigger management registers Ellie and a fixed four-step operational plan',()=>{
 assert.match(route,/b\.agentKey!=='ellie'/);
 assert.match(route,/OBSERVE_OPERATIONAL_STATE.*ANALYZE_OPERATIONAL_STATE.*PLAN_OPERATIONAL_RESPONSE.*REQUEST_APPROVAL/);
 assert.match(route,/value\.length!==4/);
 assert.match(route,/CONSEQUENCE_CLASSES/);
 assert.doesNotMatch(route,/stepType:b\./);
 assert.doesNotMatch(route,/fetch\(|axios\.|eval\(/);
});
test('event trigger mutations reject undeclared fields',()=>{
 assert.match(route,/Unknown event trigger fields are not accepted/);
 assert.match(route,/Only an enabled boolean is accepted/);
});
test('trigger listing and enablement are mounted and tenant-scoped',()=>{
 assert.match(route,/router\.patch\('\/:triggerId\/enabled'/);
 assert.match(root,/createAgentEventTriggersRouter/);
 assert.match(root,/app\.use\('\/api\/agent-event-triggers'/);
});
