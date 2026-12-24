import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const route=readFileSync(new URL('../server/src/routes/agentScheduleTriggers.ts',import.meta.url),'utf8');
const migration=readFileSync(new URL('../supabase/v2/migrations/092_agent_schedule_triggers.sql',import.meta.url),'utf8');
const index=readFileSync(new URL('../server/src/index.ts',import.meta.url),'utf8');
test('schedule API is tenant governed and bounded',()=>{
  assert.match(route,/createTenantContextResolver/);
  assert.match(route,/organization\.manage/);
  assert.match(route,/\.eq\('organization_id',t\.organizationId\)/);
  assert.match(route,/intervalSeconds<60\|\|b\.intervalSeconds>2592000/);
  assert.match(route,/max<1\|\|max>10000/);
  assert.match(route,/OBSERVE_OPERATIONAL_STATE.*ANALYZE_OPERATIONAL_STATE.*PLAN_OPERATIONAL_RESPONSE.*REQUEST_APPROVAL/);
  assert.match(route,/Only the registered|agent_key:'ellie'/);
});
test('schedule timestamps require explicit timezone and valid ISO-8601 syntax',()=>{
  assert.match(route,/ISO_TIMESTAMP/);
  assert.match(route,/explicit timezone/);
  assert.match(route,/!ISO_TIMESTAMP\.test\(b\.startsAt\)/);
  assert.match(route,/!ISO_TIMESTAMP\.test\(b\.endsAt\)/);
});
test('schedule plan validation is ordered, bounded and returns normalized values',()=>{
  assert.match(route,/const validated:Array<Record<string,unknown>>=\[\]/);
  assert.match(route,/value\.length!==4/);
  assert.match(route,/return validated/);
  assert.doesNotMatch(route,/step:any/);
});
test('schedule materialization is concurrent-safe, idempotent and service-only',()=>{
  assert.match(migration,/for update skip locked/i);
  assert.match(migration,/unique \(schedule_rule_id, occurrence_number\)/i);
  assert.match(migration,/materialize_due_agent_schedules/);
  assert.match(migration,/revoke all on function public\.materialize_due_agent_schedules\(integer\) from public, anon, authenticated/i);
  assert.match(migration,/grant execute on function public\.materialize_due_agent_schedules\(integer\) to service_role/i);
});
test('schedule route is mounted',()=>assert.match(index,/createAgentScheduleTriggersRouter/));
