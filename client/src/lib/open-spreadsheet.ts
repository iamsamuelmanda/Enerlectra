import { parseCustomerCsv } from './customer-import-csv';

// Opens the file a business already has: an Excel workbook (.xlsx) or a CSV. Everything happens on the
// person's device. The right sheet and its heading row are found for them, then handed on as CSV text so
// every import keeps one set of rules.
export type OpenedSpreadsheet = { source: string; sheetName?: string; rowNumbers: number[] };
type SpreadsheetFile = { name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> };

const MAX_FILE = 5_000_000, MAX_UNPACKED = 40_000_000, MAX_ROWS = 5_000, MAX_COLUMNS = 200;
const DAMAGED = 'This Excel file could not be read. Open it in Excel, save it again, then choose it here.';

/** "Qty. Available (pcs)" and "qty available" are the same heading. */
export const heading = (value: string) => value.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

export async function openSpreadsheet(file: SpreadsheetFile, wanted: string[]): Promise<OpenedSpreadsheet> {
  if (file.size > MAX_FILE) throw new Error('Choose a file smaller than 5 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const known = new Set(wanted.map(heading));
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('This Excel file is an older type or has a password. In Excel, remove any password and use Save As, Excel Workbook (.xlsx).');
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return openText(bytes, known);

  const sheets = await readWorkbook(bytes);
  if (!sheets.length) throw new Error('This Excel file has no rows to import.');
  const best = sheets.map(sheet => ({ sheet, ...findHeadings(sheet.rows.map(row => row.cells), known) }))
    .sort((a, b) => b.matches - a.matches)[0];
  const rows = best.sheet.rows.slice(best.index).filter(row => row.cells.some(cell => cell.trim()));
  if (!rows.length) throw new Error('This Excel file has no rows to import.');
  const table = nameColumns(rows.map(row => row.cells));
  return { source: toCsv(restorePhoneZeros(table)), sheetName: best.sheet.name, rowNumbers: rows.map(row => row.number) };
}

function openText(bytes: Uint8Array, known: Set<string>): OpenedSpreadsheet {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { text = new TextDecoder('windows-1252').decode(bytes); }
  text = text.replace(/^\uFEFF/, '');
  // Excel writes ; or tabs instead of commas on some computers.
  const first = text.slice(0, text.search(/[\r\n]|$/));
  const separator = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const table = parseCustomerCsv(text, separator);
  const { index } = findHeadings(table, known);
  const rowNumbers = table.slice(index).map((_, i) => index + i + 1);
  // An ordinary CSV is passed on untouched, so choosing it again is still recognised as the same file.
  return { source: index === 0 && separator === ',' ? text : toCsv(table.slice(index)), rowNumbers };
}

/** Stock sheets often start with a title or a date, so the headings are not always on the first row. */
function findHeadings(rows: string[][], known: Set<string>) {
  let index = 0, matches = 0;
  rows.slice(0, 20).forEach((row, i) => {
    const found = new Set(row.map(heading).filter(cell => known.has(cell))).size;
    if (found > matches) { matches = found; index = i; }
  });
  return { index, matches };
}

function nameColumns(table: string[][]): string[][] {
  const width = Math.max(...table.map(row => row.length));
  const used = Array.from({ length: width }, (_, i) => i).filter(i => table.some(row => (row[i] ?? '').trim()));
  const seen = new Map<string, number>();
  const headings = used.map(i => {
    const name = (table[0][i] ?? '').replace(/\s+/g, ' ').trim() || 'Column ' + (i + 1);
    const count = (seen.get(name.toLowerCase()) ?? 0) + 1;
    seen.set(name.toLowerCase(), count);
    return count > 1 ? name + ' ' + count : name;
  });
  return [headings, ...table.slice(1).map(row => used.map(i => row[i] ?? ''))];
}

/** Excel drops the first 0 of 0977123456 when a phone column holds numbers. */
function restorePhoneZeros(table: string[][]): string[][] {
  const phones = table[0].map(cell => /\b(phone|mobile|cell|tel|telephone|msisdn|whatsapp)\b/.test(heading(cell)));
  return [table[0], ...table.slice(1).map(row => row.map((cell, i) => phones[i] && /^[579]\d{8}$/.test(cell) ? '0' + cell : cell))];
}

const toCsv = (table: string[][]) => table.map(row => row.map(cell => /[",\r\n]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell).join(',')).join('\n') + '\n';

// --- .xlsx: a zip of small XML files ---

type Sheet = { name: string; rows: { number: number; cells: string[] }[] };

async function readWorkbook(bytes: Uint8Array): Promise<Sheet[]> {
  const entries = zipEntries(bytes);
  let unpacked = 0;
  const read = async (path: string): Promise<string | null> => {
    const entry = entries.get(path);
    if (!entry) return null;
    if (entry.method === 0) return new TextDecoder().decode(entry.data);
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files. Update it, or save the sheet as CSV.');
    const reader = new Blob([entry.data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const decoder = new TextDecoder();
    let out = '';
    for (;;) {
      let part: ReadableStreamReadResult<Uint8Array>;
      try { part = await reader.read(); } catch { throw new Error(DAMAGED); }
      if (part.done) return out + decoder.decode();
      unpacked += part.value.length;
      if (unpacked > MAX_UNPACKED) { void reader.cancel(); throw new Error('This Excel file is too large. Keep only the sheet you want to import.'); }
      out += decoder.decode(part.value, { stream: true });
    }
  };

  const workbook = await read('xl/workbook.xml');
  if (!workbook) throw new Error(DAMAGED);
  const targets = new Map(elements(await read('xl/_rels/workbook.xml.rels') ?? '', 'Relationship').map(item => [item.attributes.Id, item.attributes.Target ?? '']));
  const shared = elements(await read('xl/sharedStrings.xml') ?? '', 'si').map(item => richText(item.body));
  const dateStyles = readDateStyles(await read('xl/styles.xml') ?? '');
  const from1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(workbook);

  const sheets: Sheet[] = [];
  for (const { attributes } of elements(workbook, 'sheet')) {
    if (attributes.state && attributes.state !== 'visible') continue;
    const target = targets.get(attributes['r:id'] ?? '') ?? '';
    const xml = await read(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    if (!xml) continue;
    const rows: Sheet['rows'] = [];
    let last = 0;
    for (const row of elements(xml, 'row')) {
      if (rows.length >= MAX_ROWS) break;
      const number = Number(row.attributes.r) || last + 1;
      last = number;
      const cells: string[] = [];
      let next = 0;
      for (const cell of elements(row.body, 'c')) {
        const column = cell.attributes.r ? columnNumber(cell.attributes.r) : next;
        next = column + 1;
        if (column >= MAX_COLUMNS) continue;
        while (cells.length < column) cells.push('');
        cells[column] = cellText(cell, shared, dateStyles, from1904);
      }
      if (cells.some(value => value.trim())) rows.push({ number, cells });
    }
    if (rows.length) sheets.push({ name: attributes.name ?? 'Sheet', rows });
  }
  return sheets;
}

function cellText(cell: XmlElement, shared: string[], dateStyles: Set<number>, from1904: boolean): string {
  const type = cell.attributes.t;
  if (type === 'inlineStr') return richText(cell.body);
  const value = decode(elements(cell.body, 'v')[0]?.body ?? '');
  if (type === 's') return shared[Number(value)] ?? '';
  if (type === 'b') return value === '1' ? 'Yes' : 'No';
  if (type === 'e') return '';
  if (type === 'str' || type === 'd' || !value) return value;
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  if (number >= 1 && dateStyles.has(Number(cell.attributes.s ?? 0))) {
    const date = new Date(Math.round((number + (from1904 ? 1462 : 0) - 25569) * 86_400_000));
    return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
  }
  // 1250.0000000000002 is how Excel stores 1250.
  return String(Number(number.toPrecision(15)));
}

function readDateStyles(styles: string): Set<number> {
  const custom = new Map(elements(styles, 'numFmt').map(item => [Number(item.attributes.numFmtId), item.attributes.formatCode ?? '']));
  const isDate = (id: number) => (id >= 14 && id <= 17) || id === 22 ||
    /[dy]/i.test((custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, ''));
  const formats = elements(elements(styles, 'cellXfs')[0]?.body ?? '', 'xf');
  return new Set(formats.flatMap((item, i) => isDate(Number(item.attributes.numFmtId)) ? [i] : []));
}

type XmlElement = { attributes: Record<string, string>; body: string };
function elements(xml: string, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  const pattern = new RegExp('<((?:\\w+:)?' + name + ')(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</\\1>)', 'g');
  for (const match of xml.matchAll(pattern)) {
    const attributes: Record<string, string> = {};
    for (const item of (match[2] ?? '').matchAll(/([\w:]+)="([^"]*)"/g)) attributes[item[1]] = decode(item[2]);
    found.push({ attributes, body: match[3] ?? '' });
  }
  return found;
}
/** Text that is styled in parts is stored in parts. Phonetic hints (rPh) are not part of the text. */
const richText = (xml: string) => elements(xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), 't').map(item => decode(item.body)).join('');
const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string) => value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
  if (name) return named[name] ?? all;
  const code = hex ? parseInt(hex, 16) : Number(dec);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
const columnNumber = (reference: string) => [...reference.replace(/[^A-Z]/gi, '').toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

function zipEntries(bytes: Uint8Array): Map<string, { method: number; data: Uint8Array }> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 65_557 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw new Error(DAMAGED);
  const entries = new Map<string, { method: number; data: Uint8Array }>();
  try {
    let at = view.getUint32(end + 16, true);
    for (let i = view.getUint16(end + 10, true); i > 0; i--) {
      if (view.getUint32(at, true) !== 0x02014b50) throw new Error(DAMAGED);
      const size = view.getUint32(at + 20, true), nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      entries.set(name, { method: view.getUint16(at + 10, true), data: bytes.subarray(start, start + size) });
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
  } catch { throw new Error(DAMAGED); }
  return entries;
}
