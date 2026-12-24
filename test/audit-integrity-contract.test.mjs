import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('production audit migration requires explicit audit.read permission', async () => {
  const migration = await read('../supabase/v2/migrations/156_audit_integrity_and_access_context.sql');
  assert.match(migration, /private\.has_org_permission\(organization_id, 'audit\.read'\)/);
  assert.match(migration, /private\.is_active_member\(organization_id\)/);
  assert.match(migration, /drop policy if exists audit_records_select_member/i);
});

test('audit records are append-only except for the marked tenant aggregate purge', async () => {
  const migration = await read('../supabase/v2/migrations/156_audit_integrity_and_access_context.sql');
  assert.match(migration, /before update or delete on public\.audit_records/i);
  assert.match(migration, /AUDIT_RECORDS_APPEND_ONLY/);
  assert.match(migration, /app\.tenant_aggregate_purge_id/);
  assert.match(migration, /revoke update, delete, truncate[\s\S]*?from service_role/i);
  assert.match(migration, /grant insert, select[\s\S]*?to service_role/i);
});

test('audit writer persists request provenance without requiring it for system events', async () => {
  const service = await read('../server/src/services/audit.ts');
  for (const field of ['request_id', 'source', 'source_ip', 'user_agent']) {
    assert.match(service, new RegExp(field + ': input\\.'));
  }
  assert.match(service, /sourceIp\?: string \| null/);
  assert.match(service, /userAgent\?: string \| null/);
});

test('tenant resolver carries trusted request provenance into audit context', async () => {
  const context = await read('../server/src/platform/tenant/context.ts');
  const resolver = await read('../server/src/platform/tenant/resolver.ts');
  assert.match(context, /sourceIp\?: string \| null/);
  assert.match(context, /userAgent\?: string \| null/);
  assert.match(resolver, /sourceIp: input\.sourceIp \?\? null/);
  assert.match(resolver, /userAgent: input\.userAgent \?\? null/);
});
