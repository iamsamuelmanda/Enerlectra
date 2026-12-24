import assert from 'node:assert/strict';
import test from 'node:test';
import { decideStockReturn, describeStockCount } from '../server/src/platform/inventory/returnToStock.ts';

const actor = { organizationId: 'tenant-demo', actorId: 'warehouse-staff',
  permissions: ['return.receive', 'return.inspect', 'return.disposition', 'stock.count'] };
const common = { organizationId: actor.organizationId, returnId: 'return-001', at: '2026-12-09T10:00:00Z' };
const receive = { ...common, type: 'RECEIVE', revision: 0, commandId: 'received', serial: 'BAT-014',
  productId: 'battery', locationId: 'Lusaka', reason: 'Second-life intake' };
const inspect = { ...common, type: 'INSPECT', revision: 1, commandId: 'inspected',
  evidenceId: 'trusted-inspection-1', result: 'PASSED' };
const restock = { ...common, type: 'DISPOSE', revision: 2, commandId: 'restocked',
  evidenceId: inspect.evidenceId, destination: 'SELLABLE', reason: 'Passed; suitable for resale' };
const approve = (events, command) => {
  const result = decideStockReturn(events, actor, command);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.event;
};

test('intake enters quarantine, passing inspection alone does not move stock', () => {
  const intake = approve([], receive);
  const inspection = approve([intake], inspect);
  assert.deepEqual([intake.from, intake.to, intake.serial], [null, 'QUARANTINE', 'BAT-014']);
  assert.equal(inspection.type, 'INSPECTED');
  assert.equal('to' in inspection, false);
  const movement = approve([intake, inspection], restock);
  assert.deepEqual([movement.revision, movement.from, movement.to, movement.evidenceId, movement.actorId],
    [3, 'QUARANTINE', 'SELLABLE', inspect.evidenceId, actor.actorId]);
  assert.equal(Object.isFrozen(movement), true);
  assert.equal('warrantyStatus' in movement, false);
});

test('unauthorised disposition and missing or failed evidence never produce a release', () => {
  const intake = approve([], receive);
  const failed = approve([intake], { ...inspect, result: 'FAILED' });
  const noEvidence = decideStockReturn([intake], actor, { ...restock, revision: 1 });
  const noPermission = decideStockReturn([intake, failed], { ...actor, permissions: ['return.inspect'] }, restock);
  const failure = decideStockReturn([intake, failed], actor, restock);
  assert.deepEqual([noEvidence.code, noPermission.code, failure.code], ['ILLEGAL_STATE', 'FORBIDDEN', 'ILLEGAL_STATE']);
  for (const destination of ['REPAIR', 'RECYCLE', 'VENDOR_RETURN']) {
    assert.equal(approve([intake, failed], { ...restock, destination, reason: 'Failed inspection' }).to, destination);
  }
});

test('superseded inspection evidence does not authorise restocking', () => {
  const intake = approve([], receive);
  const first = approve([intake], inspect);
  const latest = approve([intake, first], { ...inspect, evidenceId: 'inspection-2', revision: 2,
    commandId: 'inspected-again', result: 'INCONCLUSIVE' });
  assert.deepEqual(decideStockReturn([intake, first, latest], actor, { ...restock, revision: 3 }),
    { ok: false, code: 'ILLEGAL_STATE' });
});

test('exact replay keeps original immutable movement and conflicting retry is rejected', () => {
  const intake = approve([], receive);
  const inspection = approve([intake], inspect);
  const movement = approve([intake, inspection], restock);
  const ledger = [intake, inspection, movement];
  const replay = decideStockReturn(ledger, actor, { ...restock, at: '2026-12-09T10:05:00Z' });
  assert.equal(replay.replay, true);
  assert.equal(replay.event, movement);
  assert.deepEqual(decideStockReturn(ledger, actor, { ...restock, destination: 'RECYCLE' }),
    { ok: false, code: 'COMMAND_CONFLICT' });
  assert.deepEqual(decideStockReturn(ledger, actor, { ...restock, commandId: 'new-stale' }),
    { ok: false, code: 'STALE' });
});

test('a submitted stock count describes variance and cannot adjust stock', () => {
  const count = { organizationId: actor.organizationId, snapshotId: 'count-01', productId: 'battery',
    locationId: 'Lusaka', bucket: 'SELLABLE', expected: 8, physical: 7 };
  const discrepancy = describeStockCount(actor, count);
  assert.equal(discrepancy.status, 'REVIEW_REQUIRED');
  assert.equal(discrepancy.variance, -1);
  assert.equal(discrepancy.stockAdjusted, false);
  assert.equal(count.expected, 8);
  assert.equal(describeStockCount(actor, { ...count, physical: 8 }).status, 'MATCHED');
  assert.deepEqual(describeStockCount(actor, { ...count, physical: -1 }), { ok: false, code: 'INVALID' });
});
