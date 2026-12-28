export function parseCustomerCsv(source: string, separator = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === separator) { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else field += char;
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted field.');
  row.push(field);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}


export type CustomerCsvRow = { name: string; email?: string; phone?: string; externalRef?: string };

/** Stable custom UUID (version 8) so reopening the same file can resume safely. */
export async function customerCsvBatchId(rows: CustomerCsvRow[]): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rows))));
  digest[6] = (digest[6] & 0x0f) | 0x80;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = [...digest].slice(0,16).map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20,32)}`;
}

export function customerCsvRowProblem(row: CustomerCsvRow): string | null {
  if (!row.name || row.name.length > 200) return 'Customer names must contain 1 to 200 characters.';
  if (row.email && (row.email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email))) return 'Check the email addresses.';
  if (row.phone && (!/^\+?[0-9\s().-]{7,25}$/.test(row.phone) || row.phone.replace(/\D/g, '').length < 7)) return 'Phone numbers need at least seven digits.';
  if (row.externalRef && row.externalRef.length > 200) return 'Customer references must contain at most 200 characters.';
  return null;
}
