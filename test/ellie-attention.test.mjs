import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { attentionReply, isAttentionQuestion } from '../server/src/services/ellieAttention.ts';
import { attachConversationSources } from '../server/src/platform/intelligence/conversation-sources.ts';

const NOW = new Date('2026-12-29T07:00:00Z'), org = crypto.randomUUID(), me = crypto.randomUUID();
const tenant = extra => ({ organizationId: org, actorId: me, permissions: ['customer.read', 'work.execute', 'work.assign', 'work.read', 'payments.manage', 'site.read', 'situation.read', 'action.authorize'],
  operatingContext: { capabilities: ['CUSTOMER_SUPPORT', 'COLLECTIONS', 'MONITORING'] }, ...extra });

function database(rows, broken = []) {
  return { from(table) {
    const filters = []; let bound = Infinity;
    const run = () => { if (broken.includes(table)) return { data: null, count: null, error: { message: 'down' } };
      const all = (rows[table] ?? []).filter(row => filters.every(f => f(row))); return { data: all.slice(0, bound), count: all.length, error: null }; };
    const q = { select: () => q, order: () => q, or: () => q, limit(n) { bound = n; return q; },
      eq(k, v) { filters.push(r => r[k] === v); return q; }, neq(k, v) { filters.push(r => r[k] !== v); return q; }, is(k, v) { filters.push(r => (r[k] ?? null) === v); return q; },
      in(k, v) { filters.push(r => v.includes(r[k])); return q; }, lt(k, v) { filters.push(r => r[k] < v); return q; }, lte(k, v) { filters.push(r => r[k] <= v); return q; },
      not(k, _op, v) { const out = String(v).replace(/[()]/g, '').split(','); filters.push(r => !out.includes(r[k])); return q; },
      then(resolve, reject) { return Promise.resolve(run()).then(resolve, reject); } };
    return q;
  } };
}
const supportCase = (title, due_at, extra = {}) => ({ id: crypto.randomUUID(), organization_id: org, owner_id: me, title, status: 'OPEN', updated_at: '2026-12-28T10:00:00Z', due_at, ...extra });

test('only a plain question about the person’s own day gets the list', () => {
  for (const yes of ['What needs my attention today?', 'what needs my attention', 'Ellie, what should I do first?', 'Is there anything that needs my attention right now?', 'What’s waiting on me?', 'How should I prioritize the rest of today?'])
    assert.equal(isAttentionQuestion(yes), true, yes);
  for (const no of ['What needs attention at the Kabwe site?', 'What should I charge for a 5kW system?', 'Why do support cases need attention?', 'What should I do about the late invoice?', 'Create a job that needs attention today'])
    assert.equal(isAttentionQuestion(no), false, no);
});

test('Ellie names the real items, overdue first, with the next step', async () => {
  const late = supportCase('Paid but no token', '2026-12-17T10:00:00Z'), later = supportCase('Inverter beeping', '2027-01-02T10:00:00Z');
  const owed = crypto.randomUUID();
  const db = database({ customer_support_cases: [later, late, supportCase('Someone else’s', null, { owner_id: crypto.randomUUID() }), supportCase('Another company', null, { organization_id: crypto.randomUUID() })],
    collection_obligations: [{ id: owed, organization_id: org, status: 'OPEN', customer_id: null, currency: 'ZMW', amount_due: 500, amount_allocated: 300, updated_at: '2026-12-01T00:00:00Z', due_at: '2026-12-01T00:00:00Z' }] });
  const reply = await attentionReply(db, tenant(), NOW);
  assert.equal(reply.summary, '3 things need you, 2 of them overdue.');
  const one = await attentionReply(database({ customer_support_cases: [late] }), tenant(), NOW);
  assert.equal(one.summary, '1 thing needs you, and it’s overdue.');
  assert.match(reply.rationale, /^1\. Paid but no token \(Customer support, overdue since 17 Dec\)\n {3}Next: .+\n2\. A customer owes ZMW 200 \(Payment follow-ups, overdue since 1 Dec\)\n {3}Next: Send the customer a reminder\.\n3\. Inverter beeping \(Customer support, due 2 Jan\)/);
  assert.match(reply.rationale, /Across the business, 1 payment is overdue and 3 jobs are open\./);
  assert.doesNotMatch(reply.rationale, /Someone else|Another company/);
  assert.deepEqual(reply.evidenceUsed, ['attention:CUSTOMER_SUPPORT:' + late.id, 'attention:LATE_PAYMENT:' + owed, 'attention:CUSTOMER_SUPPORT:' + later.id]);

  // Each item opens from the saved conversation, and only while the person may still read it.
  const turn = { role: 'ASSISTANT', content: '', metadata: { attentionList: true, evidenceUsed: reply.evidenceUsed } };
  const [shown] = await attachConversationSources(db, tenant(), [turn], async () => ({ results: [], partial: false }), true);
  assert.deepEqual(shown.sources.map(source => [source.title, source.href]), [
    [late.title, '/workspace/capabilities/CUSTOMER_SUPPORT?recordId=' + late.id],
    ['Customer payment', '/workspace/capabilities/COLLECTIONS?recordId=' + owed + '&remind=1'],
    [later.title, '/workspace/capabilities/CUSTOMER_SUPPORT?recordId=' + later.id]]);
  for (const less of [{ permissions: ['work.read'] }, { operatingContext: { capabilities: [] } }, { organizationId: crypto.randomUUID() }])
    assert.deepEqual((await attachConversationSources(db, tenant(less), [turn], async () => ({ results: [], partial: false }), true))[0].sources, []);
  const [forged] = await attachConversationSources(db, tenant(), [{ ...turn, metadata: { evidenceUsed: reply.evidenceUsed } }], undefined, true);
  assert.deepEqual(forged.sources, [], 'an ordinary answer cannot create these links');
});

test('work turns overdue only once its exact deadline has passed, by the time Ellie was given', async () => {
  // One deadline long past and one far ahead: the computer's own clock would get one of them wrong.
  for (const deadline of ['2020-03-05T10:00:00.000Z', '2099-03-05T10:00:00.000Z']) {
    const at = Date.parse(deadline), owed = crypto.randomUUID(), job = supportCase('Inverter beeping', deadline);
    const earlier = new Date(at - 5 * 86_400_000).toISOString();
    const db = database({ customer_support_cases: [job],
      collection_obligations: [{ id: owed, organization_id: org, status: 'OPEN', customer_id: null, currency: 'ZMW', amount_due: 500, amount_allocated: 300, updated_at: earlier, due_at: earlier }] });
    const work = 'attention:CUSTOMER_SUPPORT:' + job.id, payment = 'attention:LATE_PAYMENT:' + owed;
    for (const [offset, overdue] of [[-1, false], [0, false], [1, true]]) {
      const reply = await attentionReply(db, tenant(), new Date(at + offset)), when = deadline + ' ' + offset + ' ms';
      assert.equal(reply.summary, overdue ? '2 things need you, all overdue.' : '2 things need you, 1 of them overdue.', when);
      assert.match(reply.rationale, overdue ? /Inverter beeping \(Customer support, overdue since 5 Mar\)/ : /Inverter beeping \(Customer support, due 5 Mar\)/, when);
      // The person's own overdue case leads; while it is only upcoming, the late payment does.
      assert.deepEqual(reply.evidenceUsed, overdue ? [work, payment] : [payment, work], when);
    }
  }
});

test('an unread area is said out loud, never reported as nothing waiting', async () => {
  const failed = await attentionReply(database({}, ['customer_support_cases']), tenant(), NOW);
  assert.equal(failed.summary, 'I couldn’t check everything just now.');
  assert.match(failed.rationale, /I couldn’t check the work given to you/);
  const clear = await attentionReply(database({}), tenant(), NOW);
  assert.equal(clear.summary, 'Nothing is waiting on you right now.'); assert.equal(clear.rationale, '');
  const own = { id: 'a', organization_id: org, status: 'PENDING', expires_at: null, requested_by_actor_id: me };
  assert.equal((await attentionReply(database({ agent_approval_requests: [own] }), tenant(), NOW)).summary, 'Nothing is waiting on you right now.');
  assert.equal((await attentionReply(database({ agent_approval_requests: [{ ...own, requested_by_actor_id: 'b' }] }), tenant(), NOW)).summary, '1 request is waiting for a decision.');
});
