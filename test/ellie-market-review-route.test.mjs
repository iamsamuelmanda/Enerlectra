import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createEllieRouter} from '../server/src/routes/ellie.ts';

const org = randomUUID();
const actor = randomUUID();

function fixture(allowed = true) {
  const rows = {
    actors: [{id: actor, auth_user_id: 'user', status: 'ACTIVE'}],
    memberships: [{id: 'member', actor_id: actor, organization_id: org, status: 'ACTIVE'}],
    organizations: [{id: org, status: 'ACTIVE'}],
    membership_roles: [{membership_id: 'member', role_id: 'role', roles: {key: 'OPERATOR'}}],
    role_permissions: allowed ? [{role_id: 'role', permissions: {key: 'recommendation.generate'}}] : [],
    organization_capabilities: [],
    operating_model_profiles: [],
    organization_policies: [],
  };
  return {
    auth: {getUser: async () => ({data: {user: {id: 'user'}}, error: null})},
    from(table) {
      assert.ok(Object.hasOwn(rows, table), `unexpected table: ${table}`);
      let data = rows[table];
      const q = {
        select: () => q,
        eq(key, value) { data = data.filter(row => row[key] === value); return q; },
        is(key, value) { data = data.filter(row => row[key] === value); return q; },
        in(key, values) { data = data.filter(row => values.includes(row[key])); return q; },
        order: () => q, limit: () => q,
        maybeSingle: async () => ({data: data[0] ?? null, error: null}),
        then(resolve, reject) { return Promise.resolve({data, error: null}).then(resolve, reject); },
        insert() { assert.fail('read-only Market review attempted insert'); },
        update() { assert.fail('read-only Market review attempted update'); },
      };
      return q;
    },
  };
}

function request(db, headerOverrides = {}) {
  const headers = {authorization: 'Bearer fixture-token', 'x-organization-id': org, ...headerOverrides};
  const failInference = async () => assert.fail('read-only Market review attempted inference');
  return new Promise((resolve, reject) => {
    let status = 200;
    const responseHeaders = {};
    createEllieRouter(db, failInference).handle(
      {method: 'GET', url: '/ellie/market-review', headers, header: k => headers[k.toLowerCase()]},
      {
        status(n) { status = n; return this; },
        set(k, v) { responseHeaders[k.toLowerCase()] = v; return this; },
        json(data) { resolve({status, data, responseHeaders}); },
      },
      reject,
    );
  });
}

test('Ellie Market review serves curated evidence on the authenticated route without inference or writes', async () => {
  const r = await request(fixture());
  assert.equal(r.status, 200);
  assert.equal(r.responseHeaders['cache-control'], 'private, no-store');
  assert.equal(r.data.organizationId, org);
  assert.equal(r.data.coverage, 'CURATED_SOURCE_PREVIEW');
  assert.equal(r.data.items.length, 2);
  assert.equal(r.data.items[0].opportunityStatus, 'OPEN');
  assert.equal(r.data.items[0].confirmedDeadline, '2027-01-11T08:00:00.000Z', 'Read from the e-GP tender page on 28 Dec 2026');
  assert.equal(r.data.items[0].sources.length, 2);
  assert.equal(r.data.items[1].opportunityStatus, 'PUBLISHED_WINDOW_ELAPSED');
  assert.match(r.data.items[1].explanation, /does not make them eligible/);
});

test('Ellie Market review rejects signed-out, foreign and permission-denied workspace reads', async () => {
  assert.equal((await request(fixture(), {authorization: ''})).status, 401);
  assert.equal((await request(fixture(), {'x-organization-id': randomUUID()})).status, 403);
  const denied = await request(fixture(false));
  assert.equal(denied.status, 403);
  assert.equal(denied.data.items, undefined);
});
