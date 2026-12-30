import { apiGet, apiPost } from './api';
import type { SettlementImportRow } from './settlement-import-csv';

export type SettlementImportResult = {
  batchId: string;
  imported: number;
  skipped: number;
  failed: number;
  verified: number;
  reversed: number;
  review: number;
  rows: Array<{ row: number; status: 'imported' | 'duplicate' | 'failed' | 'verified' | 'reversed' | 'review'; message?: string }>;
};

export type SettlementImportHistory = {
  batchId: string;
  fileName: string;
  importedAt: string;
  recordCount: number;
};

export function importSettlementCsv(fileName: string, rows: SettlementImportRow[]) {
  return apiPost<SettlementImportResult>('/capability-operations/payment-reconciliation/import', {
    batchId: crypto.randomUUID(),
    fileName,
    rows: rows.map(row => ({
      ...row,
      transactionAmount: Number(row.transactionAmount),
      settlementAmount: row.settlementAmount === undefined ? undefined : Number(row.settlementAmount),
      feeAmount: row.feeAmount === undefined ? undefined : Number(row.feeAmount),
    })),
  });
}

export function listSettlementImports() {
  return apiGet<{ imports: SettlementImportHistory[] }>('/capability-operations/payment-reconciliation/imports');
}
