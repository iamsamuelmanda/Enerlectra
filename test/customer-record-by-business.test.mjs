import test from 'node:test';
import assert from 'node:assert/strict';
import { customerSections } from '../client/src/lib/customer-sections.ts';
import { customerAreaSummaries } from '../server/src/routes/resources.ts';

const none = { paygo: false, payments: false, sales: false, sites: 0, assets: 0, work: 0 };

test('each kind of business sees its own customer page, in its own order', () => {
  const paygo = customerSections(['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'PAYGO', 'COLLECTIONS', 'CUSTOMER_SUPPORT'], ['PAYGO_PROVIDER'], { ...none, paygo: true, payments: true });
  assert.deepEqual(paygo.slice(0, 2), ['paygo', 'payments'], 'pay-as-you-go operators see accounts and money first');
  const installer = customerSections(['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'INSTALLATION', 'WARRANTY', 'FIELD_SERVICE', 'SALES'], ['SOLAR_INSTALLER'], { ...none, sales: true });
  assert.equal(installer[0], 'equipment', 'installers see equipment first');
  assert.ok(!installer.includes('paygo'), 'an installer never sees pay-as-you-go accounts');
  const shop = customerSections(['CUSTOMER_MANAGEMENT', 'SALES', 'COLLECTIONS', 'WARRANTY'], ['DISTRIBUTOR'], { ...none, sales: true, payments: true });
  assert.deepEqual(shop.slice(0, 2), ['sales', 'payments'], 'shops see quotes, invoices and money owed first');
  assert.ok(!shop.includes('sites'), 'a shop without sites switched on is not shown an empty Sites section');
});

test('a business that has said nothing about itself still gets a sensible page, and records always show', () => {
  assert.deepEqual(customerSections([], [], none), [], 'an empty workspace shows no empty sections');
  assert.deepEqual(customerSections([], [], { ...none, assets: 2, work: 1 }), ['work', 'equipment'], 'existing records are never hidden');
});

test('several business types: each section takes its best position across them', () => {
  const both = customerSections(['PAYGO', 'COLLECTIONS', 'SALES', 'SITE_MANAGEMENT'], ['DISTRIBUTOR', 'PAYGO_PROVIDER'], { ...none, paygo: true, payments: true, sales: true });
  assert.deepEqual(both.slice(0, 2).sort(), ['paygo', 'sales'], 'the first section of each business type comes first');
});

function fakeDb(rows) {
  const reads = [];
  const query = table => { reads.push(table); const q = { select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => Promise.resolve({ data: rows[table] ?? [], error: null }) }; return q; };
  return { reads, from: query };
}

test('money sections are read only for work areas the business has switched on and the person may see', async () => {
  const rows = {
    collection_obligations: [{ id: 'o1', description: 'Instalment 3', currency: 'ZMW', amount_due: 500, amount_allocated: 200, due_at: '2027-01-05', status: 'PARTIALLY_PAID' }],
    paygo_accounts: [{ id: 'a1', account_number: 'PG-1', status: 'ACTIVE', paid_until: '2027-01-02', last_payment_at: '2026-12-01', currency: 'ZMW', amount_paid: 1200, full_price: 4800 }],
    paygo_tokens: [{ account_id: 'a1', created_at: '2026-12-01T10:00:00Z', delivery_status: 'SENT' }],
  };
  const shop = fakeDb(rows);
  const shopAreas = await customerAreaSummaries(shop, { organizationId: 'org', permissions: ['organization.manage', 'sales.read', 'paygo.read'], operatingContext: { capabilities: ['SALES', 'COLLECTIONS'] } }, 'c1');
  assert.equal(shopAreas.paygo, undefined, 'PAYGO is off for this business, so accounts are not read');
  assert.ok(!shop.reads.includes('paygo_accounts'));
  assert.equal(shopAreas.payments.open[0].left, 300);
  const noPermission = fakeDb(rows);
  const limited = await customerAreaSummaries(noPermission, { organizationId: 'org', permissions: [], operatingContext: { capabilities: ['PAYGO', 'COLLECTIONS', 'SALES'] } }, 'c1');
  assert.deepEqual(limited, {}, 'without permission nothing is read');
  assert.deepEqual(noPermission.reads, []);
  const paygo = fakeDb(rows);
  const paygoAreas = await customerAreaSummaries(paygo, { organizationId: 'org', permissions: ['paygo.read'], operatingContext: { capabilities: ['PAYGO'] } }, 'c1');
  assert.deepEqual(paygoAreas.paygo.accounts[0].lastToken, { at: '2026-12-01T10:00:00Z', deliveryStatus: 'SENT' });
});
