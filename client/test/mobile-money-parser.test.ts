import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCustomerPaymentReceiptText,
  matchPaygoAccountId,
  parseMobileMoneyMessage,
  projectPaygoPayment,
  suggestPaygoPresets,
} from '../src/lib/mobile-money-parser';

test('parseMobileMoneyMessage parses Airtel Money, MTN MoMo, M-Pesa, and spoken cash notes', () => {
  const airtel = parseMobileMoneyMessage('You have received ZMW 250.00 from 0977123456 Chanda Mwale. Ref: AM-2026-993104');
  assert.equal(airtel.amount, 250);
  assert.equal(airtel.currency, 'ZMW');
  assert.equal(airtel.provider, 'AIRTEL_MONEY');
  assert.equal(airtel.reference, 'AM-2026-993104');
  assert.equal(airtel.payerPhone, '0977123456');
  assert.equal(airtel.payerName, 'Chanda Mwale');
  assert.equal(airtel.confidence, 'HIGH');

  const airtelRefOverride = parseMobileMoneyMessage('You have received ZMW 175.00 from 0966200302 Chipo Phiri. Ref: AM-TEST-7741');
  assert.equal(airtelRefOverride.provider, 'AIRTEL_MONEY');
  assert.equal(airtelRefOverride.reference, 'AM-TEST-7741');

  const mtn = parseMobileMoneyMessage('MTN MoMo: K175 received from 0966500605 Mutale Logistics TxID 8841209');
  assert.equal(mtn.amount, 175);
  assert.equal(mtn.currency, 'ZMW');
  assert.equal(mtn.provider, 'MTN_MOMO');
  assert.equal(mtn.reference, '8841209');
  assert.equal(mtn.payerPhone, '0966500605');

  const mpesa = parseMobileMoneyMessage('Confirmed. KSh 1,200.00 received from MARY NJERI 0712345678 on 26/12/26. Ref: TK92AB3C1');
  assert.equal(mpesa.amount, 1200);
  assert.equal(mpesa.currency, 'KES');
  assert.equal(mpesa.reference, 'TK92AB3C1');

  const spoken = parseMobileMoneyMessage('two hundred fifty kwacha cash from Chipo');
  assert.equal(spoken.amount, 250);
  assert.equal(spoken.currency, 'ZMW');
  assert.equal(spoken.provider, 'CASH');
});

test('matchPaygoAccountId matches by phone digits, account number, or customer name', () => {
  const accounts = [
    { id: 'a1', account_number: 'PG-1042', customer: { name: 'Mutale Logistics', phone: '+260966500605' } },
    { id: 'a2', account_number: 'PG-1048', customer: { name: 'Chipo Phiri', phone: '+260977111222' } },
  ];

  assert.equal(matchPaygoAccountId(accounts, { payerPhone: '0966500605', payerName: null, rawText: '' }), 'a1');
  assert.equal(matchPaygoAccountId(accounts, { payerPhone: null, payerName: null, rawText: 'Paid for PG-1048 today' }), 'a2');
  assert.equal(matchPaygoAccountId(accounts, { payerPhone: null, payerName: 'Chipo', rawText: 'Cash from Chipo' }), 'a2');
});

test('suggestPaygoPresets and projectPaygoPayment handle deposits, top-ups, and payoffs', () => {
  const awaiting = {
    status: 'AWAITING_DEPOSIT',
    deposit_amount: 1200,
    deposit_days: 30,
    daily_rate: 25,
    full_price: 9500,
    amount_paid: 0,
    paid_until: null,
  };
  const depositPresets = suggestPaygoPresets(awaiting);
  assert.equal(depositPresets[0]?.amount, 1200);
  assert.equal(depositPresets[0]?.kind, 'DEPOSIT');

  const activated = projectPaygoPayment(awaiting, 1200, Date.UTC(2026, 11, 26, 10, 0, 0));
  assert.equal(activated.activatesKit, true);
  assert.equal(activated.statusAfter, 'ACTIVE');
  assert.equal(activated.daysAdded, 30);

  const active = {
    status: 'ACTIVE',
    deposit_amount: 1200,
    deposit_days: 30,
    daily_rate: 25,
    full_price: 9500,
    amount_paid: 9400,
    paid_until: new Date(Date.UTC(2026, 11, 27, 10, 0, 0)).toISOString(),
  };
  const activePresets = suggestPaygoPresets(active);
  assert.ok(activePresets.some(item => item.kind === 'PAYOFF' && item.amount === 100));

  const paidOff = projectPaygoPayment(active, 100, Date.UTC(2026, 11, 26, 10, 0, 0));
  assert.equal(paidOff.paysOffAccount, true);
  assert.equal(paidOff.statusAfter, 'PAID_OFF');
  assert.equal(paidOff.remainingAfter, 0);

  const receipt = buildCustomerPaymentReceiptText({
    businessName: 'Copperbelt PAYGo',
    customerName: 'Chipo Phiri',
    accountNumber: 'PG-1048',
    amount: 175,
    currency: 'ZMW',
    daysAdded: 7,
    paidUntil: '2027-01-02T10:00:00.000Z',
    tokenHint: '…4821',
  });
  assert.ok(receipt.includes('PG-1048'));
  assert.ok(receipt.includes('Token ending 4821 recorded as delivered'));
  assert.ok(receipt.includes('not provider-verified or a tax invoice'));
  assert.doesNotMatch(receipt, /Token: /);
});
