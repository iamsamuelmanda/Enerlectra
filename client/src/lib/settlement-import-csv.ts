import { parseCustomerCsv } from './customer-import-csv';

export type SettlementImportRow = {
  providerKey?: string;
  merchantReference?: string;
  transactionStatus?: string;
  providerTransactionReference: string;
  transactionAmount: string;
  currency: string;
  settlementReference?: string;
  settlementAmount?: string;
  title?: string;
};

const requiredColumns = ['provider_transaction_reference', 'transaction_amount', 'currency'];
const optionalColumns = ['provider_key', 'settlement_reference', 'settlement_amount', 'title', 'merchant_reference', 'transaction_status'];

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
      ...(value('title') ? { title: value('title') } : {}),
    };
  });
}
