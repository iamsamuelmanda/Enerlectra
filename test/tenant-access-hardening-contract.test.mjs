import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/v2/migrations/203_tenant_access_hardening.sql', import.meta.url),
  'utf8',
);

const actorHardening = readFileSync(
  new URL('../supabase/v2/migrations/022_actor_and_channel_identity_write_hardening.sql', import.meta.url),
  'utf8',
);

const triggerHardening = readFileSync(
  new URL('../supabase/v2/migrations/177_capability_operation_event_history.sql', import.meta.url),
  'utf8',
);

test('tenant helpers require an active organisation, not only active membership', () => {
  for (const fn of ['private.is_active_member', 'private.has_org_permission']) {
    const start = migration.indexOf('function ' + fn);
    assert.ok(start > -1, fn + ' must be redeclared');
    const body = migration.slice(start, start + 2600);
    assert.match(body, /join public\.organizations o on o\.id = m\.organization_id/);
    assert.match(body, /o\.status = 'ACTIVE'/);
  }
});

test('tenant helpers keep definer hardening and narrow execution grants', () => {
  assert.match(migration, /create or replace function private\.has_org_permission[\s\S]*?security definer\s+set search_path = ''/);
  assert.match(migration, /create or replace function private\.is_active_member[\s\S]*?security definer/);
  assert.match(migration, /revoke all on function private\.is_active_member\(uuid\) from public, anon;/);
  assert.match(migration, /revoke all on function private\.has_org_permission\(uuid, text\) from public, anon;/);
});

test('actors cannot self-assign administrative or lifecycle columns', () => {
  assert.match(migration, /revoke update on public\.actors from authenticated;/);
  assert.match(migration, /grant update \(display_name, email, phone\) on public\.actors to authenticated;/);
  assert.doesNotMatch(migration, /grant update \(display_name, email, phone, status\)/);
});

test('the actor grant change reasserts the control migration 022 established', () => {
  // Migration 022 revoked the table-level UPDATE and issued the column-scoped
  // grant, so the canonical schema has not carried a table-level actor UPDATE
  // since then. Migration 203 states the same control again; it does not close
  // a gap in the canonical schema, and it must not be reported as if it did.
  assert.match(actorHardening, /revoke update on table public\.actors from authenticated;/);
  assert.match(actorHardening, /grant update \(display_name, email, phone\) on table public\.actors to authenticated;/);
  assert.match(migration, /revoke update on public\.actors from authenticated;/);
  assert.match(migration, /grant update \(display_name, email, phone\) on public\.actors to authenticated;/);
});

test('the trigger function hardening reasserts the control migration 177 established', () => {
  assert.match(triggerHardening, /revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated;/);
  assert.match(triggerHardening, /create or replace function public\.capture_capability_operation_event\(\)[\s\S]*?set search_path = pg_catalog/);
  assert.match(
    migration,
    /alter function public\.capture_capability_operation_event\(\) set search_path = pg_catalog;/,
  );
  assert.match(
    migration,
    /revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated;/,
  );
});

test('approved action execution contract cannot be rewritten after creation', () => {
  const start = migration.indexOf('function private.enforce_action_integrity');
  assert.ok(start > -1);
  const body = migration.slice(start);
  assert.match(body, /old\.target is distinct from new\.target/);
  assert.match(body, /old\.metadata is distinct from new\.metadata/);
  assert.match(body, /old\.consequence_class is distinct from new\.consequence_class/);
  assert.match(body, /old\.scope_type is distinct from new\.scope_type/);
  assert.match(body, /old\.scope_key is distinct from new\.scope_key/);
  assert.match(body, /AUTHORIZED_ACTION_FIELDS_IMMUTABLE/);
  assert.match(migration, /revoke all on function private\.enforce_action_integrity\(\) from public, anon, authenticated;/);
});

test('trigger function execution is not exposed to API roles and keeps a pinned search path', () => {
  assert.match(
    migration,
    /alter function public\.capture_capability_operation_event\(\) set search_path = pg_catalog;/,
  );
  assert.match(
    migration,
    /revoke all on function public\.capture_capability_operation_event\(\) from public, anon, authenticated;/,
  );
});
