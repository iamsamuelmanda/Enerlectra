import { parseCustomerCsv } from './customer-import-csv';
import { heading } from './open-spreadsheet';

// Products and opening stock from a business's own spreadsheet. Column names are matched loosely, and what
// a sheet leaves out (item codes, where the stock is kept) is filled in rather than sent back as an error.
export type StockImportRow = { sku: string; name: string; category?: string; unit?: string; tracksSerials?: boolean; reorderLevel?: string; unitCost?: string; salePrice?: string; location?: string; quantity?: string; serialNumbers?: string[] };
export type StockSheetRow = StockImportRow & { counted?: boolean };
export type StockImportOptions = {
  rowNumbers?: number[];
  /** Used for rows that do not say where the stock is kept. */
  defaultLocation?: string;
  /** Products already in Enerlectra, with the places each has been counted at. */
  products?: { sku: string; name: string; countedAt: string[] }[];
};
export type StockSheet = { rows: StockSheetRow[]; problems: string[]; unknownColumns: string[]; needsLocation: boolean; alreadyCounted: number };
const columns: Record<keyof StockImportRow, string[]> = {
  sku: ['sku', 'code', 'item code', 'product code', 'part number', 'stock code', 'part no', 'item no'],
  name: ['name', 'product', 'product name', 'item', 'item name', 'description', 'item description', 'product description', 'stock item'],
  category: ['category', 'type', 'group'],
  unit: ['unit', 'uom', 'unit of measure'],
  tracksSerials: ['serial tracked', 'tracks serials', 'serialised', 'serialized', 'has serial numbers'],
  reorderLevel: ['reorder level', 'reorder', 'minimum', 'min stock', 'minimum stock'],
  unitCost: ['unit cost', 'cost', 'cost price', 'buying price', 'purchase price'],
  salePrice: ['sale price', 'price', 'selling price', 'unit price', 'retail price'],
  location: ['location', 'warehouse', 'store', 'branch', 'shop'],
  quantity: ['quantity', 'qty', 'on hand', 'stock', 'opening stock', 'closing stock', 'current stock', 'in stock', 'stock on hand', 'quantity in stock', 'qty in stock', 'qty available', 'quantity available', 'balance'],
  serialNumbers: ['serial numbers', 'serials', 'serial number', 'serial no'],
};
export const stockHeadings = Object.values(columns).flat();
const yes = (value: string) => /^(y|yes|true|1)$/i.test(value.trim());
const same = (value: string) => value.trim().toLowerCase();
const numberText = (value: string) => value.replace(/^(?:ZMW|K)\s*(?=\d)/i, '').replace(/,(?=\d{3}\b)/g, '');

export function parseStockCsv(source: string, options: StockImportOptions = {}): StockSheet {
  const empty = { rows: [], unknownColumns: [], needsLocation: false, alreadyCounted: 0 };
  const table = parseCustomerCsv(source.replace(/^\uFEFF/, ''));
  if (table.length < 2) return { ...empty, problems: ['The file needs a header row and at least one product.'] };
  const header = table[0].map(heading);
  const position = Object.fromEntries((Object.keys(columns) as (keyof StockImportRow)[]).map(key => [key, header.findIndex(cell => columns[key].includes(cell))])) as Record<keyof StockImportRow, number>;
  const unknownColumns = table[0].filter((_, i) => !Object.values(position).includes(i)).map(cell => cell.trim()).filter(Boolean);
  if (position.name < 0) return { ...empty, unknownColumns, problems: ['Add a column heading for the product name, such as Item or Product.'] };

  const known = options.products ?? [];
  const skuByName = new Map(known.map(product => [same(product.name), product.sku]));
  const countedAt = new Map(known.map(product => [same(product.sku), new Set(product.countedAt.map(same))]));
  const usedSkus = new Set([...countedAt.keys(), ...table.slice(1).map(cells => position.sku >= 0 ? same(cells[position.sku] ?? '') : '')]);
  const codeFor = (name: string) => {
    const existing = skuByName.get(same(name));
    if (existing) return existing;
    const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 56).replace(/-$/, '') || 'ITEM';
    let code = base;
    for (let n = 2; usedSkus.has(same(code)); n++) code = base + '-' + n;
    usedSkus.add(same(code)); skuByName.set(same(name), code);
    return code;
  };

  const problems: string[] = [], rows: StockSheetRow[] = [];
  let needsLocation = false, alreadyCounted = 0;
  table.slice(1).forEach((cells, index) => {
    const at = 'Row ' + (options.rowNumbers?.[index + 1] ?? index + 2) + ': ';
    const cell = (key: keyof StockImportRow) => position[key] >= 0 ? (cells[position[key]] ?? '').trim() : '';
    const name = cell('name');
    // Section headings, blank lines and totals are part of a working stock sheet, not products.
    if (!cell('sku') && (!name || /^(grand |sub ?)?totals?\b/i.test(name))) return;
    const serials = cell('serialNumbers').split(/[;|\n]/).map(item => item.trim()).filter(Boolean);
    const row: StockSheetRow = { sku: cell('sku') || codeFor(name), name };
    for (const key of ['category', 'unit', 'location'] as const) if (cell(key)) row[key] = cell(key);
    for (const key of ['reorderLevel', 'unitCost', 'salePrice', 'quantity'] as const) if (cell(key)) row[key] = numberText(cell(key));
    if (serials.length) { row.serialNumbers = serials; row.tracksSerials = true; if (!row.quantity) row.quantity = String(serials.length); }
    else if (cell('tracksSerials')) row.tracksSerials = yes(cell('tracksSerials'));
    if (row.quantity && (!Number.isFinite(Number(row.quantity)) || Number(row.quantity) < 0)) problems.push(at + 'the quantity is not a number.');
    if (row.serialNumbers && row.quantity && Number(row.quantity) !== row.serialNumbers.length) problems.push(at + row.serialNumbers.length + ' serial numbers for a quantity of ' + row.quantity + '.');
    if (row.quantity && Number(row.quantity) > 0 && !row.location) { needsLocation = true; if (options.defaultLocation) row.location = options.defaultLocation; }
    // The server keeps the count already held here; this only lets the preview say so.
    if (row.quantity && row.location && countedAt.get(same(row.sku))?.has(same(row.location))) { alreadyCounted++; row.counted = true; }
    rows.push(row);
  });
  if (rows.length > 500) problems.push('Import up to 500 products at a time.');
  if (!rows.length) problems.push('No products were found in this file.');
  return { rows, problems, unknownColumns, needsLocation, alreadyCounted };
}

/** The same file gives the same import id, so importing it twice never receives the stock twice. */
export async function stockImportId(source: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('stock-import:' + source)));
  const hex = [...bytes.slice(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), ((parseInt(hex[16], 16) & 3) | 8).toString(16) + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}
