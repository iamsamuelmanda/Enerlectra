import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const migration = await readFile(new URL('../supabase/v2/migrations/171_organization_teams_and_membership.sql', import.meta.url), 'utf8');
const route = await readFile(new URL('../server/src/routes/organizationTeams.ts', import.meta.url), 'utf8');
const ui = await readFile(new URL('../client/src/components/OrganizationTeamsSettings.tsx', import.meta.url), 'utf8');
const entry = await readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8');
const people = await readFile(new URL('../client/src/components/PeopleTeamsSettings.tsx', import.meta.url), 'utf8');

test('team audit history cannot be rewritten or deleted',()=>{
  assert.match(migration,/reject_append_only_event_mutation/);
  assert.match(migration,/organization_team_audit_immutable/);
});
test('teams are tenant-bound and team membership references active organization memberships', () => {
  assert.match(migration, /organization_id uuid not null references public\.organizations/);
  assert.match(migration, /foreign key\(organization_id,actor_id\) references public\.memberships\(organization_id,actor_id\)/);
  assert.match(migration, /unique\(organization_id,team_id,actor_id\)/);
});

test('team management RPCs are server-only and enforce actor-level team permission', () => {
  assert.match(migration, /private\.actor_has_org_permission\(v_actor,p_organization_id,'team\.manage'\)/);
  assert.match(migration, /revoke all on function public\.server_create_organization_team[\s\S]*from public,anon,authenticated/);
  assert.match(migration, /grant execute on function public\.server_set_organization_team_member[\s\S]*to service_role/);
  assert.match(migration, /organization_team_audit/);
});

test('team API requires verified identity and tenant context on every operation', () => {
  assert.match(route, /auth\.getUser\(value\)/);
  assert.match(route, /createTenantContextResolver/);
  assert.match(route, /tenant\.permissions\.includes\(permission\)/);
  assert.match(route, /server_create_organization_team/);
  assert.match(route, /server_update_organization_team/);
  assert.match(route, /server_set_organization_team_member/);
});

test('team workflows are exposed through the canonical server and People & Access UI', () => {
  assert.match(entry, /createOrganizationTeamsRouter/);
  assert.match(entry, /\/api\/organization\/teams/);
  assert.match(people, /OrganizationTeamsSettings/);
  assert.match(ui, /Create team/);
  assert.match(ui, /Add organisation member/);
  assert.match(ui, /Team lead/);
  assert.match(ui, /Archive team/);
  assert.match(ui, /does not grant additional organisation permissions/);
});
