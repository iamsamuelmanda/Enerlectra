import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentFindings } from '../server/src/services/paymentFindings.ts';

const now = Date.parse('2026-12-30T10:00:00Z'), ago = days => new Date(now - days * 86_400_000).toISOString();
const base = { id: 'a', status: 'OPEN', customer_id: 'c', currency: 'ZMW', transaction_amount: '200.00', settlement_amount: null, provider_fee_amount: null, collection_allocation_id: 'x', created_at: ago(0), details: {} };
const confirmed = (extra = {}, at = ago(0)) => ({ providerConfirmation: { confirmedAt: at, testMoney: false, ...extra } });
const codes = (row, others) => paymentFindings({ ...base, ...row }, others, now).map(item => item.code);

test('nothing is said about a payment whose evidence agrees', () => {
  assert.deepEqual(codes({ details: confirmed() }), []);
  assert.deepEqual(codes({ status: 'MATCHED', details: confirmed(), settlement_amount: '195.00', provider_fee_amount: '5.00' }), []);
  assert.deepEqual(codes({ status: 'RESOLVED', settlement_amount: '1.00' }), []);
});
test('each disagreement is named with a next step for a person', () => {
  assert.deepEqual(codes({ details: confirmed({}, ago(3)) }), ['NOT_SETTLED']);
  assert.deepEqual(codes({ details: confirmed({ testMoney: true }, ago(3)) }), ['TEST_MONEY']);
  assert.deepEqual(codes({ settlement_amount: '195.00' }), ['SETTLED_SHORT']);
  assert.deepEqual(codes({ settlement_amount: '205.00' }), ['SETTLED_OVER']);
  assert.deepEqual(codes({ details: { staffRecording: {} } }), ['NOT_CONFIRMED']);
  assert.deepEqual(codes({ details: { ...confirmed(), statementEvidence: { status: 'REVERSED' } } }), ['REVERSED']);
  assert.deepEqual(codes({ details: { ...confirmed(), statementEvidence: { status: 'REVERSED' }, balanceCorrection: { at: ago(0) } } }), []);
  assert.deepEqual(codes({ collection_allocation_id: null, details: confirmed({ reviewReason: 'COLLECTION_OVER_ALLOCATION' }) }), ['PAID_TOO_MUCH']);
  assert.deepEqual(codes({ collection_allocation_id: null, details: confirmed({ reviewReason: 'REFERENCE_ALREADY_USED' }) }), ['REFERENCE_ALREADY_USED']);
  assert.deepEqual(codes({ details: confirmed() }, [{ ...base, id: 'b', details: { staffRecording: {} } }]), ['POSSIBLE_DUPLICATE']);
  assert.deepEqual(codes({ details: confirmed() }, [{ ...base, id: 'b', customer_id: 'other', details: { staffRecording: {} } }]), []);
  for (const item of paymentFindings({ ...base, settlement_amount: '195.00' }, [], now)) assert.ok(item.recommendation.length > 20);
});
