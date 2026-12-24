import { createHash } from 'node:crypto';

export type SpreadsheetRow = Record<string, unknown>;
export type SpreadsheetImportResult = {
  records: Array<{
    externalRecordId: string;
    entityType: 'ASSET';
    sourceUri: string;
    raw: SpreadsheetRow;
    normalized: SpreadsheetRow;
    fieldProvenance: Record<string, { sourceField: string; observedAt: string; confidence: number }>;
    payloadHash: string;
    transformationVersion: 'excel-inventory-v1';
  }>;
  rejectedRows: number[];
};

const FIELD = /^[a-zA-Z][a-zA-Z0-9 _.-]{0,79}$/;

/** Maps an Excel/CSV inventory export into source-preserving Enerlectra asset observations. */
export function normalizeExcelInventoryRows(input: {
  rows: SpreadsheetRow[];
  fieldMappings: Record<string, string>;
  sourceName?: string;
  observedAt?: string;
}): SpreadsheetImportResult {
  if (!Array.isArray(input.rows) || input.rows.length > 500) throw new Error('SPREADSHEET_IMPORT_LIMIT_EXCEEDED');
  const mappings = Object.entries(input.fieldMappings);
  if (!mappings.length || mappings.length > 50 ||
      mappings.some(([target, source]) => !/^[a-z][a-z0-9_.-]{0,79}$/.test(target) || !FIELD.test(source))) {
    throw new Error('SPREADSHEET_FIELD_MAPPING_INVALID');
  }
  const observedAt = input.observedAt ?? new Date().toISOString();
  const sourceName = (input.sourceName ?? 'excel-inventory.csv').replace(/[\\/\r\n]/g, '_').slice(0, 120);
  const records: SpreadsheetImportResult['records'] = [];
  const rejectedRows: number[] = [];
  input.rows.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { rejectedRows.push(index + 2); return; }
    const normalized: SpreadsheetRow = {};
    const fieldProvenance: SpreadsheetImportResult['records'][number]['fieldProvenance'] = {};
    for (const [target, source] of mappings) {
      if (Object.prototype.hasOwnProperty.call(raw, source)) {
        normalized[target] = raw[source];
        fieldProvenance[target] = { sourceField: source, observedAt, confidence: 1 };
      }
    }
    // Excel stock sheets commonly identify an item by SKU, item code or product code.
    const identity = normalized.sku ?? normalized.item_code ?? normalized.product_code ?? normalized.id ?? normalized.code;
    if (identity == null || String(identity).trim() === '' || Object.keys(normalized).length === 0) {
      rejectedRows.push(index + 2); return;
    }
    const externalRecordId = String(identity).trim().slice(0, 200);
    const payloadHash = createHash('sha256').update(JSON.stringify(raw)).digest('hex');
    records.push({
      externalRecordId, entityType: 'ASSET', sourceUri: `excel://${encodeURIComponent(sourceName)}#row=${index + 2}`,
      raw, normalized, fieldProvenance, payloadHash, transformationVersion: 'excel-inventory-v1',
    });
  });
  return { records, rejectedRows };
}
