// Customer intake for businesses that don't keep spreadsheets: a pasted list (from WhatsApp, SMS,
// a notebook) or contacts shared from a phone (.vcf). Both become the same rows as a CSV import,
// so the same duplicate review and safe, resumable import applies.
export type IntakeRow = { name: string; phone: string; email: string };
const PHONE = /(\+?\d[\d\s().-]{6,22}\d)/;
const EMAIL = /([^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+)/;

/** One customer per line, in any order: "Chanda Mulenga 0977 123456", "0977123456 - Chanda", "Kabwe Farms, ops@kf.co.zm". */
export function parsePastedCustomers(text: string): IntakeRow[] {
  const rows: IntakeRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // WhatsApp chat exports start lines with "12/12/2026, 09:14 - ": drop that prefix.
    const line = raw.replace(/^\[?\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]m)?\]?\s*[-–]\s*/i, '').trim();
    if (!line) continue;
    const phone = (line.match(PHONE)?.[1] ?? '').trim();
    const email = (line.match(EMAIL)?.[1] ?? '').trim();
    const name = line.replace(phone, ' ').replace(email, ' ').replace(/[\t,;:|–-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name && !phone && !email) continue;
    rows.push({ name, phone, email });
  }
  return rows;
}

/** Contacts shared from Android or iPhone as a .vcf file. */
export function parseVcard(text: string): IntakeRow[] {
  const unfolded = text.replace(/\r?\n[ \t]/g, '');
  const rows: IntakeRow[] = [];
  for (const card of unfolded.split(/BEGIN:VCARD/i).slice(1)) {
    const lines = card.split(/\r?\n/);
    const value = (key: string) => {
      const line = lines.find(item => new RegExp('^(item\\d+\\.)?' + key + '[;:]', 'i').test(item));
      return line ? line.slice(line.indexOf(':') + 1).replace(/\\,/g, ',').replace(/\\;/g, ';').trim() : '';
    };
    let name = value('FN');
    if (!name) { const parts = value('N').split(';'); name = [parts[1], parts[0]].filter(Boolean).join(' ').trim(); }
    const phone = value('TEL').replace(/^tel:/i, '');
    const email = value('EMAIL');
    if (name || phone || email) rows.push({ name, phone, email });
  }
  return rows;
}

export const intakeHeaders = ['Name', 'Phone', 'Email'];
export const intakeRecords = (rows: IntakeRow[]) => rows.map(row => [row.name, row.phone, row.email]);
