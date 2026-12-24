import test from 'node:test';
import assert from 'node:assert/strict';
import { byOpenedMost, openedMostRank } from '../client/src/lib/home-order.ts';

const areas = ['CUSTOMER_MANAGEMENT', 'SALES', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'PAYGO', 'SITE_MANAGEMENT', 'STOCK', 'INSTALLATION', 'FIELD_SERVICE', 'MAINTENANCE', 'CONTRACT_MANAGEMENT', 'MONITORING'];
const sorted = models => byOpenedMost(areas, models, area => [area]);

test('each kind of business sees what it opens most first', () => {
  assert.equal(sorted(['PAYGO_PROVIDER'])[0], 'PAYGO');
  assert.equal(sorted(['SOLAR_INSTALLER'])[0], 'INSTALLATION');
  assert.deepEqual(sorted(['DISTRIBUTOR']).slice(0, 2), ['SALES', 'STOCK']);
  assert.equal(sorted(['MINI_GRID'])[0], 'PAYMENT_RECONCILIATION');
  assert.equal(sorted(['OPERATIONS_AND_MAINTENANCE'])[0], 'FIELD_SERVICE');
  assert.equal(sorted(['ENERGY_AS_A_SERVICE'])[0], 'CONTRACT_MANAGEMENT');
});

test('a business that has not said what it does keeps the usual order', () => {
  assert.deepEqual(sorted([]), areas);
  assert.equal(openedMostRank([])('PAYGO'), Number.MAX_SAFE_INTEGER);
});

test('several business types: each area takes its best position, and nothing is dropped', () => {
  const both = sorted(['DISTRIBUTOR', 'PAYGO_PROVIDER']);
  assert.deepEqual(both.slice(0, 2).sort(), ['PAYGO', 'SALES']);
  assert.deepEqual([...both].sort(), [...areas].sort());
});

test('groups rank by their best entry; ties keep the given order', () => {
  const groups = [{ key: 'customers', areas: ['CUSTOMER_MANAGEMENT'] }, { key: 'payments', areas: ['SALES', 'PAYGO'] }, { key: 'service', areas: ['FIELD_SERVICE'] }];
  assert.deepEqual(byOpenedMost(groups, ['PAYGO_PROVIDER'], g => g.areas).map(g => g.key), ['payments', 'customers', 'service']);
  assert.deepEqual(byOpenedMost(groups, ['SOLAR_INSTALLER'], g => g.areas).map(g => g.key), ['service', 'payments', 'customers']);
});
