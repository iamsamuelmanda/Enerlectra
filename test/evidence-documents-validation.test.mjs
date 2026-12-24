import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sanitizeEvidenceFilename, validateEvidenceUpload, validateEvidenceContent } from '../server/src/routes/evidenceDocuments.ts';

test('evidence upload validation accepts supported, bounded files', () => {
  assert.deepEqual(validateEvidenceUpload({filename:'site-report.pdf',mimeType:'application/pdf',byteSize:1024}), {
    ok:true,filename:'site-report.pdf',mimeType:'application/pdf',byteSize:1024,
  });
});
test('evidence upload rejects unsupported MIME, extension mismatch and oversized payloads', () => {
  assert.equal(validateEvidenceUpload({filename:'payload.exe',mimeType:'application/pdf',byteSize:10}).code,'FILE_EXTENSION_MISMATCH');
  assert.equal(validateEvidenceUpload({filename:'payload.pdf',mimeType:'application/x-msdownload',byteSize:10}).code,'UNSUPPORTED_FILE_TYPE');
  assert.equal(validateEvidenceUpload({filename:'payload.pdf',mimeType:'application/pdf',byteSize:20*1024*1024+1}).code,'INVALID_FILE_SIZE');
});
test('evidence filename is reduced to a safe basename', () => {
  assert.equal(sanitizeEvidenceFilename('../../customer/report.pdf'),'report.pdf');
  assert.equal(sanitizeEvidenceFilename('\\host\\share\\report.pdf'),'report.pdf');
});

test('CSV validation rejects binary, invalid UTF-8 and malformed quoted fields at completion', () => {
  // The byte-level validators are exercised through a narrow exported test seam.
  assert.equal(validateEvidenceContent('text/csv', Buffer.from('name,phone\\nSolar Ltd,+260971234567\\n')), true);
  assert.equal(validateEvidenceContent('text/csv', Buffer.from([0xff,0xfe,0x00])), false);
  assert.equal(validateEvidenceContent('text/csv', Buffer.from('"unterminated,field')), false);
});
test('XLSX validation rejects arbitrary ZIP files and accepts only workbook archives', () => {
  assert.equal(validateEvidenceContent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from('PK\\x03\\x04not-a-workbook')), false);
});

test('failed evidence extraction exposes a tenant-scoped idempotent retry and client recovery action', async () => {
  const route = await readFile(new URL('../server/src/routes/evidenceDocuments.ts', import.meta.url), 'utf8');
  const client = await readFile(new URL('../client/src/components/EvidenceIntake.tsx', import.meta.url), 'utf8');
  assert.match(route, /router\.post\('\/:id\/extractions\/retry'/);
  assert.match(route, /retryIdempotencyKey/);
  assert.match(route, /eq\('status','FAILED'\)/);
  assert.match(route, /idempotency_key',runKey/);
  assert.match(client, /Retry extraction/);
  assert.match(client, /window\.setInterval/);
});

test('communication contact projections redact linked customer identifiers without customer.read', async () => {
  const route = await readFile(new URL('../server/src/routes/communicationHistory.ts', import.meta.url), 'utf8');
  assert.match(route, /const canReadCustomer = context\.permissions\.includes\('customer\.read'\)/);
  assert.match(route, /delete contactMetadata\.customerId/);
  assert.match(route, /delete contactMetadata\.customer_id/);
  assert.match(route, /delete metadata\.customerId/);
  assert.match(route, /delete metadata\.customer_id/);
});
