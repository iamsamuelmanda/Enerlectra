import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const route = await readFile(new URL('../server/src/routes/resources.ts', import.meta.url), 'utf8');
const registry = await readFile(new URL('../server/src/services/organizationCapabilityRegistry.ts', import.meta.url), 'utf8');

test('customer lifecycle update is authenticated, permission-gated and tenant-scoped', () => {
  const start = route.indexOf("router.patch('/customers/:customerId'");
  assert.notEqual(start, -1);
  const end = route.indexOf("router.post('/customers/import/preview'", start);
  assert.notEqual(end, -1);
  const handler = route.slice(start, end);
  assert.match(handler, /await tenant\(req\)/);
  assert.match(handler, /customer\.write/);
  assert.match(handler, /\.eq\('organization_id', t\.organizationId\)/);
  assert.match(handler, /\.eq\('id', customerId\)/);
  assert.match(handler, /recordAudit\(db/);
  assert.doesNotMatch(handler, /body\.organizationId|body\.actorId/);
});

test('customer lifecycle update validates supported fields and preserves explicit lifecycle states', () => {
  const start = route.indexOf("router.patch('/customers/:customerId'");
  const end = route.indexOf("router.post('/customers/import/preview'", start);
  const handler = route.slice(start, end);
  for (const status of ['ACTIVE', 'INACTIVE', 'ARCHIVED']) assert.ok(handler.includes(status));
  for (const code of ['INVALID_CUSTOMER_NAME','INVALID_CUSTOMER_EMAIL','INVALID_CUSTOMER_STATUS','CUSTOMER_REFERENCE_CONFLICT']) assert.ok(handler.includes(code));
  assert.match(handler, /Object\.keys\(body\)\.some\(key => !allowed\.has\(key\)\)/);
});

test('customer capability supports reusable groups and assigned relationship follow-up', () => {
  const definition = registry.slice(registry.indexOf('CUSTOMER_MANAGEMENT:'), registry.indexOf('SITE_MANAGEMENT:'));
  assert.match(definition, /state: 'AVAILABLE'/);
  assert.match(definition, /missingWorkflows: \[\]/);
  assert.match(definition, /assign an owner and due date/);
  assert.match(definition, /reusable groups/);
});

test('customer groups are tenant-scoped, permission-gated and support group-filtered lookup', () => {
  const listStart=route.indexOf("router.get('/customers'");
  const listEnd=route.indexOf("router.post('/customers'",listStart);
  const list=route.slice(listStart,listEnd);
  assert.match(list,/await tenant\(req\)/);
  assert.match(list,/customer\.read/);
  assert.match(list,/query\.contains\('metadata', \{ customerGroups: \[group\] \}\)/);
  assert.match(list,/\.eq\('organization_id', t\.organizationId\)/);
  const start=route.indexOf("router.patch('/customers/:customerId/groups'");
  const end=route.indexOf("router.patch('/customers/:customerId'",start);
  const handler=route.slice(start,end);
  assert.match(handler,/customer\.write/);
  assert.match(handler,/normalizeCustomerGroups/);
  assert.match(handler,/\.eq\('organization_id', t\.organizationId\)/);
  assert.match(handler,/recordAudit\(db/);
});

test('customer email validation uses whitespace-aware email syntax rather than escaped backslash literals', () => {
  const start = route.indexOf("router.patch('/customers/:customerId'");
  const end = route.indexOf("router.post('/customers/import/preview'", start);
  const handler = route.slice(start, end);
  assert.ok(handler.includes("/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/"));
  assert.doesNotMatch(handler, /\\\\\\\\s@/);
});
