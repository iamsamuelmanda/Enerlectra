import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const route=readFileSync(new URL('../server/src/routes/actions.ts',import.meta.url),'utf8');
const adapter=readFileSync(new URL('../server/src/services/agentActionAdapters.ts',import.meta.url),'utf8');
test('Actions route resolves capability operations against trusted tenant permissions',()=>{
 assert.match(route,/resolveCapabilityInvocation\(/);
 assert.match(route,/t\.permissions/);
 assert.match(route,/CAPABILITY_PERMISSION_REQUIRED/);
 assert.match(route,/contractVersion:\s*definition\.version/);
});
test('capability-aware requests derive action type and consequence class server-side',()=>{
 assert.match(route,/actionType\s*=\s*definition\.actionType/);
 assert.match(route,/consequenceClass\s*=\s*definition\.consequenceClass/);
 assert.match(route,/CAPABILITY_ACTION_TYPE_MISMATCH/);
 assert.match(route,/CAPABILITY_CONSEQUENCE_MISMATCH/);
});
test('worker adapter uses the same invocation registry and fails closed for unsupported actions',()=>{
 assert.match(adapter,/getCapabilityInvocationForAction\(context\.actionType\)/);
 assert.match(adapter,/invocation\.consequenceClass !== context\.consequenceClass/);
});

test('registered executable action types cannot bypass capability invocation metadata',()=>{
 assert.match(route,/getCapabilityInvocationForAction\(actionType\)/);
 assert.match(route,/CAPABILITY_INVOCATION_REQUIRED/);
 assert.match(route,/validateCapabilityInvocationTarget\(/);
});
test('invocation target validation rejects unregistered provider payloads before Action creation',()=>{
 assert.match(route,/res\.status\(422\)/);
 assert.match(route,/target\s*=\s*validateCapabilityInvocationTarget/);
});
