import assert from 'node:assert/strict';
import test from 'node:test';
import { openPurchaseLine, purchasePosition, recordDelivery, recordReceiptInspection } from '../server/src/platform/inventory/purchaseReceipts.ts';

test('partial delivery enters custody, not accepted stock', () => {
  const line = recordDelivery(openPurchaseLine('PO-01:1', 10), 'GR-01', 6);
  assert.deepEqual(purchasePosition(line), {
    accepted: 0, awaitingInspection: 6, rejected: 0, awaitingDelivery: 4, outstanding: 10, complete: false
  });
  assert.throws(() => recordDelivery(line, 'GR-02', 5), /exceeds/);
});

test('rejected units remain outstanding until a second inspected delivery', () => {
  let line = recordDelivery(openPurchaseLine('PO-01:1', 10), 'GR-01', 6);
  line = recordReceiptInspection(line, 'GR-01', 5, 'QC-01');
  assert.deepEqual(purchasePosition(line), {
    accepted: 5, awaitingInspection: 0, rejected: 1, awaitingDelivery: 5, outstanding: 5, complete: false
  });
  line = recordDelivery(line, 'GR-02', 5);
  assert.equal(purchasePosition(line).complete, false);
  line = recordReceiptInspection(line, 'GR-02', 5, 'QC-02');
  assert.deepEqual(purchasePosition(line), {
    accepted: 10, awaitingInspection: 0, rejected: 1, awaitingDelivery: 0, outstanding: 0, complete: true
  });
});

test('the same delivery and inspection replay without posting twice', () => {
  const delivered = recordDelivery(openPurchaseLine('PO-01:1', 4), 'GR-01', 4);
  const line = recordReceiptInspection(delivered, 'GR-01', 3, 'QC-01');
  assert.equal(recordDelivery(line, 'GR-01', 4), line);
  assert.equal(recordReceiptInspection(line, 'GR-01', 3, 'QC-01'), line);
  assert.throws(() => recordDelivery(line, 'GR-01', 3), /already used/);
  assert.throws(() => recordReceiptInspection(line, 'GR-01', 4, 'QC-01'), /already recorded/);
  assert.equal(purchasePosition(delivered).awaitingInspection, 4);
});

test('hold on missing, duplicate or invalid inspection information', () => {
  let line = recordDelivery(openPurchaseLine('PO-01:1', 4), 'GR-01', 1);
  line = recordDelivery(line, 'GR-02', 2);
  assert.throws(() => recordReceiptInspection(line, 'GR-03', 0, 'QC-03'), /recorded first/);
  assert.throws(() => recordReceiptInspection(line, 'GR-01', 2, 'QC-01'), /valid accepted quantity/);
  assert.throws(() => recordReceiptInspection(line, 'GR-02', 1, ' '), /evidence/);
  line = recordReceiptInspection(line, 'GR-01', 0, 'QC-01');
  assert.throws(() => recordReceiptInspection(line, 'GR-02', 2, 'QC-01'), /another receipt/);
});
