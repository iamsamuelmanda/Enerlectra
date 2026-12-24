import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSettlementImportCsv } from '../client/src/lib/settlement-import-csv.ts';

test('settlement statements accept quoted references and normalise currency codes', () => {
  assert.deepEqual(parseSettlementImportCsv('provider_transaction_reference,transaction_amount,currency,title\n"txn, 1",12.50,zmw,"Daily, transfer"\n'), [
    { providerTransactionReference: 'txn, 1', transactionAmount: '12.50', currency: 'ZMW', title: 'Daily, transfer' },
  ]);
});

test('settlement statements reject missing columns, invalid money and inconsistent row widths', () => {
  assert.throws(() => parseSettlementImportCsv('reference,transaction_amount,currency\na,1,ZMW\n'), /missing required columns/);
  assert.throws(() => parseSettlementImportCsv('provider_transaction_reference,transaction_amount,currency\na,1.239,ZMW\n'), /at most two decimal places/);
  assert.throws(() => parseSettlementImportCsv('provider_transaction_reference,transaction_amount,currency\na,1,ZMW,extra\n'), /different number of columns/);
});

test('settlement amounts require a statement reference', () => {
  assert.throws(() => parseSettlementImportCsv('provider_transaction_reference,transaction_amount,currency,settlement_amount\na,1,ZMW,1\n'), /needs a settlement reference/);
});
