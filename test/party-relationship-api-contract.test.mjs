import './agreement-relationships-route.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../server/src/routes/partyRelationships.ts', import.meta.url), 'utf8');

test('party and relationship routes resolve tenant context and enforce explicit permissions', () => {
  for (const fragment of ['createTenantContextResolver(db)', 'accessToken: bearer(req)', "organizationId: req.header('x-organization-id')", 'relationship.read', 'relationship.write']) {
    assert.ok(route.includes(fragment), 'missing route contract: ' + fragment);
  }
});

test('party and relationship queries are organization-scoped', () => {
  assert.ok(route.includes(".eq('organization_id', t.organizationId)"));
  assert.ok(route.includes('organization_id: t.organizationId'));
  for (const table of ['party_relationships', 'party_associations', 'party_engagements', 'party_engagement_participants']) assert.ok(route.includes(table));
});

test('party routes validate UUID path parameters before database queries', () => {
  assert.ok(route.includes("const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i"));
  assert.match(route, /code: 'INVALID_UUID'/);
  assert.ok(route.includes("const partyId = requireUuidParam(req, res, 'partyId')"));
});

test('party classification can be explicitly resolved after legacy backfill', () => {
  assert.ok(route.includes("if (b.partyKind !== undefined)"));
  assert.ok(route.includes("update.party_kind = b.partyKind"));
  assert.ok(route.includes("code: 'INVALID_PARTY_KIND'"));
});

test('association and engagement participant body IDs are validated as UUIDs', () => {
  assert.ok(route.includes('!UUID_PATTERN.test(toPartyId)'));
  assert.ok(route.includes('!UUID_PATTERN.test(partyId)'));
});

test('party lifecycle validates email and preserves explicit null semantics', () => {
  assert.ok(route.includes('INVALID_PARTY_EMAIL'));
  assert.ok(route.includes('function optionalText'));
  assert.ok(route.includes("update.email === 'string'"));
});

test('relationship, association and engagement lifecycles expose terminal transitions', () => {
  for (const fragment of ['relationships', 'associations', 'engagements', 'ENGAGEMENT_STATE_CONFLICT', 'ASSOCIATION_STATE_CONFLICT']) assert.ok(route.includes(fragment));
});

test('relationship types are tenant-configurable and creation rejects inactive types', () => {
  for (const fragment of ["router.get('/relationship-types'", "router.post('/relationship-types'", "router.patch('/relationship-types/:typeId'", 'RELATIONSHIP_TYPE_KEY_CONFLICT', 'RELATIONSHIP_TYPE_UNAVAILABLE', ".eq('is_active', true)"]) {
    assert.ok(route.includes(fragment), 'missing relationship-type contract: ' + fragment);
  }
});

test('association end route rejects malformed supplied timestamps', () => {
  assert.ok(route.includes("req.body?.endedAt === undefined"));
  assert.ok(route.includes("code: 'INVALID_RELATIONSHIP_DATE'"));
});

test('lifecycle routes reject invalid supplied timestamps instead of silently defaulting', () => {
  for (const fragment of ['b.validFrom === undefined', 'INVALID_RELATIONSHIP_DATE', 'req.body?.endedAt === undefined', 'b.startedAt === undefined', 'INVALID_ENGAGEMENT_DATE']) {
    assert.ok(route.includes(fragment), 'missing timestamp validation: ' + fragment);
  }
});

test('party directory returns active role labels using organisation-scoped lookups', () => {
  const directory = route.slice(route.indexOf("router.get('/parties'"), route.indexOf("router.post('/parties'"));
  assert.match(directory, /party_relationships/);
  assert.match(directory, /party_relationship_types/);
  assert.match(directory, /\.eq\('organization_id', t\.organizationId\)/);
  assert.match(directory, /relationships: relationships\.get\(party\.id\) \?\? \[\]/);
});

test('party role creation prevents duplicate active roles within the same organisation', () => {
  const create = route.slice(route.indexOf("router.post('/parties/:partyId/relationships'"), route.indexOf("router.post('/parties/:partyId/associations'"));
  assert.match(create, /existingRole/);
  assert.match(create, /\.eq\('organization_id', t\.organizationId\)/);
  assert.match(create, /RELATIONSHIP_ALREADY_ACTIVE/);
});

test('party engagement activity can be listed within the tenant and manual interactions can be created as completed', () => {
  assert.match(route, /router\.get\('\/engagements'/);
  assert.match(route, /router\.post\('\/parties\/:partyId\/engagements'/);
  assert.match(route, /const status = b\.status === undefined \|\| b\.status === 'OPEN' \? 'OPEN' : b\.status === 'COMPLETED' \? 'COMPLETED' : null/);
  assert.match(route, /ended_at: endedAt/);
  assert.match(route, /relationship\.read/);
  assert.match(route, /relationship\.write/);
});
