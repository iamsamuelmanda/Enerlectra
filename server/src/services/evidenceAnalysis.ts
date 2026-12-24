/**
 * Parse a JSON object returned by Ellie inference. Model output is untrusted;
 * callers must validate every field against their domain contract.
 */
export function parseEvidenceAnalysisObject(content: string): Record<string, unknown> {
  const cleaned = content.trim().replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('ELLIE_REASONING_OUTPUT_INVALID');
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('ELLIE_REASONING_OUTPUT_INVALID');
  return parsed as Record<string, unknown>;
}

/**
 * Rehydrate a completed extraction from tenant-scoped durable rows. This keeps
 * analysis retries independent from object storage and parser/OCR availability.
 */
export function restoreEvidenceExtraction(
  extraction: {
    parser_key: string; parser_version: string; status: 'EXTRACTED' | 'REVIEW_REQUIRED';
    extracted_text: string | null; extraction_metadata: Record<string, unknown> | null;
    page_count: number | null; error_code?: string | null;
  },
  rows: Array<{
    candidate_key: string; candidate_type: 'DOCUMENT_TEXT' | 'TABLE_ROW';
    field_key: string | null; field_value: Record<string, unknown> | string;
    source_locator: Record<string, unknown>; confidence: number | null;
  }>,
) {
  return {
    parserKey: extraction.parser_key,
    parserVersion: extraction.parser_version,
    status: extraction.status,
    extractedText: extraction.extracted_text ?? '',
    candidates: rows.map(row => ({
      candidateKey: row.candidate_key, candidateType: row.candidate_type,
      fieldKey: row.field_key, fieldValue: row.field_value,
      sourceLocator: row.source_locator, confidence: row.confidence,
    })),
    metadata: extraction.extraction_metadata ?? {},
    pageCount: extraction.page_count ?? null,
    ...(extraction.error_code ? { errorCode: extraction.error_code } : {}),
  };
}
