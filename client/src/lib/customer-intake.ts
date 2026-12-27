// Customer intake for businesses that don't keep spreadsheets: a photo of a paper notebook,
// spoken dictation, phone-by-phone quick entry, phone contacts (.vcf / Contact Picker), or a
// pasted list (from WhatsApp, SMS, a notebook). Every channel produces the same clean rows as CSV,
// so duplicate detection and safe, resumable import work identically.
export type IntakeRow = { name: string; phone: string; email: string };
const PHONE = /(\+?\d[\d\s().-]{6,22}\d)/;
const EMAIL = /([^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+)/;

const SPOKEN_DIGIT_WORDS: Readonly<Record<string, string>> = {
  zero: '0',
  oh: '0',
  o: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};

/**
 * Turns spoken digit sequences inside speech transcripts ("oh nine seven seven one two three...")
 * into compact numbers while leaving normal names untouched.
 */
export function normalizeSpokenNumbers(text: string): string {
  const tokens = text
    .replace(/\bplus\s+(?=(?:zero|oh|o|one|two|three|four|five|six|seven|eight|nine|\d))/gi, '+')
    .split(/(\s+)/);

  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    const clean = token.toLowerCase().replace(/^[+,.-]+|[.,;!?-]+$/g, '');
    const prefix = token.startsWith('+') ? '+' : '';
    const isDigitWord = clean in SPOKEN_DIGIT_WORDS;
    const isDigits = /^\+?\d+$/.test(token.replace(/[.,;!?-]/g, ''));
    if (isDigitWord || isDigits) {
      // Look ahead across whitespace to see if this is a phone-length sequence of spoken digits/chunks.
      const run: string[] = [];
      let j = i;
      let digitCount = 0;
      while (j < tokens.length) {
        const current = tokens[j];
        if (/^\s+$/.test(current)) {
          j++;
          continue;
        }
        const stripped = current.toLowerCase().replace(/[,.;!?-]+$/g, '');
        if (stripped === 'plus' && run.length === 0) {
          run.push('+');
          j++;
          continue;
        }
        const hasPlus = stripped.startsWith('+') && run.length === 0;
        const bare = hasPlus ? stripped.slice(1) : stripped;
        if (bare in SPOKEN_DIGIT_WORDS) {
          if (hasPlus) run.push('+');
          run.push(SPOKEN_DIGIT_WORDS[bare]);
          digitCount += 1;
          j++;
          continue;
        }
        if (/^\d+$/.test(bare)) {
          if (hasPlus) run.push('+');
          run.push(bare);
          digitCount += bare.length;
          j++;
          continue;
        }
        break;
      }
      if (digitCount >= 6) {
        out.push((prefix && !run[0]?.startsWith('+') ? prefix : '') + run.join(''));
        i = j;
        continue;
      }
    }
    out.push(token);
    i++;
  }
  return out.join('');
}

/** Parses dictated voice input into customer intake rows ("Chanda Mulenga 0977123456 next customer ..."). */
export function parseSpokenCustomers(transcript: string): IntakeRow[] {
  const segmented = transcript
    .replace(/\b(?:next customer|next person|new line|next line)\b/gi, '\n')
    .replace(/[;]/g, '\n');
  const normalizedLines = segmented
    .split(/\r?\n/)
    .map(line => normalizeSpokenNumbers(line).trim())
    .filter(Boolean)
    .join('\n');
  return parsePastedCustomers(normalizedLines);
}

const NOTEBOOK_NOISE_LINE = /^(?:customer(?:\s+list|\s+names?)?|clients?|name\s*[,/&|-]\s*phone|page\s*\d+|no\.?\s*name)$/i;

/**
 * Cleans OCR text captured from a photo of paper, a notebook or business card before parsing
 * customer rows: removes numbering prefixes, skips obvious heading lines, and repairs O/l digit slips
 * inside phone-like tokens.
 */
export function cleanOcrCustomerText(rawText: string): IntakeRow[] {
  const cleanedLines: string[] = [];
  for (const raw of rawText.split(/\r?\n/)) {
    let line = raw
      .replace(/^\s*(?:\(?\d{1,3}[).:-]|[-*•●▪])\s+/, '')
      .replace(/[|_]{2,}/g, ' ')
      .trim();
    if (!line || line.length < 2 || NOTEBOOK_NOISE_LINE.test(line)) continue;
    // Repair common OCR slips inside phone-like chunks (tokens with mostly digits).
    line = line.replace(/\b[+?\dOoIlSB]{7,16}\b/g, token => {
      const digitLike = (token.match(/\d/g) || []).length;
      if (digitLike < 5) return token;
      return token
        .replace(/[Oo]/g, '0')
        .replace(/[Il]/g, '1')
        .replace(/S/g, '5')
        .replace(/B/g, '8');
    });
    cleanedLines.push(line);
  }
  return parsePastedCustomers(cleanedLines.join('\n'));
}

/** One customer per line, in any order: "Chanda Mulenga 0977 123456", "0977123456 - Chanda", "Kabwe Farms, ops@kf.co.zm". */
export function parsePastedCustomers(text: string): IntakeRow[] {
  const rows: IntakeRow[] = [];
  for (const raw of text.split(/\r?\n/)) {
    // WhatsApp chat exports start lines with "12/12/2026, 09:14 - ": drop that prefix.
    const line = raw.replace(/^\[?\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]m)?\]?\s*[-–]\s*/i, '').trim();
    if (!line) continue;
    const phone = (line.match(PHONE)?.[1] ?? '').trim();
    const email = (line.match(EMAIL)?.[1] ?? '').trim();
    // Only the punctuation around the number or email goes; "Kabwe-Farms, Ltd" keeps its own.
    const around = '[\\s,;:|–-]*';
    let rest = line;
    for (const found of [phone, email]) if (found) rest = rest.replace(found, '\u0001');
    const name = rest.replace(new RegExp(around + '\u0001' + around, 'g'), ' ')
      .replace(/^[\s,;:|–-]+|[\s,;:|–-]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!name && !phone && !email) continue;
    rows.push({ name, phone, email });
  }
  return rows;
}

const HEADER_WORDS = new Set(['name', 'fullname', 'firstname', 'lastname', 'customer', 'customername', 'client', 'clientname', 'business', 'businessname', 'company', 'companyname',
  'phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cell', 'contact', 'telephone', 'tel', 'email', 'emailaddress', 'address', 'location', 'town', 'notes', 'externalref', 'customerid', 'reference', 'accountnumber', 'id']);

/** A list copied from a spreadsheet, whose first line names its columns. Null when it is a plain contact list. */
export function pastedTable(text: string): { source: string } | null {
  const first = text.split(/\r?\n/).find(line => line.trim()) ?? '';
  const tabs = first.includes('\t');
  const cells = first.split(tabs ? '\t' : ',').map(cell => cell.trim().replace(/^"|"$/g, '').toLowerCase().replace(/[^a-z]/g, ''));
  if (cells.length < 2 || !cells.every(cell => HEADER_WORDS.has(cell))) return null;
  if (!tabs) return { source: text };
  // Spreadsheet cells arrive separated by tabs. Quote each one so commas inside a cell stay in it.
  return { source: text.split(/\r?\n/).filter(line => line.trim()).map(line => line.split('\t').map(cell => '"' + cell.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"').replace(/"/g, '""') + '"').join(',')).join('\n') };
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
