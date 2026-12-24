import test from 'node:test';
import assert from 'node:assert/strict';
import { listNativeResponsibilities } from '../server/src/services/nativeResponsibilities.ts';

const me = 'actor-me', other = 'actor-other', org = 'org-1';
class Query {
  constructor(rows) { this.rows = rows; this.filters = []; }
  select() { return this; }
  eq(k, v) { this.filters.push(r => r[k] === v); return this; }
  in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
  order() { return this; }
  limit() { return this; }
  then(resolve) { return Promise.resolve({ data: this.rows.filter(r => this.filters.every(f => f(r))), error: null }).then(resolve); }
}
const db = tables => ({ from: name => new Query(tables[name] ?? []) });
const context = { organizationId: org, actorId: me,
  permissions: ['customer.read', 'customer.write', 'work.read'],
  operatingContext: { capabilities: ['CUSTOMER_MANAGEMENT'] } };
const day = n => new Date(Date.now() + n * 864e5).toISOString();

test('an assigned customer follow-up and a separate job appear on Home, overdue first, with due dates', async () => {
  const result = await listNativeResponsibilities(db({
    customer_relationship_operations: [
      { id: 'later', organization_id: org, owner_id: me, status: 'OPEN', title: 'Call next week', updated_at: day(0), due_at: day(5) },
      { id: 'overdue', organization_id: org, owner_id: me, status: 'CONTACTED', title: 'Call about the battery', updated_at: day(-3), due_at: day(-1) },
      { id: 'done', organization_id: org, owner_id: me, status: 'CLOSED', title: 'Finished', updated_at: day(0), due_at: day(-2) },
      { id: 'someone-else', organization_id: org, owner_id: other, status: 'OPEN', title: 'Not mine', updated_at: day(0), due_at: day(-5) },
    ],
    work_items: [
      { id: 'job', organization_id: org, assigned_actor_id: me, status: 'ASSIGNED', title: 'Contact the customer', updated_at: day(0), due_at: null },
    ],
  }), context);
  assert.deepEqual(result.items.map(item => item.id), ['overdue', 'later', 'job']);
  assert.equal(result.items[0].dueAt, day(-1).slice(0, 10) + result.items[0].dueAt.slice(10), 'the due date travels to Home');
  assert.equal(result.items[0].href, '/workspace/capabilities/CUSTOMER_MANAGEMENT?recordId=overdue');
  assert.equal(result.items[2].href, '/workspace/work/job', 'a separate job opens on its own page, not in Settings');
  assert.equal(result.items[2].capabilityLabel, 'Job');
});

test('without permission to read work, separate jobs stay out of Home', async () => {
  const result = await listNativeResponsibilities(db({ work_items: [{ id: 'job', organization_id: org, assigned_actor_id: me, status: 'OPEN', updated_at: day(0) }] }),
    { ...context, permissions: ['customer.read', 'customer.write'] });
  assert.deepEqual(result.items, []);
});
