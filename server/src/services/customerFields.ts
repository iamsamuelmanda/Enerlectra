export type CustomerFields = { name: string; email: string; phone: string; externalRef: string };
export type CustomerFieldProblem = { code: string; message: string };

/** One field contract for direct customer creation, CSV intake and governed operations. */
export function normalizeCustomerFields(value: unknown): CustomerFields & { problem: CustomerFieldProblem | null } {
  const object = value !== null && typeof value === 'object' && !Array.isArray(value);
  const input = object ? value as Record<string, unknown> : {};
  const text = (key: string) => typeof input[key] === 'string' ? (input[key] as string).trim() : '';
  const fields = { name: text('name'), email: text('email').toLowerCase(), phone: text('phone'), externalRef: text('externalRef') };
  const problem = (code: string, message: string) => ({ ...fields, problem: { code, message } });
  if (!object) return problem('CUSTOMER_ROW_INVALID', 'Provide the customer details.');
  if (!fields.name || fields.name.length > 200) return problem('CUSTOMER_NAME_INVALID', 'Customer names must contain 1 to 200 characters.');
  for (const field of ['email', 'phone', 'externalRef'] as const) {
    if (input[field] !== undefined && input[field] !== null && typeof input[field] !== 'string') {
      return problem('CUSTOMER_FIELD_INVALID', 'Email, phone and reference values must be text.');
    }
  }
  if (fields.email.length > 320 || fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
    return problem('CUSTOMER_EMAIL_INVALID', 'Enter a valid email address or leave it empty.');
  }
  if (fields.phone && (!/^\+?[0-9\s().-]{7,25}$/.test(fields.phone) || fields.phone.replace(/\D/g, '').length < 7)) {
    return problem('CUSTOMER_PHONE_INVALID', 'Enter a phone number with at least seven digits or leave it empty.');
  }
  if (fields.externalRef.length > 200) return problem('CUSTOMER_REFERENCE_INVALID', 'Customer references must contain at most 200 characters.');
  return { ...fields, problem: null };
}
