import assert from 'node:assert/strict';
import test from 'node:test';
import { listNativeResponsibilities } from '../server/src/services/nativeResponsibilities.ts';
import { NATIVE_RECORD_DOMAINS } from '../server/src/services/nativeRecordDomains.ts';

const org = 'a1b2c3d4-0000-4000-8000-000000000001', me = 'a1b2c3d4-0000-4000-8000-000000000002';
const id = n => 'a1b2c3d4-0000-4000-8000-' + String(n).padStart(12, '0');
const time = n => '2026-12-14T0' + n + ':00:00.000Z';

class Query {
  constructor(tables, table) { this.rows = tables[table] ?? []; this.filters = []; }
  select(fields) { this.fields = fields; return this; }
  eq(k, v) { this.filters.push(r => r[k] === v); return this; }
  in(k, vs) { this.filters.push(r => vs.includes(r[k])); return this; }
  order() { return this; }
  limit() { return this; }
  then(yes, no) {
    // Supports PostgREST aliases such as latestServiceVisit:details->latestServiceVisit.
    const pick = r => Object.fromEntries(this.fields.split(',').map(f => {
      const [alias, path] = f.includes(':') ? f.split(':') : [f, f];
      const [col, key] = path.split('->');
      return [alias, key ? r[col]?.[key] ?? null : r[col]];
    }));
    return Promise.resolve({ data: this.rows.filter(r => this.filters.every(f => f(r))).map(pick), error: null }).then(yes, no);
  }
}

test('cases and claims tell their owner what to do about a site visit', async () => {
  const supportCase = (n, extra = {}) => ({ id: id(n), organization_id: org, owner_id: me, status: 'IN_PROGRESS', title: 'Case ' + n, details: {}, updated_at: time(n), ...extra });
  const tables = {
    customer_support_cases: [
      supportCase(1),
      supportCase(2, { details: { latestServiceVisit: { status: 'COMPLETED' } } }),
      supportCase(3, { details: { latestServiceVisit: { status: 'COMPLETED' } } }),
      supportCase(4, { details: { latestServiceVisit: { status: 'FAILED' } } }),
    ],
    warranty_claims: [{ id: id(5), organization_id: org, owner_id: me, status: 'IN_REPAIR', title: 'Claim 5', details: { latestServiceVisit: { status: 'CANCELLED' } }, updated_at: time(5) }],
    service_case_field_visits: [
      { organization_id: org, source_capability: 'CUSTOMER_SUPPORT', source_record_id: id(1), field_service_order_id: id(11) },
      { organization_id: org, source_capability: 'CUSTOMER_SUPPORT', source_record_id: id(2), field_service_order_id: id(12) },
      // Case 3 had a visit completed, then a second visit was booked.
      { organization_id: org, source_capability: 'CUSTOMER_SUPPORT', source_record_id: id(3), field_service_order_id: id(13) },
      { organization_id: org, source_capability: 'CUSTOMER_SUPPORT', source_record_id: id(3), field_service_order_id: id(14) },
    ],
    field_service_orders: [
      { id: id(11), organization_id: org, status: 'DISPATCHED' }, { id: id(12), organization_id: org, status: 'COMPLETED' },
      { id: id(13), organization_id: org, status: 'COMPLETED' }, { id: id(14), organization_id: org, status: 'ACCEPTED' },
    ],
  };
  const db = { from: t => new Query(tables, t) };
  const caps = ['CUSTOMER_SUPPORT', 'WARRANTY'];
  const permissions = caps.flatMap(c => [NATIVE_RECORD_DOMAINS[c].read, NATIVE_RECORD_DOMAINS[c].write]);
  const result = await listNativeResponsibilities(db, { organizationId: org, actorId: me, permissions, operatingContext: { capabilities: caps } });
  const step = n => result.items.find(item => item.id === id(n))?.nextStep;
  assert.match(step(1), /site visit is booked/);
  assert.match(step(2), /visit is done.*resolve the case/);
  assert.match(step(3), /site visit is booked/, 'An open second visit takes priority over an earlier finished one');
  assert.match(step(4), /did not finish.*Arrange another visit/);
  assert.match(step(5), /cancelled.*claim outcome/);
});

test('payment checks tell their owner what is left to do', async () => {
  const pay = (n, extra) => ({ id: id(20 + n), organization_id: org, owner_id: me, status: 'MATCHED', updated_at: time(n), ...extra });
  const tables = { payment_reconciliation_cases: [
    pay(1, { collection_obligation_id: id(90), collection_allocation_id: null, service_delivery_status: 'NOT_TRACKED' }),
    pay(2, { collection_obligation_id: id(90), collection_allocation_id: id(91), service_delivery_status: 'PENDING' }),
    pay(3, { service_delivery_status: 'FAILED' }),
    pay(4, { status: 'OPEN', service_delivery_status: 'NOT_TRACKED' }),
  ] };
  const db = { from: t => new Query(tables, t) };
  const permissions = [NATIVE_RECORD_DOMAINS.PAYMENT_RECONCILIATION.read, NATIVE_RECORD_DOMAINS.PAYMENT_RECONCILIATION.write];
  const result = await listNativeResponsibilities(db, { organizationId: org, actorId: me, permissions, operatingContext: { capabilities: ['PAYMENT_RECONCILIATION'] } });
  const step = n => result.items.find(item => item.id === id(20 + n))?.nextStep;
  assert.match(step(1), /Apply this payment to what the customer owes/);
  assert.match(step(2), /Confirm the customer received their token/);
  assert.match(step(3), /did not arrive.*support case/);
  assert.match(step(4), /Review the transaction and settlement evidence/);
  assert.ok(result.items.every(item => !('amount' in item)), 'Home never shows payment amounts');
});
