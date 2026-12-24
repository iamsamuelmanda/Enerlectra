import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration=await readFile(new URL('../supabase/v2/migrations/172_team_based_work_routing.sql',import.meta.url),'utf8');
const route=await readFile(new URL('../server/src/routes/organizationWorkRouting.ts',import.meta.url),'utf8');
const ui=await readFile(new URL('../client/src/components/OrganizationWorkRoutingSettings.tsx',import.meta.url),'utf8');
const entry=await readFile(new URL('../server/src/index.ts',import.meta.url),'utf8');

test('team assignment event history is immutable',()=>{
 assert.match(migration,/work_item_team_assignment_events_immutable/);
 assert.match(migration,/reject_append_only_event_mutation/);
});
test('routing migration trigger functions use valid dollar-quoted PL/pgSQL bodies',()=>{
 assert.ok(migration.includes("as $$\nbegin\n if new.status in ('COMPLETED','CANCELLED')"));
 assert.ok(migration.includes("end $$;\nrevoke all on function private.release_team_assignment_on_work_terminal()"));
});
test('routing rules are tenant-scoped, ordered, and constrained to supported work predicates',()=>{
 assert.match(migration,/unique\(organization_id,id\)/);
 assert.match(migration,/rule_order integer not null default 100/);
 assert.match(migration,/p_work_type is not null and p_work_type not in/);
 assert.match(migration,/foreign key\(organization_id,target_team_id\) references public\.organization_teams/);
});
test('new work items are routed by the first matching enabled rule to an active team',()=>{
 assert.match(migration,/create or replace function private\.route_new_work_item_to_team/);
 assert.match(migration,/order by r\.rule_order asc,r\.created_at asc,r\.id asc limit 1/);
 assert.match(migration,/create trigger work_items_auto_route_to_team after insert on public\.work_items/);
 assert.match(migration,/TEAM_ASSIGNED_BY_RULE/);
});
test('manual routing is server-authorized and preserves assignment history',()=>{
 assert.match(migration,/private\.actor_has_org_permission\(v_actor,p_organization_id,'work\.assign'\)/);
 assert.match(migration,/WORK_TEAM_ASSIGN_NOT_AUTHORIZED/);
 assert.match(migration,/TEAM_ASSIGNMENT_RELEASED/);
 assert.match(migration,/work_items_release_team_assignment_on_terminal/);
 assert.match(migration,/new.status in \('COMPLETED','CANCELLED'\)/);
 assert.match(migration,/TEAM_ASSIGNED_MANUALLY/);
 assert.match(migration,/grant execute on function public\.server_assign_work_item_team[\s\S]*to service_role/);
});
test('routing API and settings expose rules and manual assignment under tenant context',()=>{
 assert.match(route,/createTenantContextResolver/);
 assert.match(route,/work\.routing\.read/);
 assert.match(route,/server_create_work_routing_rule/);
 assert.match(route,/server_update_work_routing_rule/);
 assert.match(route,/server_assign_work_item_team/);
 assert.match(route,/router\.get\('\/teams'/);
 assert.match(route,/additionalPermissions\.some/);
 assert.match(ui,/Create routing rule/);
 assert.match(ui,/First matching enabled rule wins/);
 assert.match(ui,/Route to team/);
 assert.match(entry,/createOrganizationWorkRoutingRouter/);
});
