import {normalizeCustomerFields} from './customerFields.js';

export type CustomerImportRow = {
  rowIndex: number;
  name: string;
  email: string;
  phone: string;
  externalRef: string;
  duplicateMode: 'skip' | 'create';
};

export type CustomerImportProblem = { code: string; message: string };
export type NormalizedCustomerImportRow = CustomerImportRow & { problem: CustomerImportProblem | null };

/** Preview and execution must validate the same data without silently truncating it. */
export function normalizeCustomerImportRow(value: unknown, rowIndex: number): NormalizedCustomerImportRow {
  const fields = normalizeCustomerFields(value);
  const input = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const row: NormalizedCustomerImportRow = {
    ...fields, rowIndex, duplicateMode: input.duplicateMode === 'create' ? 'create' : 'skip',
    problem: fields.problem ? { ...fields.problem, code: fields.problem.code.replace('CUSTOMER_', 'IMPORT_') } : null,
  };
  if (row.problem) return row;
  const problem = (code: string, message: string) => ({ ...row, problem: { code, message } });
  if (input.duplicateMode !== undefined && input.duplicateMode !== 'skip' && input.duplicateMode !== 'create') {
    return problem('IMPORT_DUPLICATE_MODE_INVALID', 'Choose whether to skip a matching customer or create another one.');
  }
  return row;
}

export function customerImportBatchId(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : null;
}

export function customerImportFailure(error: unknown): { status: number; code: string; error: string } | null {
  const record = error && typeof error === 'object' ? error as { message?: unknown; code?: unknown } : {};
  const message = typeof record.message === 'string' ? record.message : '';
  if (message.includes('CUSTOMER_IMPORT_REQUEST_CONFLICT')) return {
    status: 409, code: 'CUSTOMER_IMPORT_REQUEST_CONFLICT',
    error: 'A saved row in this batch has different details. Retry the original file and choices, or review a new import before continuing.',
  };
  if (message.includes('CUSTOMER_IMPORT_LEGACY_RECEIPT_REVIEW_REQUIRED')) return {
    status: 409, code: 'CUSTOMER_IMPORT_LEGACY_RECEIPT_REVIEW_REQUIRED',
    error: 'This row belongs to an older saved import. Review the existing customers before starting a new batch.',
  };
  if (message.includes('CUSTOMER_IMPORT_ACTOR_NOT_ACTIVE_MEMBER') || message.includes('CUSTOMER_WRITE_PERMISSION_REQUIRED') || message.includes('CUSTOMER_READ_PERMISSION_REQUIRED')) return {
    status: 403, code: 'CUSTOMER_IMPORT_ACCESS_CHANGED', error: 'Your access has changed. Ask an administrator to review it before continuing.',
  };
  if (record.code === '23505') return {
    status: 409, code: 'CUSTOMER_REFERENCE_CONFLICT', error: 'A customer already uses this reference. Change it or choose to skip the matching customer.',
  };
  if (['CUSTOMER_IMPORT_ROW_KEY_INVALID', 'CUSTOMER_IMPORT_CONTEXT_REQUIRED', 'CUSTOMER_IMPORT_SIZE_INVALID'].some(code => message.includes(code))) return {
    status: 400, code: 'INVALID_IMPORT_BATCH', error: 'Choose a valid customer file and import batch.',
  };
  if (['CUSTOMER_NAME_REQUIRED', 'CUSTOMER_EMAIL_INVALID', 'CUSTOMER_PHONE_INVALID', 'CUSTOMER_REFERENCE_INVALID', 'CUSTOMER_IMPORT_DUPLICATE_MODE_INVALID'].some(code => message.includes(code))) return {
    status: 400, code: 'CUSTOMER_IMPORT_FIELDS_INVALID', error: 'Review the customer names, contact details, references and duplicate choices before continuing.',
  };
  return null;
}
