import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEvidenceAnalysisObject } from '../server/src/services/evidenceAnalysis.ts';

test('parses JSON objects and fenced JSON from Ellie inference', () => {
  assert.deepEqual(parseEvidenceAnalysisObject('{"summary":"ok"}'), { summary: 'ok' });
  assert.deepEqual(parseEvidenceAnalysisObject('```json\n{"summary":"ok"}\n```'), { summary: 'ok' });
});

test('rejects arrays, primitives and malformed inference output', () => {
  for (const value of ['[]', 'null', 'not json', '{"broken":']) {
    assert.throws(() => parseEvidenceAnalysisObject(value));
  }
});

import { restoreEvidenceExtraction } from '../server/src/services/evidenceAnalysis.ts';

test('rehydrates a persisted extraction without invoking its parser again', () => {
  const restored = restoreEvidenceExtraction({
    parser_key: 'csv-rfc4180', parser_version: '1.0.0', status: 'REVIEW_REQUIRED',
    extracted_text: 'customer,amount\\nAcme,10', extraction_metadata: { rowCount: 1 },
    page_count: null, error_code: null,
  }, [{
    candidate_key: 'row:2', candidate_type: 'TABLE_ROW', field_key: null,
    field_value: { customer: 'Acme', amount: '10' }, source_locator: { row: 2 },
    confidence: 1,
  }]);
  assert.equal(restored.parserKey, 'csv-rfc4180');
  assert.equal(restored.extractedText, 'customer,amount\\nAcme,10');
  assert.deepEqual(restored.candidates[0], {
    candidateKey: 'row:2', candidateType: 'TABLE_ROW', fieldKey: null,
    fieldValue: { customer: 'Acme', amount: '10' }, sourceLocator: { row: 2 },
    confidence: 1,
  });
  assert.equal(restored.status, 'REVIEW_REQUIRED');
});

test('preserves parser failure metadata when rehydrating durable extraction', () => {
  const restored = restoreEvidenceExtraction({
    parser_key: 'pdf-text', parser_version: '1.0.0', status: 'REVIEW_REQUIRED',
    extracted_text: '', extraction_metadata: { ocrRequired: true },
    page_count: 2, error_code: 'PDF_OCR_REQUIRED',
  }, []);
  assert.equal(restored.errorCode, 'PDF_OCR_REQUIRED');
  assert.deepEqual(restored.metadata, { ocrRequired: true });
});
