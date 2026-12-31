import { resolve } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';

export type EvidenceCandidate = {
  candidateKey: string;
  candidateType: 'DOCUMENT_TEXT' | 'TABLE_ROW';
  fieldKey: string | null;
  fieldValue: Record<string, unknown> | string;
  sourceLocator: Record<string, unknown>;
  confidence: number | null;
};

export type EvidenceExtractionResult = {
  parserKey: string;
  parserVersion: string;
  status: 'EXTRACTED' | 'REVIEW_REQUIRED';
  extractedText: string;
  candidates: EvidenceCandidate[];
  metadata: Record<string, unknown>;
  pageCount: number | null;
  errorCode?: string;
};

const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_CANDIDATES = 20_000;
const MAX_ZIP_ENTRIES = 2048;
const MAX_ZIP_EXPANDED = 32 * 1024 * 1024;

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_match, entity: string) => {
    if (entity === 'amp') return '&';
    if (entity === 'lt') return '<';
    if (entity === 'gt') return '>';
    if (entity === 'quot') return '"';
    if (entity === 'apos') return "'";
    if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    return String.fromCodePoint(parseInt(entity.slice(1), 10));
  });
}

function boundedText(value: string): string {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= MAX_TEXT_BYTES) return value;
  return bytes.subarray(0, MAX_TEXT_BYTES).toString('utf8');
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, atFieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && atFieldStart) { quoted = true; atFieldStart = false; continue; }
    if (ch === delimiter) {
      row.push(field); field = ''; atFieldStart = true;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row);
      row = []; field = ''; atFieldStart = true;
      if (rows.length > MAX_ROWS) throw new Error('EVIDENCE_ROW_LIMIT_EXCEEDED');
    } else {
      if (ch === '"') throw new Error('EVIDENCE_CSV_MALFORMED_QUOTE');
      field += ch; atFieldStart = false;
    }
  }
  if (quoted) throw new Error('EVIDENCE_CSV_UNCLOSED_QUOTE');
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows.filter(values => values.some(value => value.trim() !== ''));
}

function columnIndex(reference: string): number {
  const letters = reference.replace(/[0-9]/g, '').toUpperCase();
  let value = 0;
  for (const char of letters) value = value * 26 + char.charCodeAt(0) - 64;
  return value - 1;
}

function xmlAttributes(value: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of value.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) result[match[1]] = decodeEntities(match[2]);
  return result;
}

function xmlText(value: string): string {
  return decodeEntities(value.replace(/<[^>]+>/g, ''));
}

type ZipEntry = { name: string; bytes: Buffer };

function readZipEntries(bytes: Buffer): Map<string, Buffer> {
  const minEocd = Math.max(0, bytes.length - 65_557);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (i >= 0 && bytes.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0 || eocd + 22 > bytes.length) throw new Error('EVIDENCE_XLSX_ARCHIVE_INVALID');
  const disk = bytes.readUInt16LE(eocd + 4);
  const centralDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8);
  const entries = bytes.readUInt16LE(eocd + 10);
  const centralSize = bytes.readUInt32LE(eocd + 12);
  const centralOffset = bytes.readUInt32LE(eocd + 16);
  const commentLength = bytes.readUInt16LE(eocd + 20);
  if (disk || centralDisk || diskEntries !== entries || entries < 2 || entries > MAX_ZIP_ENTRIES ||
      eocd + 22 + commentLength !== bytes.length || centralOffset + centralSize > eocd) {
    throw new Error('EVIDENCE_XLSX_ARCHIVE_INVALID');
  }
  const result = new Map<string, Buffer>();
  let cursor = centralOffset, expandedTotal = 0;
  for (let i = 0; i < entries; i++) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('EVIDENCE_XLSX_CENTRAL_DIRECTORY_INVALID');
    }
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const expandedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const entryComment = bytes.readUInt16LE(cursor + 32);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const end = cursor + 46 + nameLength + extraLength + entryComment;
    if (end > bytes.length || flags & 1 || !nameLength || localOffset + 30 > centralOffset) {
      throw new Error('EVIDENCE_XLSX_ARCHIVE_INVALID');
    }
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    if (name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || result.has(name)) {
      throw new Error('EVIDENCE_XLSX_ARCHIVE_PATH_INVALID');
    }
    const local = localOffset;
    if (bytes.readUInt32LE(local) !== 0x04034b50) throw new Error('EVIDENCE_XLSX_LOCAL_HEADER_INVALID');
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtraLength = bytes.readUInt16LE(local + 28);
    const dataStart = local + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > centralOffset || dataStart > dataEnd) throw new Error('EVIDENCE_XLSX_ENTRY_BOUNDS_INVALID');
    expandedTotal += expandedSize;
    if (expandedTotal > MAX_ZIP_EXPANDED || (expandedSize > 0 && (compressedSize === 0 || expandedSize / compressedSize > 100))) {
      throw new Error('EVIDENCE_XLSX_EXPANSION_LIMIT_EXCEEDED');
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    let uncompressed: Buffer;
    if (method === 0) uncompressed = Buffer.from(compressed);
    else if (method === 8) uncompressed = inflateRawSync(compressed, { maxOutputLength: MAX_ZIP_EXPANDED });
    else throw new Error('EVIDENCE_XLSX_COMPRESSION_UNSUPPORTED');
    if (uncompressed.length !== expandedSize) throw new Error('EVIDENCE_XLSX_ENTRY_SIZE_MISMATCH');
    result.set(name, uncompressed);
    cursor = end;
  }
  if (cursor !== centralOffset + centralSize || !result.has('[Content_Types].xml') || !result.has('xl/workbook.xml')) {
    throw new Error('EVIDENCE_XLSX_WORKBOOK_INVALID');
  }
  if ([...result.keys()].some(name => /(^|\/)vbaProject\.bin$/i.test(name))) {
    throw new Error('EVIDENCE_XLSX_MACROS_NOT_ALLOWED');
  }
  return result;
}

export function parseEvidenceCsv(bytes: Buffer): EvidenceExtractionResult {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('EVIDENCE_CSV_INVALID_UTF8'); }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows = parseDelimited(text, delimiter);
  if (!rows.length) throw new Error('EVIDENCE_CSV_EMPTY');
  const headers = rows[0].map((value, index) => value.trim() || 'column_' + (index + 1));
  const candidates: EvidenceCandidate[] = [];
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex++) {
    const values: Record<string, unknown> = {};
    rows[rowIndex].forEach((value, column) => { values[headers[column] ?? 'column_' + (column + 1)] = value; });
    if (Object.keys(values).length) candidates.push({
      candidateKey: 'row:' + (rowIndex + 1), candidateType: 'TABLE_ROW', fieldKey: null,
      fieldValue: values, sourceLocator: { row: rowIndex + 1, sheet: null }, confidence: 1,
    });
  }
  if (candidates.length > MAX_CANDIDATES) throw new Error('EVIDENCE_CANDIDATE_LIMIT_EXCEEDED');
  return {
    parserKey: 'csv-rfc4180', parserVersion: '1.0.0', status: 'REVIEW_REQUIRED',
    extractedText: boundedText(rows.map(row => row.join('\t')).join('\n')),
    candidates, metadata: { delimiter: delimiter === '\t' ? 'tab' : 'comma', rowCount: rows.length - 1, headers },
    pageCount: null,
  };
}

export function parseEvidenceXlsx(bytes: Buffer): EvidenceExtractionResult {
  const entries = readZipEntries(bytes);
  const sharedStrings = (entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '')
    .split(/<si\b[^>]*>/).slice(1).map(item => xmlText(item.split('</si>')[0] ?? ''));
  const workbook = entries.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b([^>]*)\/?\s*>/g)) {
    const attrs = xmlAttributes(match[1]);
    if (attrs.Id && attrs.Target) {
      const target = attrs.Target.replace(/^\//, '').replace(/^xl\//, '');
      if (!target.split('/').includes('..')) targets.set(attrs.Id, 'xl/' + target);
    }
  }
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?\s*>/g)].map((match, index) => {
    const attrs = xmlAttributes(match[1]);
    return { name: attrs.name ?? 'Sheet' + (index + 1), path: targets.get(attrs['r:id']) ?? 'xl/worksheets/sheet' + (index + 1) + '.xml' };
  });
  if (!sheets.length) throw new Error('EVIDENCE_XLSX_NO_SHEETS');
  const candidates: EvidenceCandidate[] = [];
  const textParts: string[] = [];
  let totalRows = 0;
  for (const sheet of sheets) {
    const xml = entries.get(sheet.path)?.toString('utf8');
    if (!xml) continue;
    const rows = [...xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)];
    const matrix: string[][] = [];
    for (const rowMatch of rows) {
      const rowAttrs = xmlAttributes(rowMatch[1]);
      const rowNumber = Number(rowAttrs.r) || matrix.length + 1;
      const values: string[] = [];
      for (const cellMatch of rowMatch[2].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = xmlAttributes(cellMatch[1]);
        const col = columnIndex(attrs.r ?? '');
        if (col < 0 || col >= 512) continue;
        let value = '';
        if (attrs.t === 's') {
          const index = Number(cellMatch[2].match(/<v>([\s\S]*?)<\/v>/)?.[1]);
          value = Number.isInteger(index) ? sharedStrings[index] ?? '' : '';
        } else if (attrs.t === 'inlineStr') {
          value = xmlText(cellMatch[2].match(/<is>([\s\S]*?)<\/is>/)?.[1] ?? '');
        } else {
          value = decodeEntities(cellMatch[2].match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '');
        }
        values[col] = value;
      }
      matrix.push(values);
      totalRows++;
      if (totalRows > MAX_ROWS) throw new Error('EVIDENCE_ROW_LIMIT_EXCEEDED');
      if (rowNumber < 1) throw new Error('EVIDENCE_XLSX_ROW_INVALID');
    }
    if (!matrix.length) continue;
    const headers = (matrix[0] ?? []).map((value, index) => value?.trim() || 'column_' + (index + 1));
    textParts.push('[' + sheet.name + ']');
    for (let i = 1; i < matrix.length; i++) {
      const values: Record<string, unknown> = {};
      (matrix[i] ?? []).forEach((value, column) => {
        if (value !== undefined && value !== '') values[headers[column] ?? 'column_' + (column + 1)] = value;
      });
      if (!Object.keys(values).length) continue;
      const rowNumber = i + 1;
      candidates.push({
        candidateKey: sheet.name + ':row:' + rowNumber, candidateType: 'TABLE_ROW',
        fieldKey: null, fieldValue: values, sourceLocator: { sheet: sheet.name, row: rowNumber }, confidence: 1,
      });
      textParts.push(JSON.stringify(values));
    }
  }
  if (!candidates.length) throw new Error('EVIDENCE_XLSX_NO_DATA_ROWS');
  return {
    parserKey: 'xlsx-openxml', parserVersion: '1.0.0', status: 'REVIEW_REQUIRED',
    extractedText: boundedText(textParts.join('\n')), candidates,
    metadata: { sheetNames: sheets.map(sheet => sheet.name), rowCount: candidates.length, sharedStringCount: sharedStrings.length },
    pageCount: null,
  };
}

function decodePdfLiteral(raw: string): string {
  const output: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char !== '\\') { output.push(raw.charCodeAt(i) & 0xff); continue; }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') output.push(10);
    else if (next === 'r') output.push(13);
    else if (next === 't') output.push(9);
    else if (next === 'b') output.push(8);
    else if (next === 'f') output.push(12);
    else if (next === '\n') continue;
    else if (next === '\r') { if (raw[i + 1] === '\n') i++; }
    else if (/[0-7]/.test(next)) {
      let octal = next;
      for (let j = 0; j < 2 && /[0-7]/.test(raw[i + 1] ?? ''); j++) octal += raw[++i];
      output.push(parseInt(octal, 8));
    } else output.push(next.charCodeAt(0) & 0xff);
  }
  const buffer = Buffer.from(output);
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const chars: number[] = [];
    for (let i = 2; i + 1 < buffer.length; i += 2) chars.push(buffer.readUInt16BE(i));
    return String.fromCharCode(...chars);
  }
  return buffer.toString('latin1');
}

function extractPdfOperators(content: string): string[] {
  const output: string[] = [];
  let i = 0;
  const whitespace = (char: string | undefined) => char === undefined || /\s/.test(char);
  const readLiteral = (): string => {
    i++;
    const start = i;
    let depth = 1, escaped = false;
    while (i < content.length && depth > 0) {
      const char = content[i];
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '(') depth++;
      else if (char === ')') depth--;
      i++;
    }
    return decodePdfLiteral(content.slice(start, Math.max(start, i - 1)));
  };
  const readHex = (): string => {
    i++;
    const end = content.indexOf('>', i);
    if (end < 0) return '';
    const hex = content.slice(i, end).replace(/\s/g, '');
    i = end + 1;
    if (hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) return '';
    return Buffer.from(hex, 'hex').toString('latin1');
  };
  while (i < content.length) {
    if (content[i] === '(') {
      const value = readLiteral();
      let look = i;
      while (whitespace(content[look])) look++;
      if (content.slice(look, look + 2) === 'Tj') { output.push(value); i = look + 2; }
      continue;
    }
    if (content[i] === '[') {
      i++;
      const values: string[] = [];
      while (i < content.length && content[i] !== ']') {
        if (content[i] === '(') values.push(readLiteral());
        else if (content[i] === '<' && content[i + 1] !== '<') values.push(readHex());
        else i++;
      }
      if (content[i] === ']') i++;
      let look = i;
      while (whitespace(content[look])) look++;
      if (content.slice(look, look + 2) === 'TJ') { output.push(values.join('')); i = look + 2; }
      continue;
    }
    if (content[i] === '<' && content[i + 1] !== '<') {
      const value = readHex();
      let look = i;
      while (whitespace(content[look])) look++;
      if (content.slice(look, look + 2) === 'Tj') { output.push(value); i = look + 2; }
      continue;
    }
    i++;
  }
  return output;
}

function pdfStreamDictionaryStart(source: string, streamAt: number): number {
  let nestedDictionaries = 0;
  for (let index = streamAt - 1; index > 0; index--) {
    if (source[index] === '>' && source[index - 1] === '>') {
      nestedDictionaries++;
      index--;
      continue;
    }
    if (source[index] === '<' && source[index - 1] === '<') {
      nestedDictionaries--;
      index--;
      if (nestedDictionaries === 0) return index;
    }
  }
  return -1;
}

export function parseEvidencePdfText(bytes: Buffer): { text: string; pageCount: number } {
  const source = bytes.toString('latin1');
  const pageCount = [...source.matchAll(/\/Type\s*\/Page\b/g)].length;
  const texts: string[] = [];
  let searchFrom = 0;
  while (true) {
    const streamAt = source.indexOf('stream', searchFrom);
    if (streamAt < 0) break;
    const dictStart = pdfStreamDictionaryStart(source, streamAt);
    const dict = dictStart >= 0 ? source.slice(dictStart, streamAt) : '';
    let dataStart = streamAt + 6;
    if (source[dataStart] === '\r' && source[dataStart + 1] === '\n') dataStart += 2;
    else if (source[dataStart] === '\n' || source[dataStart] === '\r') dataStart++;
    const endAt = source.indexOf('endstream', dataStart);
    if (endAt < 0) break;
    let dataEnd = endAt;
    if (source[dataEnd - 2] === '\r' && source[dataEnd - 1] === '\n') dataEnd -= 2;
    else if (source[dataEnd - 1] === '\n' || source[dataEnd - 1] === '\r') dataEnd--;
    const raw = bytes.subarray(dataStart, dataEnd);
    try {
      const decoded = dict.includes('/FlateDecode') ? inflateSync(raw, { maxOutputLength: MAX_TEXT_BYTES }) : raw;
      const text = extractPdfOperators(decoded.toString('latin1'));
      if (text.length) texts.push(text.join(' '));
    } catch { /* Non-text and unsupported PDF streams are skipped safely. */ }
    searchFrom = endAt + 9;
  }
  return { text: boundedText(texts.join('\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').trim()), pageCount };
}

type OcrWorker = Awaited<ReturnType<typeof import('tesseract.js').createWorker>>;
type OcrWorkerFactory = (language: string) => Promise<OcrWorker>;

async function ocrImages(images: Buffer[], workerFactory?: OcrWorkerFactory): Promise<{ text: string; confidence: number | null; language: string }[]> {
  const language = (process.env.EVIDENCE_OCR_LANGUAGE || 'eng').trim().slice(0, 30);
  const worker = workerFactory
    ? await workerFactory(language)
    : await (await import('tesseract.js')).createWorker(language, undefined, { langPath: resolve(process.cwd(), 'node_modules/@tesseract.js-data', language, '4.0.0_best_int') });
  try {
    const results: { text: string; confidence: number | null; language: string }[] = [];
    for (const bytes of images) {
      const result = await worker.recognize(bytes);
      results.push({
        text: result.data.text.trim(),
        confidence: Number.isFinite(result.data.confidence) ? result.data.confidence / 100 : null,
        language,
      });
    }
    return results;
  } finally {
    await worker.terminate();
  }
}

async function ocrImage(bytes: Buffer, workerFactory?: OcrWorkerFactory) {
  const [result] = await ocrImages([bytes], workerFactory);
  return result;
}

export function extractPdfJpegImages(bytes: Buffer): Buffer[] {
  const source = bytes.toString('latin1');
  const images: Buffer[] = [];
  let searchFrom = 0;
  while (true) {
    const streamAt = source.indexOf('stream', searchFrom);
    if (streamAt < 0) break;
    const dictStart = pdfStreamDictionaryStart(source, streamAt);
    const dict = dictStart >= 0 ? source.slice(dictStart, streamAt) : '';
    let dataStart = streamAt + 6;
    if (source[dataStart] === '\r' && source[dataStart + 1] === '\n') dataStart += 2;
    else if (source[dataStart] === '\n' || source[dataStart] === '\r') dataStart++;
    const endAt = source.indexOf('endstream', dataStart);
    if (endAt < 0) break;
    let dataEnd = endAt;
    if (source[dataEnd - 2] === '\r' && source[dataEnd - 1] === '\n') dataEnd -= 2;
    else if (source[dataEnd - 1] === '\n' || source[dataEnd - 1] === '\r') dataEnd--;
    if (/\/Subtype\s*\/Image\b/.test(dict) && /\/Filter\s*\/DCTDecode\b/.test(dict)) {
      const image = bytes.subarray(dataStart, dataEnd);
      if (image.length >= 4 && image[0] === 0xff && image[1] === 0xd8 &&
          image[image.length - 2] === 0xff && image[image.length - 1] === 0xd9) {
        images.push(Buffer.from(image));
        if (images.length > 100) throw new Error('EVIDENCE_PDF_IMAGE_PAGE_LIMIT_EXCEEDED');
      }
    }
    searchFrom = endAt + 9;
  }
  return images;
}


function pdfPredictorPixels(data: Buffer, width: number, height: number, channels: number, predictor: number): Buffer {
  const rowBytes = width * channels;
  const expectedRaw = rowBytes * height;
  if (predictor === 1) {
    if (data.length !== expectedRaw) throw new Error('EVIDENCE_PDF_IMAGE_SIZE_MISMATCH');
    return data;
  }
  if (predictor === 2) {
    if (data.length !== expectedRaw) throw new Error('EVIDENCE_PDF_IMAGE_SIZE_MISMATCH');
    const output = Buffer.from(data);
    for (let y = 0; y < height; y++) {
      const row = y * rowBytes;
      for (let x = channels; x < rowBytes; x++) output[row + x] = (output[row + x] + output[row + x - channels]) & 0xff;
    }
    return output;
  }
  if (predictor < 10 || predictor > 15) throw new Error('EVIDENCE_PDF_IMAGE_PREDICTOR_UNSUPPORTED');
  const hasFilterByte = predictor === 15;
  const stride = rowBytes + (hasFilterByte ? 1 : 0);
  if (data.length !== stride * height) throw new Error('EVIDENCE_PDF_IMAGE_SIZE_MISMATCH');
  const output = Buffer.alloc(expectedRaw);
  const paeth = (left: number, up: number, upperLeft: number) => {
    const estimate = left + up - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const upDistance = Math.abs(estimate - up);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    return leftDistance <= upDistance && leftDistance <= upperLeftDistance ? left
      : upDistance <= upperLeftDistance ? up : upperLeft;
  };
  for (let y = 0; y < height; y++) {
    const inputOffset = y * stride;
    const filter = hasFilterByte ? data[inputOffset] : predictor - 10;
    if (filter < 0 || filter > 4) throw new Error('EVIDENCE_PDF_IMAGE_FILTER_INVALID');
    const rowOffset = y * rowBytes;
    const previousRowOffset = (y - 1) * rowBytes;
    const pixelOffset = inputOffset + (hasFilterByte ? 1 : 0);
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[pixelOffset + x];
      const left = x >= channels ? output[rowOffset + x - channels] : 0;
      const up = y > 0 ? output[previousRowOffset + x] : 0;
      const upperLeft = y > 0 && x >= channels ? output[previousRowOffset + x - channels] : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up
        : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upperLeft);
      output[rowOffset + x] = (raw + prediction) & 0xff;
    }
  }
  return output;
}

export async function extractPdfImages(bytes: Buffer): Promise<Buffer[]> {
  const images = extractPdfJpegImages(bytes);
  const source = bytes.toString('latin1');
  let searchFrom = 0;
  while (true) {
    const streamAt = source.indexOf('stream', searchFrom);
    if (streamAt < 0) break;
    const dictStart = pdfStreamDictionaryStart(source, streamAt);
    const dict = dictStart >= 0 ? source.slice(dictStart, streamAt) : '';
    let dataStart = streamAt + 6;
    if (source[dataStart] === '\r' && source[dataStart + 1] === '\n') dataStart += 2;
    else if (source[dataStart] === '\n' || source[dataStart] === '\r') dataStart++;
    const endAt = source.indexOf('endstream', dataStart);
    if (endAt < 0) break;
    let dataEnd = endAt;
    if (source[dataEnd - 2] === '\r' && source[dataEnd - 1] === '\n') dataEnd -= 2;
    else if (source[dataEnd - 1] === '\n' || source[dataEnd - 1] === '\r') dataEnd--;
    if (/\/Subtype\s*\/Image\b/.test(dict) && /\/Filter\s*\/FlateDecode\b/.test(dict)) {
      const width = Number(dict.match(/\/Width\s+(\d+)/)?.[1] ?? 0);
      const height = Number(dict.match(/\/Height\s+(\d+)/)?.[1] ?? 0);
      const bits = Number(dict.match(/\/BitsPerComponent\s+(\d+)/)?.[1] ?? 0);
      const colorSpace = dict.match(/\/ColorSpace\s*\/(DeviceRGB|DeviceGray)\b/)?.[1];
      const channels = colorSpace === 'DeviceRGB' ? 3 : colorSpace === 'DeviceGray' ? 1 : 0;
      const predictor = Number(dict.match(/\/Predictor\s+(\d+)/)?.[1] ?? 1);
      const colors = Number(dict.match(/\/Colors\s+(\d+)/)?.[1] ?? channels);
      const columns = Number(dict.match(/\/Columns\s+(\d+)/)?.[1] ?? width);
      if (bits === 8 && channels > 0 && colors === channels && columns === width &&
          Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 &&
          width <= 10000 && height <= 10000 && width * height <= 20_000_000) {
        try {
          const compressed = bytes.subarray(dataStart, dataEnd);
          const decoded = inflateSync(compressed, { maxOutputLength: 100 * 1024 * 1024 });
          const pixels = pdfPredictorPixels(decoded, width, height, channels, predictor);
          const { default: sharp } = await import('sharp');
          const png = await sharp(pixels, { raw: { width, height, channels: channels as 1 | 3 } })
            .png({ compressionLevel: 6 }).toBuffer();
          images.push(png);
          if (images.length > 100) throw new Error('EVIDENCE_PDF_IMAGE_PAGE_LIMIT_EXCEEDED');
        } catch (error) {
          if (error instanceof Error && error.message === 'EVIDENCE_PDF_IMAGE_PAGE_LIMIT_EXCEEDED') throw error;
          // Unsupported or malformed embedded images are skipped; the original PDF remains intact.
        }
      }
    }
    searchFrom = endAt + 9;
  }
  return images;
}

export async function extractEvidenceContent(mimeType: string, bytes: Buffer, options: { ocrWorkerFactory?: OcrWorkerFactory } = {}): Promise<EvidenceExtractionResult> {
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('EVIDENCE_CONTENT_SIZE_INVALID');
  if (mimeType === 'text/csv') return parseEvidenceCsv(bytes);
  if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return parseEvidenceXlsx(bytes);
  if (mimeType === 'application/pdf') {
    const parsed = parseEvidencePdfText(bytes);
    if (!parsed.text) {
      const images = await extractPdfImages(bytes);
      if (images.length) {
        const results = await ocrImages(images, options.ocrWorkerFactory);
        const candidates: EvidenceCandidate[] = results.filter(result => result.text).map((result, index) => ({
          candidateKey: 'pdf:image:' + (index + 1), candidateType: 'DOCUMENT_TEXT', fieldKey: null,
          fieldValue: boundedText(result.text), sourceLocator: { embeddedImage: index + 1, page: index + 1 },
          confidence: result.confidence,
        }));
        const extractedText = boundedText(results.map((result, index) => '[Page image ' + (index + 1) + ']\\n' + result.text).join('\\n'));
        return {
          parserKey: 'pdf-embedded-image-ocr', parserVersion: '2.0.0', status: 'REVIEW_REQUIRED',
          extractedText, candidates,
          metadata: { extractionMode: 'OCR', ocrEngine: 'tesseract.js', language: results[0]?.language ?? 'eng', embeddedImageCount: images.length, supportedEncodings: ['DCTDecode', 'FlateDecode'], confidence: results.map(result => result.confidence) },
          pageCount: parsed.pageCount || images.length,
          ...(candidates.length ? {} : { errorCode: 'PDF_OCR_NO_TEXT_DETECTED' }),
        };
      }
      return {
        parserKey: 'pdf-text', parserVersion: '1.0.0', status: 'REVIEW_REQUIRED',
        extractedText: '', candidates: [], metadata: { ocrRequired: true, ocrAvailableForImages: true, unsupportedPdfImageEncoding: true },
        pageCount: parsed.pageCount, errorCode: 'PDF_OCR_REQUIRED',
      };
    }
    return {
      parserKey: 'pdf-text', parserVersion: '1.0.0', status: 'REVIEW_REQUIRED',
      extractedText: parsed.text,
      candidates: [{ candidateKey: 'document:text', candidateType: 'DOCUMENT_TEXT', fieldKey: null,
        fieldValue: parsed.text, sourceLocator: { pageRange: parsed.pageCount ? [1, parsed.pageCount] : null }, confidence: null }],
      metadata: { pageCount: parsed.pageCount, extractionMode: 'TEXT_LAYER' }, pageCount: parsed.pageCount,
    };
  }
  if (mimeType === 'image/jpeg' || mimeType === 'image/png') {
    const result = await ocrImage(bytes, options.ocrWorkerFactory);
    return {
      parserKey: 'tesseract-ocr', parserVersion: '7.x', status: 'REVIEW_REQUIRED',
      extractedText: boundedText(result.text),
      candidates: result.text ? [{ candidateKey: 'image:ocr', candidateType: 'DOCUMENT_TEXT', fieldKey: null,
        fieldValue: boundedText(result.text), sourceLocator: { image: 1 }, confidence: result.confidence }] : [],
      metadata: { extractionMode: 'OCR', ocrEngine: 'tesseract.js', language: result.language, confidence: result.confidence },
      pageCount: 1,
    };
  }
  throw new Error('EVIDENCE_EXTRACTION_TYPE_UNSUPPORTED');
}
