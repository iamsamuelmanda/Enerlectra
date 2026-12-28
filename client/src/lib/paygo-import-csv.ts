import { parseCustomerCsv } from './customer-import-csv';
import { heading } from './open-spreadsheet';

// Existing pay-as-you-go accounts from a business's own spreadsheet, matched by common column names.
export type PaygoImportRow = { accountNumber: string; customerName?: string; phone?: string; planName?: string; amountPaid?: string; paidUntil?: string; deviceSerial?: string };
const columns: Record<keyof PaygoImportRow, string[]> = {
  accountNumber: ['account number', 'account', 'account no', 'account id', 'loan id', 'contract'],
  customerName: ['customer', 'customer name', 'name', 'client'],
  phone: ['phone', 'phone number', 'mobile', 'msisdn'],
  planName: ['plan', 'plan name', 'product', 'package'],
  amountPaid: ['amount paid', 'paid', 'total paid', 'paid to date'],
  paidUntil: ['paid until', 'paid up to', 'expiry', 'expires', 'credit until', 'next due'],
  deviceSerial: ['device serial', 'serial', 'serial number', 'device'],
};
export const paygoHeadings = Object.values(columns).flat();
/** 20/12/2026 is 20 December here, never a month-first date. */
const isoDate = (value: string) => {
  const parts = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  if (!parts) return value;
  const iso = parts[3] + '-' + parts[2].padStart(2, '0') + '-' + parts[1].padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : 'not a date';
};
export function parsePaygoCsv(source: string, rowNumbers: number[] = []): { rows: PaygoImportRow[]; problems: string[] } {
  const table = parseCustomerCsv(source.replace(/^﻿/, ''));
  if (table.length < 2) return { rows: [], problems: ['The file needs a header row and at least one account.'] };
  const header = table[0].map(heading);
  const rowNumber = (index: number) => rowNumbers[index + 1] ?? index + 2;
  const position = Object.fromEntries((Object.keys(columns) as (keyof PaygoImportRow)[]).map(key => [key, header.findIndex(cell => columns[key].includes(cell))])) as Record<keyof PaygoImportRow, number>;
  const problems: string[] = [];
  for (const [key, label] of [['accountNumber', 'an account number'], ['planName', 'a plan']] as const) if (position[key] < 0) problems.push('Add a column for ' + label + '.');
  if (position.customerName < 0 && position.phone < 0) problems.push('Add a customer name or phone column.');
  if (table.length - 1 > 500) problems.push('Import up to 500 accounts at a time.');
  const rows = table.slice(1, 501).map((cells, index) => {
    const row: PaygoImportRow = { accountNumber: '' };
    for (const key of Object.keys(columns) as (keyof PaygoImportRow)[]) { const value = position[key] >= 0 ? (cells[position[key]] ?? '').trim() : ''; if (value) row[key] = value; }
    if (row.amountPaid) row.amountPaid = row.amountPaid.replace(/[^0-9.]/g, '');
    if (row.paidUntil) row.paidUntil = isoDate(row.paidUntil);
    if (row.paidUntil && !Number.isFinite(Date.parse(row.paidUntil))) problems.push('Row ' + rowNumber(index) + ': the paid-up date is not a date (use 31/12/2026).');
    if (!row.accountNumber) problems.push('Row ' + rowNumber(index) + ': the account number is empty.');
    return row;
  });
  return { rows, problems };
}
export async function paygoImportId(source: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('paygo-import:' + source)));
  const hex = [...bytes.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), ((parseInt(hex[16], 16) & 3) | 8).toString(16) + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}
