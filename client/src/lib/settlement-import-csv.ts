import { parseCustomerCsv } from './customer-import-csv';
import { heading } from './open-spreadsheet';

export type SettlementImportRow = {
  providerKey?: string;
  merchantReference?: string;
  transactionStatus?: string;
  providerTransactionReference: string;
  transactionAmount: string;
  currency: string;
  settlementReference?: string;
  settlementAmount?: string;
  feeAmount?: string;
  title?: string;
};

const requiredColumns = ['provider_transaction_reference', 'transaction_amount', 'currency'];
const optionalColumns = ['provider_key', 'settlement_reference', 'settlement_amount', 'title', 'merchant_reference', 'transaction_status', 'fee_amount'];

export function parseSettlementImportCsv(source: string): SettlementImportRow[] {
  const rows = parseCustomerCsv(source.replace(/^\uFEFF/, ''));
  if (!rows.length) throw new Error('Choose a statement file with a header row and at least one transaction.');
  const headers = rows[0].map(value => value.trim().toLowerCase());
  if (new Set(headers).size !== headers.length) throw new Error('The statement has duplicate column names.');
  const missing = requiredColumns.filter(column => !headers.includes(column));
  if (missing.length) throw new Error('The statement is missing required columns: ' + missing.join(', ') + '.');
  const unsupported = headers.filter(column => !requiredColumns.includes(column) && !optionalColumns.includes(column));
  if (unsupported.length) throw new Error('The statement has unsupported columns: ' + unsupported.join(', ') + '.');
  if (rows.length - 1 > 500) throw new Error('Import up to 500 statement rows at a time.');
  return rows.slice(1).map((values, index) => {
    if (values.length !== headers.length) throw new Error('Statement row ' + (index + 2) + ' has a different number of columns.');
    const value = (name: string) => values[headers.indexOf(name)]?.trim() ?? '';
    const transactionAmount = value('transaction_amount');
    const settlementAmount = value('settlement_amount');
    const money = /^\d+(?:\.\d{1,2})?$/;
    if (!value('provider_transaction_reference')) throw new Error('Statement row ' + (index + 2) + ' is missing a transaction reference.');
    if (!money.test(transactionAmount) || Number(transactionAmount) <= 0) throw new Error('Statement row ' + (index + 2) + ' must have a positive amount with at most two decimal places.');
    if (!/^[A-Za-z]{3}$/.test(value('currency'))) throw new Error('Statement row ' + (index + 2) + ' must have a three-letter currency code.');
    if (settlementAmount && (!money.test(settlementAmount) || Number(settlementAmount) < 0)) throw new Error('Statement row ' + (index + 2) + ' has an invalid settlement amount.');
    const feeAmount = value('fee_amount');
    if (feeAmount && !money.test(feeAmount)) throw new Error('Statement row ' + (index + 2) + ' has an invalid fee.');
    if (Number(settlementAmount) > 0 && !value('settlement_reference')) throw new Error('Statement row ' + (index + 2) + ' needs a settlement reference when an amount is provided.');
    const merchantReference = value('merchant_reference');
    const transactionStatus = value('transaction_status').toUpperCase();
    if ((merchantReference || transactionStatus) &&
       (!value('provider_key') || !merchantReference || !['CONFIRMED','REVERSED','PENDING','FAILED'].includes(transactionStatus))) {
      throw new Error('Statement row ' + (index + 2) + ' needs a provider, merchant account reference and valid transaction status.');
    }
    return {
      providerTransactionReference: value('provider_transaction_reference'),
      transactionAmount,
      currency: value('currency').toUpperCase(),
      ...(merchantReference ? {merchantReference, transactionStatus} : {}),
      ...(value('provider_key') ? { providerKey: value('provider_key') } : {}),
      ...(value('settlement_reference') ? { settlementReference: value('settlement_reference') } : {}),
      ...(settlementAmount ? { settlementAmount } : {}),
      ...(feeAmount ? { feeAmount } : {}),
      ...(value('title') ? { title: value('title') } : {}),
    };
  });
}

// An ordinary bank or mobile-money statement. Column names are matched loosely. Only money that came in
// becomes a payment to check; everything left out is counted so nothing disappears quietly.
const statementColumns = {
  reference: ['transaction id', 'transaction reference', 'transaction ref', 'transaction no', 'transaction number', 'txn id', 'txn ref', 'reference', 'reference no', 'reference number', 'ref', 'ref no', 'receipt no', 'receipt number', 'financial transaction id', 'bank reference', 'payment reference'],
  moneyIn: ['credit', 'credits', 'credit amount', 'cr', 'paid in', 'money in', 'deposit', 'deposits', 'amount received', 'received'],
  moneyOut: ['debit', 'debits', 'debit amount', 'dr', 'withdrawal', 'withdrawals', 'withdrawn', 'paid out', 'money out'],
  amount: ['amount', 'transaction amount', 'value', 'amount zmw'],
  direction: ['dr cr', 'cr dr', 'debit credit', 'credit debit', 'type', 'transaction type', 'direction'],
  fee: ['fee', 'fees', 'charge', 'charges', 'transaction fee', 'provider fee', 'commission'],
  settled: ['net amount', 'net', 'settled amount', 'amount settled', 'settlement amount'],
  currency: ['currency', 'ccy'],
  status: ['status', 'transaction status'],
  title: ['description', 'narration', 'details', 'narrative', 'particulars', 'transaction details', 'from', 'payer', 'customer name'],
} as const;
type StatementColumn = keyof typeof statementColumns;
export const statementHeadings: string[] = [...requiredColumns, ...optionalColumns, ...Object.values(statementColumns).flat()];
export type Statement = { rows: SettlementImportRow[]; rowNumbers: number[]; moneyOut: number; notCompleted: number; noReference: number };

export function readStatement(source: string, currency: string, sourceRows: number[] = []): Statement {
  const table = parseCustomerCsv(source.replace(/^\uFEFF/, ''));
  const names = (table[0] ?? []).map(value => value.trim().toLowerCase());
  if (names.includes('provider_transaction_reference')) {
    const rows = parseSettlementImportCsv(source);
    return { rows, rowNumbers: rows.map((_, index) => sourceRows[index + 1] ?? index + 2), moneyOut: 0, notCompleted: 0, noReference: 0 };
  }
  const header = (table[0] ?? []).map(heading);
  const at = (key: StatementColumn) => statementColumns[key].map(name => header.indexOf(name)).find(index => index >= 0) ?? -1;
  const reference = at('reference'), moneyIn = at('moneyIn'), moneyOut = at('moneyOut'), amount = at('amount');
  if (reference < 0) throw new Error('We couldn’t find the transaction reference in this statement. Add a heading such as Reference or Transaction ID.');
  if (moneyIn < 0 && amount < 0) throw new Error('We couldn’t find the money received in this statement. Add a heading such as Amount or Credit.');

  const result: Statement = { rows: [], rowNumbers: [], moneyOut: 0, notCompleted: 0, noReference: 0 };
  // Some providers, such as pawaPay, write each fee on its own line under the payment's reference.
  // Those lines belong to the payment: they are its fee, never another payment.
  const isFeeLine = (cells: string[]) => at('direction') >= 0 && /\b(fee|fees|charge|charges|commission)\b/i.test(cells[at('direction')] ?? '');
  const feeCents = new Map<string, number>();
  for (const cells of table.slice(1)) {
    if (!isFeeLine(cells)) continue;
    const key = (cells[reference] ?? '').trim(), cents = Math.abs(Number((cells[moneyIn >= 0 ? moneyIn : amount] ?? '').replace(/[A-Za-z,\s+]/g, ''))) * 100;
    if (key && Number.isFinite(cents)) feeCents.set(key, (feeCents.get(key) ?? 0) + Math.round(cents));
  }
  const paid = new Set<string>();
  table.slice(1).forEach((cells, index) => {
    if (isFeeLine(cells)) return;
    const row = sourceRows[index + 1] ?? index + 2;
    const cell = (position: number) => position >= 0 ? (cells[position] ?? '').trim() : '';
    const written = cell(moneyIn >= 0 ? moneyIn : amount);
    const number = Number(written.replace(/[A-Za-z,\s+]/g, '').replace(/^\((.*)\)$/, '-$1') || 0);
    if (written && !Number.isFinite(number)) throw new Error('Row ' + row + ': “' + written.slice(0, 30) + '” is not an amount.');
    const reversed = number !== 0 && /revers/i.test(cell(at('status'))) && Boolean(cell(reference));
    const direction = cell(at('direction')).toLowerCase();
    const isOut = number < 0 || /\bdr$/i.test(written) || /^(dr|d|debit|withdrawal|payment out|sent|payout|refund)$/.test(direction) ||
      (number === 0 && moneyOut >= 0 && /[1-9]/.test(cell(moneyOut)));
    if (isOut && !reversed) { result.moneyOut++; return; }
    if (number === 0) return; // Opening balances, totals and blank lines.
    if (!reversed && /fail|revers|pending|cancel|declin|reject/i.test(cell(at('status')))) { result.notCompleted++; return; }
    if (!cell(reference)) { result.noReference++; return; }
    if (Math.abs(number * 100 - Math.round(number * 100)) > 1e-6) throw new Error('Row ' + row + ': the amount has more than two decimals.');
    const rowCurrency = (cell(at('currency')) || currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(rowCurrency)) throw new Error('Row ' + row + ': use a three-letter currency such as ZMW.');
    const title = cell(at('title')).slice(0, 250);
    const extra = (key: 'fee' | 'settled') => {
      const value = cell(at(key)).replace(/[A-Za-z,\s+]/g, '').replace(/^-/, '');
      if (value && !/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error('Row ' + row + ': “' + cell(at(key)).slice(0, 30) + '” is not an amount.');
      return value;
    };
    const key = cell(reference), onItsOwnLine = reversed || paid.has(key) ? 0 : feeCents.get(key) ?? 0;
    if (!reversed) paid.add(key);
    const cents = Math.round(Math.abs(number) * 100);
    const fee = extra('fee') || (onItsOwnLine ? (onItsOwnLine / 100).toFixed(2) : '');
    const settled = extra('settled') || (onItsOwnLine && onItsOwnLine < cents ? ((cents - onItsOwnLine) / 100).toFixed(2) : '');
    result.rows.push({ providerTransactionReference: cell(reference).slice(0, 160), transactionAmount: Math.abs(number).toFixed(2), currency: rowCurrency, ...(title ? { title } : {}),
      ...(reversed ? { transactionStatus: 'REVERSED' } : {
        ...(Number(fee) > 0 ? { feeAmount: fee } : {}),
        ...(Number(settled) > 0 ? { settlementAmount: settled, settlementReference: cell(reference).slice(0, 160) } : {}),
      }) });
    result.rowNumbers.push(row);
  });
  if (!result.rows.length) throw new Error('No money received was found in this statement.');
  if (result.rows.length > 500) throw new Error('This statement has more than 500 payments received. Split it into smaller files.');
  return result;
}
