import { parseCustomerCsv } from './customer-import-csv';

// Products and opening stock from a spreadsheet saved as CSV. Column names are matched loosely,
// so an existing stock sheet usually works without renaming its columns.
export type StockImportRow = { sku: string; name: string; category?: string; unit?: string; tracksSerials?: boolean; reorderLevel?: string; unitCost?: string; salePrice?: string; location?: string; quantity?: string; serialNumbers?: string[] };
const columns: Record<keyof StockImportRow, string[]> = {
  sku: ['sku', 'code', 'item code', 'product code', 'part number'],
  name: ['name', 'product', 'product name', 'item', 'description'],
  category: ['category', 'type', 'group'],
  unit: ['unit', 'uom', 'unit of measure'],
  tracksSerials: ['serial tracked', 'tracks serials', 'serialised', 'serialized', 'has serial numbers'],
  reorderLevel: ['reorder level', 'reorder', 'minimum', 'min stock'],
  unitCost: ['unit cost', 'cost', 'cost price', 'buying price'],
  salePrice: ['sale price', 'price', 'selling price', 'unit price'],
  location: ['location', 'warehouse', 'store', 'branch'],
  quantity: ['quantity', 'qty', 'on hand', 'stock', 'opening stock'],
  serialNumbers: ['serial numbers', 'serials', 'serial number'],
};
const yes = (value: string) => /^(y|yes|true|1)$/i.test(value.trim());

export function parseStockCsv(source: string): { rows: StockImportRow[]; problems: string[]; unknownColumns: string[] } {
  const table = parseCustomerCsv(source.replace(/^﻿/, ''));
  if (table.length < 2) return { rows: [], problems: ['The file needs a header row and at least one product.'], unknownColumns: [] };
  const header = table[0].map(cell => cell.trim().toLowerCase());
  const position = Object.fromEntries((Object.keys(columns) as (keyof StockImportRow)[]).map(key => [key, header.findIndex(cell => columns[key].includes(cell))])) as Record<keyof StockImportRow, number>;
  const unknownColumns = table[0].filter((_, i) => !Object.values(position).includes(i)).map(cell => cell.trim()).filter(Boolean);
  const problems: string[] = [];
  if (position.sku < 0) problems.push('Add a SKU or code column.');
  if (position.name < 0) problems.push('Add a name or product column.');
  if (table.length - 1 > 500) problems.push('Import up to 500 products at a time.');
  const rows = table.slice(1, 501).map((cells, index) => {
    const cell = (key: keyof StockImportRow) => position[key] >= 0 ? (cells[position[key]] ?? '').trim() : '';
    const serials = cell('serialNumbers').split(/[;|\n]/).map(item => item.trim()).filter(Boolean);
    const row: StockImportRow = { sku: cell('sku'), name: cell('name') };
    for (const key of ['category', 'unit', 'reorderLevel', 'unitCost', 'salePrice', 'location', 'quantity'] as const) if (cell(key)) row[key] = cell(key).replace(/,(?=\d{3}\b)/g, '');
    if (serials.length) { row.serialNumbers = serials; row.tracksSerials = true; if (!row.quantity) row.quantity = String(serials.length); }
    else if (cell('tracksSerials')) row.tracksSerials = yes(cell('tracksSerials'));
    if (!row.sku) problems.push('Row ' + (index + 2) + ': the SKU is empty.');
    if (row.quantity && (!Number.isFinite(Number(row.quantity)) || Number(row.quantity) < 0)) problems.push('Row ' + (index + 2) + ': the quantity is not a number.');
    if (row.serialNumbers && row.quantity && Number(row.quantity) !== row.serialNumbers.length) problems.push('Row ' + (index + 2) + ': ' + row.serialNumbers.length + ' serial numbers for a quantity of ' + row.quantity + '.');
    if (row.quantity && Number(row.quantity) > 0 && !row.location) problems.push('Row ' + (index + 2) + ': say which location holds the stock.');
    return row;
  });
  return { rows, problems, unknownColumns };
}

/** The same file gives the same import id, so importing it twice never receives the stock twice. */
export async function stockImportId(source: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('stock-import:' + source)));
  const hex = [...bytes.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), ((parseInt(hex[16], 16) & 3) | 8).toString(16) + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}
