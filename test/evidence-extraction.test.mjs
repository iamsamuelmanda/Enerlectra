import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { parseEvidenceCsv, parseEvidencePdfText, parseEvidenceXlsx, extractPdfJpegImages, extractPdfImages, extractEvidenceContent } from '../server/src/services/evidenceExtraction.ts';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const filename = Buffer.from(name);
    const data = Buffer.from(value);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, filename, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, filename);
    offset += local.length + filename.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const count = Object.keys(entries).length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

test('CSV extraction preserves quoted values and produces source-located row candidates', () => {
  const result = parseEvidenceCsv(Buffer.from('Name,Phone,Note\nAlice,+260971234567,"Call, after lunch"\nBob,0970000000,Pending\n'));
  assert.equal(result.candidates.length, 2);
  assert.equal(result.candidates[0].fieldValue.Note, 'Call, after lunch');
  assert.deepEqual(result.candidates[1].sourceLocator, { row: 3, sheet: null });
  assert.equal(result.metadata.rowCount, 2);
});

test('CSV extraction rejects unclosed quoted fields', () => {
  assert.throws(() => parseEvidenceCsv(Buffer.from('Name,Note\nAlice,"unfinished\n')), /UNCLOSED_QUOTE/);
});

test('PDF text extraction reads text operators and counts page objects', () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length 29 >> stream\nBT (Invoice 12345) Tj ET\nendstream endobj\n%%EOF');
  const result = parseEvidencePdfText(pdf);
  assert.match(result.text, /Invoice 12345/);
  assert.equal(result.pageCount, 1);
});

test('XLSX extraction maps worksheet cells to header-based row candidates', () => {
  const bytes = zipStored({
    '[Content_Types].xml': '<Types/>',
    'xl/workbook.xml': '<workbook><sheets><sheet name="Customers" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Phone</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Alice</t></is></c><c r="B2" t="inlineStr"><is><t>+260971234567</t></is></c></row></sheetData></worksheet>',
  });
  const result = parseEvidenceXlsx(bytes);
  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.candidates[0].fieldValue, { Name: 'Alice', Phone: '+260971234567' });
  assert.deepEqual(result.candidates[0].sourceLocator, { sheet: 'Customers', row: 2 });
});

test('scanned PDF parser extracts only bounded JPEG image streams for OCR', () => {
  const jpeg = Buffer.from([0xff,0xd8,0xff,0xdb,0x00,0x02,0xff,0xd9]);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Filter /DCTDecode /Length 8 >> stream\n','latin1'),
    jpeg,
    Buffer.from('\nendstream endobj\n%%EOF','latin1'),
  ]);
  const images = extractPdfJpegImages(pdf);
  assert.equal(images.length,1);
  assert.deepEqual(images[0],jpeg);
});

test('scanned PDF parser rasterizes bounded Flate RGB images with PNG row predictors for OCR', async () => {
  const row1 = Buffer.from([255,0,0, 0,255,0]);
  const row2 = Buffer.from([0,0,255, 255,255,255]);
  const encodedPixels = Buffer.concat([Buffer.from([0]),row1,Buffer.from([0]),row2]);
  const compressed = deflateSync(encodedPixels);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj << /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 2 >> /Length ' + compressed.length + ' >> stream\n','latin1'),
    compressed,
    Buffer.from('\nendstream endobj\n%%EOF','latin1'),
  ]);
  const images = await extractPdfImages(pdf);
  assert.equal(images.length,1);
  assert.deepEqual(images[0].subarray(0,8),Buffer.from([137,80,78,71,13,10,26,10]));
});

test('image evidence invokes the OCR worker and produces a reviewable text candidate', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="180"><rect width="100%" height="100%" fill="white"/><text x="24" y="132" font-family="DejaVu Sans" font-size="112" font-weight="700" fill="black">12345</text></svg>');
  const image = await sharp(svg).png().toBuffer();
  let requestedLanguage = '';
  let recognizedBytes = 0;
  let terminated = false;
  const result = await extractEvidenceContent('image/png', image, { ocrWorkerFactory: async language => {
    requestedLanguage = language;
    return {
      recognize: async bytes => { recognizedBytes = bytes.length; return { data: { text: '12345', confidence: 96 } }; },
      terminate: async () => { terminated = true; },
    };
  } });
  assert.ok(result.extractedText.trim().length > 0);
  assert.ok(result.candidates[0].confidence === null || (result.candidates[0].confidence >= 0 && result.candidates[0].confidence <= 1));
  assert.equal(result.candidates[0].sourceLocator.image, 1);
  assert.equal(result.metadata.extractionMode, 'OCR');
  assert.equal(requestedLanguage, 'eng');
  assert.ok(recognizedBytes > 0);
  assert.equal(terminated, true);
});
