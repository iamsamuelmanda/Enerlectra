import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeExcelInventoryRows } from '../server/src/services/excelInventoryBridge.ts';

test('Excel inventory bridge maps SKU and stock fields while preserving source and provenance', () => {
  const result = normalizeExcelInventoryRows({
    sourceName: 'Warehouse Stock.csv',
    fieldMappings: { sku: 'Item Code', name: 'Description', quantity: 'On Hand', unit_cost: 'Unit Cost' },
    rows: [{ 'Item Code': 'INV-001', Description: '450W Solar Panel', 'On Hand': 24, 'Unit Cost': 1200 }],
  });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].externalRecordId, 'INV-001');
  assert.equal(result.records[0].entityType, 'ASSET');
  assert.equal(result.records[0].normalized.quantity, 24);
  assert.equal(result.records[0].raw['Unit Cost'], 1200);
  assert.equal(result.records[0].fieldProvenance.quantity.sourceField, 'On Hand');
  assert.match(result.records[0].sourceUri, /^excel:\/\/Warehouse%20Stock\.csv#row=2$/);
});

test('Excel inventory bridge rejects rows without a stable SKU/item identifier', () => {
  const result = normalizeExcelInventoryRows({
    fieldMappings: { name: 'Description', quantity: 'Qty' },
    rows: [{ Description: 'Cable', Qty: 4 }],
  });
  assert.equal(result.records.length, 0);
  assert.deepEqual(result.rejectedRows, [2]);
});

test('Excel inventory bridge enforces bounded batches and valid mapping keys', () => {
  assert.throws(() => normalizeExcelInventoryRows({ rows: Array(501).fill({}), fieldMappings: { sku: 'SKU' } }), /LIMIT/);
  assert.throws(() => normalizeExcelInventoryRows({ rows: [{ SKU: '1' }], fieldMappings: { 'bad target': 'SKU' } }), /MAPPING/);
});

test('Excel inventory bridge accepts real-world spreadsheet headers with spaces and uppercase letters', () => {
  const result = normalizeExcelInventoryRows({
    fieldMappings: { sku: 'Stock Code', quantity: 'Qty Available' },
    rows: [{ 'Stock Code': 'P-100', 'Qty Available': 12 }],
  });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].normalized.sku, 'P-100');
  assert.equal(result.records[0].normalized.quantity, 12);
});
