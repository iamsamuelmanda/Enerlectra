import assert from 'node:assert/strict';
import test from 'node:test';
import { selectEllieSignal } from '../client/src/lib/ellie-activity-signal.ts';
import { canApproveEllieRequest } from '../server/src/services/agentApprovalAvailability.ts';

const now = Date.parse('2026-12-10T12:00:00Z');
const pending = { status: 'PENDING', canApprove: true, expiresAt: '2026-12-11T00:00:00Z' };
const situation = { id: '20f398ac-f717-4584-bbc2-ecd05c5bffae', severity: 'CRITICAL', status: 'INVESTIGATING' };
const verified = { notification_type: 'VERIFIED_OPERATIONAL_OUTCOME', notificationSource: 'verified_outcome', deliveryStatus: 'AVAILABLE_IN_APP', readAt: null };
const choose = input => selectEllieSignal({ checking: false, approvals: [], situations: [], notifications: [], ...input }, now);

test('signal follows real request lifecycle, and directs urgency to its exact open critical record', () => {
  assert.equal(choose({}), null);
  assert.deepEqual(choose({ checking: true }), { kind: 'checking' });
  assert.deepEqual(choose({ approvals: [pending], notifications: [verified], situations: [situation] }), {
    kind: 'urgent', href: '/workspace/situation/' + situation.id,
  });
  assert.equal(choose({ situations: [{ ...situation, severity: 'HIGH' }, { ...situation, status: 'RESOLVED' }] }), null);
  assert.equal(choose({ situations: [{ ...situation, id: '//not-a-record' }] }), null);
});

test('only current actionable approvals and delivered unread verified receipts are signals', () => {
  assert.deepEqual(choose({ approvals: [pending] }), { kind: 'approval', href: '/workspace/settings/approvals' });
  assert.equal(choose({ approvals: [{ ...pending, canApprove: undefined }, { ...pending, expiresAt: new Date(now).toISOString() }] }), null);
  assert.deepEqual(choose({ notifications: [verified] }), { kind: 'verified', href: '/workspace/notifications' });
  for (const override of [{ notificationSource: 'legacy' }, { notification_type: 'ELLIE_REVIEW_COMPLETED' }, {
    deliveryStatus: 'QUEUED',
  }, { readAt: new Date(now).toISOString() }, { active: false }]) {
    assert.equal(choose({ notifications: [{ ...verified, ...override }] }), null);
  }
});

test('canonical Ellie approval projection excludes stale and conflicted requests', () => {
  const request = { status: 'PENDING', requested_by_actor_id: 'requester', expires_at: pending.expiresAt,
    agent_run_id: 'run', agent_step_id: 'step', action_id: 'action', consequence_class: 'CASE_UPDATE' };
  const run = { agent_key: 'ellie', status: 'WAITING_APPROVAL', requested_by_actor_id: 'another-requester' };
  const step = { agent_run_id: 'run', status: 'WAITING_APPROVAL' };
  const action = { status: 'PROPOSED', requested_by_actor_id: 'action-requester', consequence_class: 'CASE_UPDATE' };
  const allowed = (a = request, r = run, s = step, x = action) => canApproveEllieRequest('reviewer', a, r, s, x, now);
  assert.equal(allowed(), true);
  for (const actor of ['requester', 'another-requester', 'action-requester', '']) {
    assert.equal(canApproveEllieRequest(actor, request, run, step, action, now), false);
  }
  assert.equal(allowed({ ...request, expires_at: new Date(now).toISOString() }), false);
  assert.equal(allowed({ ...request, expires_at: 'invalid' }), false);
  assert.equal(allowed(request, { ...run, agent_key: 'other' }), false);
  assert.equal(allowed(request, { ...run, status: 'QUEUED' }), false);
  assert.equal(allowed(request, run, { ...step, agent_run_id: 'other' }), false);
  assert.equal(allowed(request, run, { ...step, status: 'COMPLETED' }), false);
  assert.equal(allowed(request, run, step, { ...action, status: 'AUTHORIZED' }), false);
  assert.equal(allowed(request, run, step, { ...action, consequence_class: 'OTHER' }), false);
});

test('urgent signal is a scoped database read that does not consume the AI budget', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8');
  const mount = source.indexOf("app.use('/api/intelligence/ellie/notifications'");
  const budget = source.indexOf("app.use('/api/intelligence', aiLimiter, enforceAiDailyQuota)");
  assert.ok(mount >= 0 && mount < budget);
  const router = await readFile(new URL('../server/src/routes/ellieNotifications.ts', import.meta.url), 'utf8');
  const signal = router.split("router.get('/urgent-signal'")[1].split("router.get('/preferences'")[0];
  assert.match(signal,/permissions.includes\('recommendation.read'\)/);
  assert.match(signal,/permissions.includes\('situation.read'\)/);
  assert.match(signal,/\.eq\('organization_id',context.organizationId\)/);
});
