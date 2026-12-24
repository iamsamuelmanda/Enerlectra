import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorizeAction } from '../server/src/services/actions.ts';

const tenant = { organizationId: 'qa-organisation', actorId: 'qa-reviewer', permissions: ['action.authorize'] };

function ledger(actionType) {
  const updates = [];
  const db = { from(table) {
    assert.equal(table, 'actions');
    const q = {
      select(columns) {
        if (!updates.length) assert.ok(columns.split(',').includes('action_type'));
        return q;
      },
      eq() { return q; },
      async maybeSingle() { return { data: { action_type: actionType, status: 'PROPOSED' } }; },
      update(payload) { updates.push(payload); return q; },
      async single() { return { data: { status: 'AUTHORIZED' } }; },
    };
    return q;
  } };
  return { db, updates };
}

test('native customer authorization is directed to reviewed approval without writing to the ledger', async () => {
  const { db, updates } = ledger('CREATE_CUSTOMER');
  await assert.rejects(authorizeAction(db, tenant, 'sample-action'), { message: 'NATIVE_CUSTOMER_REVIEW_REQUIRED' });
  assert.deepEqual(updates, []);
});

test('generic Work authorization still uses the normal scoped ledger transition', async () => {
  const { db, updates } = ledger('NOTIFY_TEAM');
  assert.deepEqual(await authorizeAction(db, tenant, 'sample-work-action'), { status: 'AUTHORIZED' });
  assert.deepEqual(updates, [{ status: 'AUTHORIZED', authorized_by_actor_id: tenant.actorId }]);
});

test('connected evidence uses the reviewed approval path, not the manual action endpoint', async () => {
  const { db, updates } = ledger('ATTACH_SUPPORT_EVIDENCE');
  await assert.rejects(authorizeAction(db, tenant, 'sample-support-action'), { message: 'NATIVE_ACTION_REVIEW_REQUIRED' });
  assert.deepEqual(updates, []);
});

const migration = name => readFileSync(new URL(`../supabase/v2/migrations/${name}.sql`, import.meta.url), 'utf8');
const md5 = value => createHash('md5').update(value).digest('hex');

test('reviewed customer authorization uses the existing private one-use fence and preserves the Support contract', () => {
  const sql = migration('223_native_customer_reviewed_authorization');
  const approvals = migration('208_reviewed_native_customer_approvals');
  const support = migration('217_native_support_evidence_review').split('-- Reuse the existing approval transaction')[1].split('create function public.admit')[0];
  const fences = migration('218_native_support_review_authority');
  const [mark, snapshot] = support.split('$anchor$').filter((_, i) => i % 2 === 1);
  const [prepareSupport, recordSupport] = support.split('$insert$').filter((_, i) => i % 2 === 1);
  const approvalBody = approvals.split('AS $function$')[1].split('$function$;')[0];
  const preparedSupport = approvalBody.replace(mark, prepareSupport + mark).replace(snapshot, recordSupport);
  const existingAnchor = fences.split('$anchor$')[1];
  const currentBody = preparedSupport.replace(existingAnchor, fences.split('$approval$')[1] + existingAnchor);
  assert.match(support, new RegExp(md5(approvalBody)));
  assert.match(fences, new RegExp(md5(preparedSupport)));
  assert.match(sql, new RegExp(md5(currentBody)));
  const [customerAnchor, expandedAnchor] = sql.split('$anchor$').filter((_, i) => i % 2 === 1);
  assert.equal(currentBody.split(customerAnchor).length, 2);
  assert.equal(expandedAnchor.replace(" in ('ATTACH_SUPPORT_EVIDENCE','CREATE_CUSTOMER')", "='ATTACH_SUPPORT_EVIDENCE'"), customerAnchor);
  assert.ok(currentBody.indexOf('AGENT_APPROVAL_TARGET_CHANGED') < currentBody.indexOf(customerAnchor));
  assert.match(sql, /when \(old\.action_type = 'CREATE_CUSTOMER' and old\.status = 'PROPOSED' and new\.status = 'AUTHORIZED'\)/);
  assert.match(sql, /delete from private\.native_support_approval_fences f\s+where f\.action_id = new\.id\s+and f\.organization_id = new\.organization_id\s+and f\.decision_actor_id = new\.authorized_by_actor_id\s+and f\.authorized_at = new\.authorized_at\s+and f\.reviewed_target = new\.target;/);
  assert.match(sql, /if not found then\s+raise exception 'NATIVE_CUSTOMER_REVIEW_REQUIRED' using errcode = '42501'/);
  assert.match(sql, /revoke all on function private\.enforce_native_customer_reviewed_authorization\(\) from public, anon, authenticated, service_role/);
});
