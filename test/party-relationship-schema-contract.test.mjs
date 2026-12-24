import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../supabase/v2/migrations/151_party_relationship_foundation.sql', import.meta.url), 'utf8');

test('party model is tenant-scoped with composite same-tenant foreign keys', () => {
  for (const table of ['parties','party_relationship_types','party_relationships','party_associations','party_engagements','party_engagement_participants']) {
    assert.match(migration, new RegExp('create table public\\.' + table + ' \\('));
    assert.match(migration, new RegExp('alter table public\\.' + table + ' enable row level security'));
    assert.match(migration, new RegExp('alter table public\\.' + table + ' force row level security'));
  }
  assert.match(migration, /foreign key \(organization_id, from_party_id\) references public\.parties\(organization_id, id\)/);
  assert.match(migration, /foreign key \(organization_id, to_party_id\) references public\.parties\(organization_id, id\)/);
  assert.match(migration, /foreign key \(organization_id, primary_party_id\) references public\.parties\(organization_id, id\)/);
});

test('legacy customer records remain unclassified unless source data proves legal form', () => {
  assert.ok(migration.includes("party_kind in ('PERSON','ORGANIZATION','UNCLASSIFIED')"));
  assert.ok(migration.includes("select c.organization_id, 'UNCLASSIFIED', c.name, c.email, c.phone"));
  assert.ok(migration.includes("new.organization_id, 'UNCLASSIFIED', new.name, new.email, new.phone"));
  assert.match(migration, /alter table public\.customers add column party_id uuid/);
  assert.match(migration, /update public\.customers c[\s\S]*set party_id = p\.id/);
  assert.match(migration, /alter table public\.customers alter column party_id set not null/);
  assert.doesNotMatch(migration, /drop column[^;]*customer_id/i);
  assert.doesNotMatch(migration, /drop table[^;]*customers/i);
});

test('legacy customer writes maintain the party compatibility link', () => {
  assert.match(migration, /create or replace function public\.sync_customer_party\(\)/);
  assert.match(migration, /before insert or update of name,email,phone,external_ref,party_id/);
  assert.match(migration, /CUSTOMER_PARTY_LINK_INVALID/);
});

test('relationship roles are tenant data and permissions are explicit', () => {
  assert.match(migration, /create table public\.party_relationship_types/);
  assert.match(migration, /relationship\.read/);
  assert.match(migration, /relationship\.write/);
  assert.match(migration, /private\.has_org_permission\(organization_id, 'relationship\.read'\)/);
  assert.match(migration, /private\.has_org_permission\(organization_id, 'relationship\.write'\)/);
});

test('relationship lifecycle rejects invalid end dates and terminal state mismatch', () => {
  assert.match(migration, /check \(valid_to is null or valid_to > valid_from\)/);
  assert.match(migration, /check \(\(status = 'ENDED'\) = \(valid_to is not null\)\)/);
  assert.match(migration, /check \(\(status in \('COMPLETED','CANCELLED'\)\) = \(ended_at is not null\)\)/);
});

test('new organizations receive tenant relationship defaults', () => {
  assert.match(migration, /create or replace function public\.seed_party_relationship_types_for_organization\(\)/);
  assert.match(migration, /after insert on public\.organizations/);
  assert.match(migration, /on conflict \(organization_id, key\) do nothing/);
});

test('RLS authorization follows every canonical membership role, not the legacy role pointer', () => {
  assert.match(migration, /create or replace function private\.has_org_permission/);
  assert.match(migration, /join public\.membership_roles mr on mr\.membership_id = m\.id/);
  assert.match(migration, /join public\.role_permissions rp on rp\.role_id = mr\.role_id/);
  assert.doesNotMatch(migration, /join public\.roles r on r\.id = m\.role_id/);
  assert.match(migration, /grant execute on function private\.has_org_permission\(uuid,text\) to authenticated/);
});

test('write permission cannot implicitly grant read access through permissive FOR ALL policies', () => {
  assert.doesNotMatch(migration, /create policy [^;]+ for all to authenticated/i);
  for (const table of ['party_relationship_types','party_relationships','party_associations','party_engagements','party_engagement_participants']) {
    assert.match(migration, new RegExp('create policy ' + table + '_select on public\\.' + table + ' for select'));
    assert.match(migration, new RegExp('create policy ' + table + '_insert on public\\.' + table + ' for insert'));
    assert.match(migration, new RegExp('create policy ' + table + '_update on public\\.' + table + ' for update'));
  }
});

const aclMigration = readFileSync(new URL('../supabase/v2/migrations/152_revoke_anon_party_table_privileges.sql', import.meta.url), 'utf8');
const authenticatedAclMigration = readFileSync(new URL('../supabase/v2/migrations/153_restrict_authenticated_party_table_grants.sql', import.meta.url), 'utf8');

test('party tables explicitly revoke inherited anonymous and public privileges', () => {
  for (const table of ['parties','party_relationship_types','party_relationships','party_associations','party_engagements','party_engagement_participants']) {
    assert.match(aclMigration, new RegExp('revoke all privileges on table public\\.' + table + ' from anon, public', 'i'));
  }
});

test('authenticated party-table grants exclude delete and retain required operations', () => {
  for (const table of ['parties','party_relationship_types','party_associations','party_engagements','party_engagement_participants','party_relationships']) {
    assert.match(authenticatedAclMigration, new RegExp('revoke all privileges on table public\\.' + table + ' from authenticated', 'i'));
    assert.match(authenticatedAclMigration, new RegExp('grant select, insert, update on table public\\.' + table + ' to authenticated', 'i'));
  }
});
