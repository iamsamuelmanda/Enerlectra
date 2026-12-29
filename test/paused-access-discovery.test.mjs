import test from 'node:test';
import assert from 'node:assert/strict';
import { createOnboardingRouter } from '../server/src/routes/onboarding.ts';

function discover(memberships, organizations = [{ id: 'org-1', name: 'Lusaka Sun Power', status: 'ACTIVE' }]) {
  const tables = { memberships, organizations, actors: [{ id: 'a', status: 'ACTIVE', auth_user_id: 'user-a' }] };
  const query = table => {
    const filters = [];
    const value = (row, key) => key.split('.').reduce((at, part) => at?.[part], row);
    const chain = { select: () => chain, eq: (key, want) => (filters.push(row => value(row, key) === want), chain),
      in: (key, wants) => (filters.push(row => wants.includes(value(row, key))), chain),
      maybeSingle: async () => ({ data: tables[table].find(row => filters.every(f => f(row))) ?? null, error: null }),
      then: (ok, no) => Promise.resolve({ data: tables[table].filter(row => filters.every(f => f(row))), error: null }).then(ok, no) };
    return chain;
  };
  const db = { from: query, auth: { getUser: async () => ({ data: { user: { id: 'user-a', email: 'a@example.test', email_confirmed_at: '2026-01-01' } }, error: null }) } };
  const layer = createOnboardingRouter(db).stack.find(item => item.route?.path === '/organizations' && item.route.methods.get);
  const headers = { authorization: 'Bearer t' };
  return new Promise((done, failed) => {
    const res = { setHeader() {}, status() { return this; }, json: done };
    Promise.resolve(layer.route.stack[0].handle({ headers, header: key => headers[key.toLowerCase()] }, res, failed)).catch(failed);
  });
}
const membership = (status, auth_user_id = 'user-a', organization_id = 'org-1') => ({ id: status, organization_id, status, actors: { id: 'a', status: 'ACTIVE', auth_user_id }, membership_roles: [{ roles: { key: 'FINANCE' } }] });

test('a paused or removed person is told which business, and still gets no access to it', async () => {
  assert.deepEqual(await discover([membership('SUSPENDED')]), { organizations: [], withoutAccess: [{ name: 'Lusaka Sun Power', access: 'PAUSED' }] });
  assert.deepEqual(await discover([membership('REVOKED')]), { organizations: [], withoutAccess: [{ name: 'Lusaka Sun Power', access: 'ENDED' }] });
});
test('a new person, someone else’s paused access and a normal member see nothing extra', async () => {
  assert.deepEqual(await discover([]), { organizations: [] });
  assert.deepEqual(await discover([membership('SUSPENDED', 'user-b')]), { organizations: [] });
  assert.deepEqual(await discover([membership('ACTIVE')]), { organizations: [{ id: 'org-1', name: 'Lusaka Sun Power', roles: ['FINANCE'] }] });
});
