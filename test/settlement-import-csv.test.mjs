import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSettlementImportCsv, readStatement } from '../client/src/lib/settlement-import-csv.ts';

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

test('an ordinary bank statement is read, and what is left out is counted', () => {
  const read = readStatement('Date,Description,Reference No.,Debit,Credit,Balance\n1/12,Opening balance,,,,100.00\n2/12,"MUTALE, transfer",FT100,,"1,250.00",1350.00\n3/12,Bank charge,FT101,25.00,,1325.00\n4/12,Cash deposit,,,50.00,1375.00\n', 'ZMW', [6, 7, 8, 9, 10]);
  assert.deepEqual(read, { rows: [{ providerTransactionReference: 'FT100', transactionAmount: '1250.00', currency: 'ZMW', title: 'MUTALE, transfer' }], rowNumbers: [8], moneyOut: 1, notCompleted: 0, noReference: 1 });
});

test('a mobile money statement skips failed and outgoing payments and keeps its own currency', () => {
  const read = readStatement('Transaction ID,Type,Status,Amount (ZMW),Currency\nA1,Credit,Successful,ZMW 175,ZMW\nA2,Credit,Failed,90,ZMW\nA3,Debit,Successful,40,ZMW\nA4,Credit,Successful,-12.5,ZMW\nA5,Credit,Successful,10,usd\n', 'ZMW');
  assert.deepEqual(read.rows.map(row => [row.providerTransactionReference, row.transactionAmount, row.currency]), [['A1', '175.00', 'ZMW'], ['A5', '10.00', 'USD']]);
  assert.deepEqual([read.moneyOut, read.notCompleted], [2, 1]);
});

test('a statement we cannot read says what to add, in plain words', () => {
  assert.throws(() => readStatement('Date,Credit\n1/12,5\n', 'ZMW'), /Reference or Transaction ID/);
  assert.throws(() => readStatement('Reference,Note\nA,5\n', 'ZMW'), /Amount or Credit/);
  assert.throws(() => readStatement('Reference,Amount\nA,1.239\n', 'ZMW'), /more than two decimals/);
  assert.throws(() => readStatement('Reference,Debit,Credit\nA,5,\n', 'ZMW'), /No money received/);
});

test('an ordinary statement keeps the fee, the settled amount and reversals', () => {
  const { rows, notCompleted } = readStatement('Transaction ID,Amount,Fee,Net Amount,Status\nA1,200.00,5.00,195.00,Completed\nA2,-200.00,,,Reversed\nA3,50.00,,,Failed\nA4,75.00,0.00,,Completed', 'ZMW');
  assert.deepEqual(rows, [
    { providerTransactionReference: 'A1', transactionAmount: '200.00', currency: 'ZMW', feeAmount: '5.00', settlementAmount: '195.00', settlementReference: 'A1' },
    { providerTransactionReference: 'A2', transactionAmount: '200.00', currency: 'ZMW', transactionStatus: 'REVERSED' },
    { providerTransactionReference: 'A4', transactionAmount: '75.00', currency: 'ZMW' },
  ]);
  assert.equal(notCompleted, 1);
  assert.throws(() => readStatement('Reference,Amount,Fee\nA1,10,abc1.234', 'ZMW'), /not an amount/);
});

test('fees written on their own lines belong to their payment (the layout pawaPay statements use)', () => {
  const statement = 'Creation date,MSISDN,Transaction ID,Amount,MNO,Type,Balance,Reason,Metadata\n' +
    '2026-12-30T11:47:41,260973456789,dep-1,"1,200.00",AIRTEL OAPI ZMB,Deposit,"11,206.73",TEST,\n' +
    '2026-12-30T11:47:41,260973456789,dep-1,12.00,AIRTEL OAPI ZMB,Deposit pawaPay fees,"11,194.73",TEST,\n' +
    '2026-12-30T11:47:41,260973456789,dep-1,24.00,AIRTEL OAPI ZMB,Deposit pass through fees,"11,170.73",TEST,\n' +
    '2026-12-30T11:49:36,260973456789,dep-2,3.50,AIRTEL OAPI ZMB,Deposit pawaPay fees,"11,167.23",TEST,\n' +
    '2026-12-30T11:49:36,260973456789,dep-2,350.00,AIRTEL OAPI ZMB,Deposit,"11,517.23",TEST,\n' +
    '2026-12-30T11:50:00,260973456789,out-1,40.00,AIRTEL OAPI ZMB,Payout,"11,477.23",TEST,\n';
  const read = readStatement(statement, 'ZMW');
  assert.deepEqual(read.rows.map(row => [row.providerTransactionReference, row.transactionAmount, row.feeAmount, row.settlementAmount]), [
    ['dep-1', '1200.00', '36.00', '1164.00'], ['dep-2', '350.00', '3.50', '346.50'],
  ]);
  assert.deepEqual(read.rowNumbers, [2, 6]); assert.equal(read.moneyOut, 1);
});
