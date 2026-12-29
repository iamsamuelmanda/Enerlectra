import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Contact,
  FileSpreadsheet,
  Mic,
  MicOff,
  Plus,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { apiPost, apiPostBinary } from '@/lib/api';
import { openSpreadsheet } from '@/lib/open-spreadsheet';
import { parseCustomerCsv, customerCsvBatchId, customerCsvRowProblem } from '@/lib/customer-import-csv';
import {
  cleanOcrCustomerText,
  intakeHeaders,
  intakeRecords,
  parsePastedCustomers,
  parseSpokenCustomers,
  parseVcard,
  pastedTable,
  type IntakeRow,
} from '@/lib/customer-intake';

type Row = { name: string; email: string; phone: string; externalRef: string };
type Existing = { id: string; name: string; email?: string | null; phone?: string | null };
type Match = { rowIndex: number; duplicate: null | Existing; nameMatch?: null | Existing };
type Mapping = Record<keyof Row, string>;
type Receipt = {
  saved: number;
  skipped: number;
  invalid: number;
  leftOut: number;
  savedEarlier: number;
  allEarlier: boolean;
  earlierRunAt: string | null;
  /** The one customer this save added, so the owner can go straight to their record. */
  only?: { id: string; name: string } | null;
};
/** What to do with one row: leave it out, skip it as an existing customer, or save it as a new one. */
type Decision = 'leave' | 'skip' | 'create';
const customerHeadings = ['name', 'full name', 'customer', 'customer name', 'client', 'client name', 'business name', 'company name', 'email', 'email address', 'phone', 'phone number', 'mobile', 'mobile number', 'cell', 'telephone', 'tel', 'customer id', 'reference', 'account number'];
type IntakeMethod = 'photo' | 'quick' | 'voice' | 'contacts' | 'paste' | 'spreadsheet';

type BrowserSpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type ContactPickerNavigator = Navigator & {
  contacts?: {
    select: (
      properties: Array<'name' | 'tel' | 'email'>,
      options?: { multiple?: boolean },
    ) => Promise<Array<{ name?: string[]; tel?: string[]; email?: string[] }>>;
  };
};

const emptyMapping: Mapping = { name: '', email: '', phone: '', externalRef: '' };
const contactOf = (row: { email?: string | null; phone?: string | null }) =>
  [row.email, row.phone].filter(Boolean).join(' · ');
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
function suggest(headers: string[], names: string[]) {
  return headers.find(header => names.includes(header.toLowerCase().replace(/[^a-z]/g, ''))) || '';
}

function getSpeechRecognitionCtor(): (new () => BrowserSpeechRecognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => BrowserSpeechRecognition;
    webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

const METHODS: ReadonlyArray<{
  key: IntakeMethod;
  label: string;
  shortHint: string;
  Icon: typeof Camera;
}> = [
  { key: 'photo', label: 'Photo of paper', shortHint: 'Notebook, card or ledger', Icon: Camera },
  { key: 'quick', label: 'Type on phone', shortHint: 'One by one from notes', Icon: UserPlus },
  { key: 'voice', label: 'Speak aloud', shortHint: 'Say name and number', Icon: Mic },
  { key: 'contacts', label: 'Phone contacts', shortHint: 'Saved in your phone', Icon: Contact },
  { key: 'paste', label: 'WhatsApp / SMS', shortHint: 'Paste text lines', Icon: ClipboardPaste },
  { key: 'spreadsheet', label: 'Spreadsheet', shortHint: 'Excel or CSV file', Icon: FileSpreadsheet },
];

export default function CustomerImport({ onImported }: { onImported: () => void }) {
  const [method, setMethod] = useState<IntakeMethod>('photo');
  const [sourceLabel, setSourceLabel] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [records, setRecords] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Mapping>(emptyMapping);
  const [fixes, setFixes] = useState<Record<number, Partial<Row>>>({});
  const [fixing, setFixing] = useState<number | null>(null);
  const [decisions, setDecisions] = useState<Record<number, Decision>>({});
  /** Keyed by the row's place in the list. Null until the rows have been checked. */
  const [matches, setMatches] = useState<Record<number, Match> | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);

  // Photo OCR state
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoName, setPhotoName] = useState('');
  const [ocrText, setOcrText] = useState('');
  const [ocrConfidence, setOcrConfidence] = useState<number | null>(null);

  // Quick one-by-one entry state
  const [quickName, setQuickName] = useState('');
  const [quickPhone, setQuickPhone] = useState('');
  const [quickEmail, setQuickEmail] = useState('');

  // Voice dictation state
  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceInterim, setVoiceInterim] = useState('');

  // Paste state
  const [pasted, setPasted] = useState('');

  const contactPickerSupported = useMemo(
    () => typeof navigator !== 'undefined' && Boolean((navigator as ContactPickerNavigator).contacts?.select),
    [],
  );

  useEffect(() => () => {
    try { recognitionRef.current?.stop(); } catch { /* ignore unmount cleanup */ }
  }, []);

  const rows = useMemo<Row[]>(() => records.map((record, index) => {
    const value = (key: keyof Row) =>
      fixes[index]?.[key] ?? (mapping[key] ? String(record[headers.indexOf(mapping[key])] ?? '').trim() : '');
    return {
      name: value('name').trim(),
      email: value('email').trim(),
      phone: value('phone').trim(),
      externalRef: value('externalRef').trim(),
    };
  }), [records, headers, mapping, fixes]);

  const problems = rows.map(customerCsvRowProblem);
  const included = rows.map((_, index) => index).filter(index => !problems[index] && decisions[index] !== 'leave');
  const leftOut = rows.length - included.length;
  const problemCount = problems.filter(Boolean).length;
  const possible = matches ? Object.values(matches).filter(item => item.duplicate || item.nameMatch).length : 0;
  const ready = Boolean(mapping.name) && included.length > 0 && fixing === null;
  const locked = busy || attempted;

  const isSimpleIntake = headers.length === intakeHeaders.length && headers.every((h, i) => h === intakeHeaders[i]);

  const clear = () => {
    setError('');
    setReceipt(null);
    setMatches(null);
    setAttempted(false);
    setFixes({});
    setFixing(null);
    setDecisions({});
    setSourceLabel('');
    setHeaders([]);
    setRecords([]);
    setMapping(emptyMapping);
  };

  const useTable = (source: string, label: string) => {
    const parsed = parseCustomerCsv(source.replace(/^\uFEFF/, ''));
    if (parsed.length < 2) throw new Error('The list needs a header row and at least one customer row.');
    if (parsed.length - 1 > 250) throw new Error('Import up to 250 customers at a time. Split the list into smaller parts.');
    const nextHeaders = parsed[0].map(value => value.trim());
    if (nextHeaders.some(value => !value) || new Set(nextHeaders.map(value => value.toLowerCase())).size !== nextHeaders.length) {
      throw new Error('Every column needs its own heading.');
    }
    setSourceLabel(label);
    setHeaders(nextHeaders);
    setRecords(parsed.slice(1));
    setMapping({
      name: suggest(nextHeaders, ['name', 'fullname', 'customer', 'client', 'customername', 'clientname', 'businessname', 'companyname']),
      email: suggest(nextHeaders, ['email', 'emailaddress']),
      phone: suggest(nextHeaders, ['phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cell', 'telephone', 'tel']),
      externalRef: suggest(nextHeaders, ['externalref', 'customerid', 'reference', 'accountnumber']),
    });
  };

  // Appends into simple 3-column staging when already staging phone/photo/voice rows, or starts clean.
  const stageIntakeRows = (intake: IntakeRow[], label: string, append = isSimpleIntake && !receipt) => {
    if (!intake.length) throw new Error('No customer names or phone numbers were found yet.');
    const nextRecords = intakeRecords(intake);
    if (append) {
      if (records.length + nextRecords.length > 250) {
        throw new Error('You can check up to 250 customers at a time. Save this batch first, then add more.');
      }
      setError('');
      setMatches(null);
      setReceipt(null);
      setAttempted(false);
      setSourceLabel(prev => (prev ? `${prev} + ${label}` : label));
      setRecords(prev => [...prev, ...nextRecords]);
      return;
    }
    clear();
    if (intake.length > 250) throw new Error('Import up to 250 customers at a time. Split the list into smaller parts.');
    setSourceLabel(label);
    setHeaders(intakeHeaders);
    setRecords(nextRecords);
    setMapping({ name: 'Name', email: 'Email', phone: 'Phone', externalRef: '' });
  };

  const handlePhotoUpload = async (file?: File) => {
    if (!file) return;
    setError('');
    setPhotoName(file.name);
    setPhotoBusy(true);
    setOcrConfidence(null);
    try {
      const result = await apiPostBinary<{ text: string; confidence: number | null; lineCount: number }>(
        '/resources/customers/import/ocr',
        file,
        'image/jpeg',
      );
      setOcrText(result.text || '');
      setOcrConfidence(result.confidence);
      const extracted = cleanOcrCustomerText(result.text || '');
      if (!extracted.length) {
        setError(
          'Could not read clear names or phone numbers from that photo. Retake in bright light with the page flat, or edit the text box below.',
        );
        return;
      }
      stageIntakeRows(extracted, `Photo (${file.name})`);
    } catch (reason) {
      setPhotoName('');
      setError(reason instanceof Error ? reason.message : 'Could not read this photo. Try again in clearer light.');
    } finally {
      setPhotoBusy(false);
    }
  };

  const applyOcrText = () => {
    setError('');
    try {
      const parsed = cleanOcrCustomerText(ocrText);
      stageIntakeRows(parsed, photoName ? `Edited photo (${photoName})` : 'Edited photo text', false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read those lines.');
    }
  };

  const addQuickCustomer = (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    const name = quickName.trim();
    const phone = quickPhone.trim();
    const email = quickEmail.trim();
    if (!name) {
      setError('Enter the customer or business name first.');
      return;
    }
    try {
      stageIntakeRows([{ name, phone, email }], 'Typed on phone');
      setQuickName('');
      setQuickPhone('');
      setQuickEmail('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not add this customer.');
    }
  };

  const toggleVoice = () => {
    setError('');
    if (listening) {
      try { recognitionRef.current?.stop(); } catch { /* ignore */ }
      setListening(false);
      setVoiceInterim('');
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError('Live microphone dictation is not supported in this browser. Tap "Type on phone" or "Paste" and use your phone keyboard microphone.');
      return;
    }
    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
      rec.onresult = event => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const text = event.results[i]?.[0]?.transcript ?? '';
          if (event.results[i]?.isFinal) finalChunk += `${text} `;
          else interimChunk += text;
        }
        if (finalChunk.trim()) {
          setVoiceTranscript(prev => [prev.trim(), finalChunk.trim()].filter(Boolean).join('\n'));
        }
        setVoiceInterim(interimChunk.trim());
      };
      rec.onerror = event => {
        setListening(false);
        setVoiceInterim('');
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setError('Microphone permission was blocked. Allow microphone access or type using your keyboard mic.');
        } else if (event.error && event.error !== 'no-speech' && event.error !== 'aborted') {
          setError('Voice capture stopped cleanly. Check the text box or tap Speak again.');
        }
      };
      rec.onend = () => {
        setListening(false);
        setVoiceInterim('');
      };
      recognitionRef.current = rec;
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
      setError('Could not start the microphone here. Use your phone keyboard mic in "Type on phone".');
    }
  };

  const applySpokenText = () => {
    setError('');
    try {
      const spokenRows = parseSpokenCustomers(voiceTranscript);
      stageIntakeRows(spokenRows, 'Spoken list');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read names and numbers from that speech.');
    }
  };

  const pickPhoneContacts = async () => {
    setError('');
    const nav = navigator as ContactPickerNavigator;
    if (!nav.contacts?.select) {
      setError('This browser cannot open phone contacts directly. Share contacts from your Phone app and pick that file below.');
      return;
    }
    setBusy(true);
    try {
      const picked = await nav.contacts.select(['name', 'tel', 'email'], { multiple: true });
      if (!picked.length) return;
      const rowsFromPhone: IntakeRow[] = picked
        .map(person => ({
          name: (person.name?.[0] || '').trim(),
          phone: (person.tel?.[0] || '').trim(),
          email: (person.email?.[0] || '').trim(),
        }))
        .filter(item => item.name || item.phone || item.email);
      stageIntakeRows(rowsFromPhone, 'Phone contacts');
    } catch (reason) {
      if (reason instanceof Error && reason.name === 'AbortError') return;
      setError(reason instanceof Error ? reason.message : 'Could not read selected phone contacts.');
    } finally {
      setBusy(false);
    }
  };

  const chooseContactCardFile = async (file?: File) => {
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      const text = await file.text();
      stageIntakeRows(parseVcard(text), file.name);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read this contacts file.');
    } finally {
      setBusy(false);
    }
  };

  const chooseSpreadsheetFile = async (file?: File) => {
    if (!file) return;
    clear();
    setBusy(true);
    try {
      if (/\.vcf$/i.test(file.name) || /vcard/i.test(file.type)) {
        stageIntakeRows(parseVcard(await file.text()), file.name, false);
      } else {
        useTable((await openSpreadsheet(file, customerHeadings)).source, file.name);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read this spreadsheet.');
    } finally {
      setBusy(false);
    }
  };

  const usePasted = () => {
    setError('');
    try {
      const table = pastedTable(pasted);
      if (table) {
        clear();
        useTable(table.source, 'Pasted table');
      } else {
        stageIntakeRows(parsePastedCustomers(pasted), 'WhatsApp / pasted notes');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not read this list.');
    }
  };

  const fix = (index: number, key: keyof Row, value: string) => {
    setFixes(current => ({ ...current, [index]: { ...current[index], [key]: value } }));
    setMatches(null);
  };

  const previewImport = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const result = await apiPost<{ rows: Match[] }>('/resources/customers/import/preview', {
        rows: included.map(index => rows[index]),
      });
      const checked: Record<number, Match> = {};
      const next = { ...decisions };
      for (const item of result.rows || []) {
        const index = included[item.rowIndex];
        if (index === undefined) continue;
        checked[index] = item;
        if (item.duplicate) next[index] = 'skip';
        // The same name with no phone or email to tell them apart is left out unless someone says otherwise.
        else if (item.nameMatch) next[index] = contactOf(rows[index]) || rows[index].externalRef ? 'create' : 'leave';
        else delete next[index];
      }
      if (Object.keys(checked).length !== included.length) throw new Error('Could not check every customer. Try again.');
      setMatches(checked);
      setDecisions(next);
      return { checked, next };
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not check this list. Try again.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  // One tap: check for existing customers, and save straight away when nothing matches.
  // Only a possible match stops the save, so the owner decides about that customer alone.
  const checkThenSave = async () => {
    const found = await previewImport();
    if (found && !Object.values(found.checked).some(item => item.duplicate || item.nameMatch)) await importRows(found.next);
  };

  const importRows = async (checkedDecisions?: Record<number, Decision>) => {
    if ((!matches && !checkedDecisions) || !included.length) return;
    const chosen = checkedDecisions ?? decisions;
    setBusy(true);
    setError('');
    setAttempted(true);
    try {
      const sent = included.map(index => rows[index]);
      const result = await apiPost<{
        imported: number;
        skipped: number;
        invalid: number;
        savedEarlier?: number;
        checkedEarlier?: number;
        earlierRunAt?: string | null;
        results?: Array<{ rowIndex: number; status: string; customerId?: string }>;
      }>('/resources/customers/import', {
        batchId: await customerCsvBatchId(sent),
        rows: sent.map((row, position) => ({
          ...row,
          duplicateMode: chosen[included[position]] === 'create' ? 'create' : 'skip',
        })),
      });
      const savedEarlier = result.savedEarlier ?? 0;
      setReceipt({
        saved: result.imported - savedEarlier,
        skipped: result.skipped,
        invalid: result.invalid,
        leftOut,
        savedEarlier,
        allEarlier: (result.checkedEarlier ?? 0) === sent.length,
        earlierRunAt: result.earlierRunAt ?? null,
        only: (() => {
          const added = (result.results ?? []).filter(row => row.status === 'IMPORTED' && row.customerId);
          return savedEarlier === 0 && added.length === 1 && sent.length === 1 ? { id: String(added[0].customerId), name: sent[0].name } : null;
        })(),
      });
      onImported();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'The import stopped. Continue it to save the rest; saved rows are not added twice.',
      );
    } finally {
      setBusy(false);
    }
  };

  const review = (row: Row, index: number) => {
    const problem = problems[index];
    const match = matches?.[index];
    const existing = match?.duplicate ?? match?.nameMatch;
    if (receipt) return problem || decisions[index] === 'leave' ? 'Left out' : 'Included';
    if (problem) {
      return (
        <>
          <small>{problem}</small>
          <small>This row is left out until it is fixed.</small>
          <button
            className="button button-light"
            type="button"
            disabled={locked}
            aria-label={`Fix row ${index + 1}`}
            onClick={() => setFixing(index)}
          >
            Fix row
          </button>
        </>
      );
    }
    const choices: Array<[Decision, string]> = match?.duplicate
      ? [['skip', 'Skip, already saved'], ['create', 'Save as a new customer']]
      : [['create', 'Save as a new customer'], ['leave', 'Leave out']];
    if (existing) {
      return (
        <>
          <small>
            {match?.duplicate
              ? existing.id.startsWith('file-row-')
                ? 'Same phone, email or reference in this list: '
                : 'Already a customer: '
              : 'A customer already has this name: '}
            {existing.name}
            {contactOf(existing) && ` (${contactOf(existing)})`}
          </small>
          <select
            disabled={locked}
            aria-label={`Decision for ${row.name}`}
            value={decisions[index] ?? choices[0][0]}
            onChange={event => setDecisions(current => ({ ...current, [index]: event.target.value as Decision }))}
          >
            {choices.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </>
      );
    }
    const left = decisions[index] === 'leave';
    return (
      <>
        <small>{left ? 'Left out' : match ? 'New customer' : 'Not checked yet'}</small>
        {!left && !contactOf(row) && <small>No phone or email. Check the name.</small>}
        <span className="customer-import-row-actions">
          <button
            type="button"
            disabled={locked}
            aria-label={`Edit row ${index + 1}`}
            onClick={() => setFixing(index)}
          >
            Edit
          </button>
          <button
            type="button"
            disabled={locked}
            aria-label={`${left ? 'Include row ' : 'Leave out row '}${index + 1}`}
            onClick={() => {
              setDecisions(current => {
                const next = { ...current };
                if (left) delete next[index];
                else next[index] = 'leave';
                return next;
              });
              if (left) setMatches(null);
            }}
          >
            {left ? 'Include' : 'Leave out'}
          </button>
        </span>
      </>
    );
  };

  return (
    <section className="customer-import">
      <div className="customer-import-head">
        <div>
          <h2 tabIndex={-1}>Bring your customers in</h2>
          <p>
            No computer or spreadsheet needed. Take a photo of your notebook, speak names aloud, copy from your phone
            contacts, or add them one by one — all from your phone.
          </p>
        </div>
      </div>

      <div role="tablist" aria-label="Choose how to bring customers in" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {METHODS.map(({ key, label, shortHint, Icon }) => {
          const active = method === key;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={busy || photoBusy}
              onClick={() => { setError(''); setMethod(key); }}
              className={`flex min-h-[56px] items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                active
                  ? 'border-emerald-900 bg-emerald-50 text-slate-950 shadow-2xs'
                  : 'border-stone-200 bg-white text-slate-800 hover:border-stone-300'
              }`}
            >
              <Icon size={18} className={`mt-0.5 shrink-0 ${active ? 'text-emerald-900' : 'text-slate-600'}`} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold leading-snug">{label}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-slate-600">{shortHint}</span>
              </span>
            </button>
          );
        })}
      </div>

      {method === 'photo' && (
        <div role="tabpanel" aria-label="Photo of paper or notebook" className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3">
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Snap a clear picture of a notebook page, ledger, business card or printed sheet. Enerlectra reads the names and numbers for you to check before saving.
          </p>
          <label className="customer-import-file min-h-[52px]">
            <Camera size={18} aria-hidden="true" />
            <span className="customer-import-file-name">
              {photoBusy ? 'Reading words from your photo…' : photoName ? `Scanned: ${photoName}` : 'Take photo or choose picture'}
            </span>
            {photoName && !photoBusy && (
              <span className="customer-import-file-action" aria-hidden="true">Scan another</span>
            )}
            <input
              aria-label="Take photo or choose picture of customer list"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/*"
              capture="environment"
              disabled={busy || photoBusy}
              onChange={event => {
                const file = event.target.files?.[0];
                event.currentTarget.value = '';
                void handlePhotoUpload(file);
              }}
            />
          </label>
          {ocrText && (
            <div className="space-y-2 rounded-lg border border-stone-200 bg-white p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="ocr-extracted-text" className="text-xs font-semibold text-slate-800">
                  Words read from photo (fix any unclear spelling or digits)
                </label>
                {ocrConfidence !== null && (
                  <span className="text-[11px] text-slate-600">
                    Clarity: {Math.round(ocrConfidence * 100)}%
                  </span>
                )}
              </div>
              <textarea
                id="ocr-extracted-text"
                className="field"
                rows={4}
                value={ocrText}
                disabled={busy || photoBusy}
                onChange={event => setOcrText(event.target.value)}
              />
              <button
                type="button"
                className="button button-light min-h-[44px]"
                disabled={busy || photoBusy || !ocrText.trim()}
                onClick={applyOcrText}
              >
                Update list from edited text
              </button>
            </div>
          )}
        </div>
      )}

      {method === 'quick' && (
        <form
          role="tabpanel"
          aria-label="Type customers one by one"
          className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3"
          onSubmit={addQuickCustomer}
        >
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Copy straight from paper on your phone — no spreadsheet needed. Add as many people as you want, then save them all together.
          </p>
          <div className="grid gap-2.5 sm:grid-cols-3">
            <label className="field-wrap">
              <span className="field-label">Customer name *</span>
              <input
                className="field min-h-[44px]"
                value={quickName}
                onChange={event => setQuickName(event.target.value)}
                placeholder="e.g. Chanda Mulenga"
                disabled={busy}
              />
            </label>
            <label className="field-wrap">
              <span className="field-label">Phone number</span>
              <input
                className="field min-h-[44px]"
                type="tel"
                inputMode="tel"
                value={quickPhone}
                onChange={event => setQuickPhone(event.target.value)}
                placeholder="e.g. 0977 123 456"
                disabled={busy}
              />
            </label>
            <label className="field-wrap">
              <span className="field-label">Email (optional)</span>
              <input
                className="field min-h-[44px]"
                type="email"
                value={quickEmail}
                onChange={event => setQuickEmail(event.target.value)}
                placeholder="Optional"
                disabled={busy}
              />
            </label>
          </div>
          <button type="submit" className="button button-light min-h-[44px]" disabled={busy || !quickName.trim()}>
            <Plus size={16} aria-hidden="true" /> Add customer to list
          </button>
        </form>
      )}

      {method === 'voice' && (
        <div role="tabpanel" aria-label="Speak customer names and numbers" className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3">
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Tap Speak and read each name and phone number slowly. Say <b>“next customer”</b> between people, or put each person on a new line.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={toggleVoice}
              className={`button min-h-[48px] ${listening ? 'button-dark' : 'button-light'}`}
            >
              {listening ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
              {listening ? 'Stop listening' : 'Tap to speak customer list'}
            </button>
            {!speechSupported && (
              <span className="text-xs text-slate-600">
                Use your phone keyboard microphone inside Type on phone or WhatsApp / SMS paste if needed.
              </span>
            )}
          </div>
          {listening && (
            <p className="m-0 text-xs font-medium text-emerald-900" role="status">
              Listening… speak a name and phone number clearly.{voiceInterim ? ` "${voiceInterim}"` : ''}
            </p>
          )}
          <label className="field-wrap">
            <span className="field-label">Spoken list (editable)</span>
            <textarea
              className="field"
              rows={4}
              value={voiceTranscript}
              disabled={busy}
              onChange={event => setVoiceTranscript(event.target.value)}
              placeholder={'Chanda Mulenga 0977 123 456\nMwila Phiri 0966 555 123'}
            />
          </label>
          <button
            type="button"
            className="button button-light min-h-[44px]"
            disabled={busy || !voiceTranscript.trim()}
            onClick={applySpokenText}
          >
            Add spoken names to list
          </button>
        </div>
      )}

      {method === 'contacts' && (
        <div role="tabpanel" aria-label="Import from phone contacts" className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3">
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Bring in numbers already saved on your phone.
          </p>
          {contactPickerSupported && (
            <button
              type="button"
              className="button button-dark min-h-[48px]"
              disabled={busy}
              onClick={() => void pickPhoneContacts()}
            >
              <Contact size={17} aria-hidden="true" /> Pick contacts from this phone
            </button>
          )}
          <label className="customer-import-file min-h-[52px]">
            <Contact size={18} aria-hidden="true" />
            <span className="customer-import-file-name">
              Choose contacts shared from your phone (.vcf)
            </span>
            <input
              aria-label="Choose contacts shared from your phone"
              type="file"
              accept=".vcf,text/vcard,text/x-vcard"
              disabled={busy}
              onChange={event => {
                const file = event.target.files?.[0];
                event.currentTarget.value = '';
                void chooseContactCardFile(file);
              }}
            />
          </label>
          <p className="m-0 text-[11px] text-slate-600">
            Tip: In your Phone Contacts app or WhatsApp, tap Share contact to save a contact card file, then pick it here.
          </p>
        </div>
      )}

      {method === 'paste' && (
        <div role="tabpanel" aria-label="Paste list from WhatsApp or SMS" className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3">
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Paste messages from WhatsApp, SMS or phone notes — one customer per line with their name and phone number in any order.
          </p>
          <textarea
            className="field"
            rows={5}
            value={pasted}
            disabled={busy}
            onChange={event => setPasted(event.target.value)}
            placeholder={'Chanda Mulenga 0977 123456\nKabwe Farms, ops@kabwefarms.co.zm\n0966 555 123 - Mwila Phiri'}
            aria-label="Pasted customer list"
          />
          <button
            className="button button-light min-h-[44px]"
            type="button"
            disabled={busy || !pasted.trim()}
            onClick={usePasted}
          >
            Read this list
          </button>
        </div>
      )}

      {method === 'spreadsheet' && (
        <div role="tabpanel" aria-label="Upload a spreadsheet" className="rounded-xl border border-stone-200 bg-stone-50/70 p-3.5 space-y-3">
          <p className="m-0 text-xs text-slate-700 leading-relaxed">
            Choose the Excel file you already use. From Google Sheets, download it as Excel first.
          </p>
          <label className="customer-import-file min-h-[52px]">
            <FileSpreadsheet size={18} aria-hidden="true" />
            <span className="customer-import-file-name">
              {sourceLabel && !isSimpleIntake ? sourceLabel : 'Choose an Excel or CSV file'}
            </span>
            {sourceLabel && !isSimpleIntake && (
              <span className="customer-import-file-action" aria-hidden="true">Change file</span>
            )}
            <input
              aria-label={sourceLabel ? 'Choose a different spreadsheet file' : 'Choose a spreadsheet file'}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.csv,text/csv,.vcf,text/vcard,text/x-vcard"
              onChange={event => {
                const file = event.target.files?.[0];
                event.currentTarget.value = '';
                void chooseSpreadsheetFile(file);
              }}
              disabled={busy}
            />
          </label>
        </div>
      )}

      {headers.length > 0 && (
        <>
          {!isSimpleIntake && (
            <div className="customer-import-mapping">
              <strong>Match your columns</strong>
              <div className="customer-import-fields">
                {(['name', 'email', 'phone', 'externalRef'] as const).map(key => (
                  <label key={key}>
                    <span>
                      {key === 'externalRef'
                        ? 'Your customer number (optional)'
                        : key === 'name'
                          ? 'Customer name *'
                          : `${key[0].toUpperCase()}${key.slice(1)} (optional)`}
                    </span>
                    <select
                      disabled={locked}
                      value={mapping[key]}
                      onChange={event => {
                        setMapping(current => ({ ...current, [key]: event.target.value }));
                        setMatches(null);
                        setDecisions({});
                      }}
                    >
                      <option value="">Not used</option>
                      {headers.map(header => (
                        <option key={header} value={header}>{header}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="customer-import-preview">
            <div className="customer-import-summary">
              <strong>
                {count(rows.length, 'customer', 'customers')} ready to check
                {sourceLabel ? ` · ${sourceLabel}` : ''}
              </strong>
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>
                  {mapping.name
                    ? [
                        count(included.length, 'to save', 'to save'),
                        leftOut ? count(leftOut, 'left out', 'left out') : '',
                        possible ? count(possible, 'possible match', 'possible matches') : '',
                      ].filter(Boolean).join(' · ')
                    : 'Choose the customer name column'}
                </span>
                {!receipt && (
                  <button
                    type="button"
                    className="inline-flex min-h-[32px] items-center gap-1 rounded px-2 text-xs font-semibold text-slate-700 hover:bg-stone-100"
                    disabled={busy}
                    onClick={clear}
                  >
                    <Trash2 size={13} aria-hidden="true" /> Clear list
                  </button>
                )}
              </span>
            </div>

            {mapping.name && (
              <div className="customer-import-table" role="region" aria-label="Customer rows" tabIndex={0}>
                <div className="customer-import-row customer-import-row-head">
                  <span>Name</span>
                  <span>Email / phone</span>
                  <span>Check</span>
                </div>
                {rows.map((row, index) => (
                  fixing === index ? (
                    <form
                      className="customer-import-row-fix"
                      key={index}
                      aria-label={`Row ${index + 1}`}
                      onSubmit={event => {
                        event.preventDefault();
                        if (!problems[index]) setFixing(null);
                      }}
                    >
                      <strong>Customer {index + 1}</strong>
                      {(['name', 'phone', 'email'] as const).map(key => (
                        <label key={key}>
                          <span>{key[0].toUpperCase() + key.slice(1)}</span>
                          <input
                            className="field min-h-[44px]"
                            autoFocus={key === 'name'}
                            type={key === 'phone' ? 'tel' : key === 'email' ? 'email' : 'text'}
                            value={fixes[index]?.[key] ?? row[key]}
                            onChange={event => fix(index, key, event.target.value)}
                          />
                        </label>
                      ))}
                      {problems[index] && <small role="status">{problems[index]}</small>}
                      <div className="button-row">
                        <button className="button button-dark min-h-[44px]" type="submit" disabled={Boolean(problems[index])}>
                          Done
                        </button>
                        <button
                          className="button button-light min-h-[44px]"
                          type="button"
                          onClick={() => {
                            setFixing(null);
                            setDecisions(current => ({ ...current, [index]: 'leave' }));
                          }}
                        >
                          Leave out
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="customer-import-row" key={index}>
                      <span data-label="Customer">{row.name || 'Missing name'}</span>
                      <span data-label="Contact details">{contactOf(row) || 'No contact details'}</span>
                      <span data-label="Check">{review(row, index)}</span>
                    </div>
                  )
                ))}
              </div>
            )}
          </div>

          {!receipt && (
            <>
              {mapping.name && !included.length && (
                <small className="muted">Fix or include at least one customer to continue.</small>
              )}
              {!matches && problemCount > 0 && included.length > 0 && (
                <small className="muted">
                  {count(problemCount, 'row has', 'rows have')} a problem and will be left out unless you fix{' '}
                  {problemCount === 1 ? 'it' : 'them'}.
                </small>
              )}
              {!matches ? (
                <button
                  className="button button-dark min-h-[48px]"
                  type="button"
                  onClick={() => void checkThenSave()}
                  disabled={busy || !ready}
                >
                  {busy ? 'Saving customers…' : `Save ${count(included.length, 'customer', 'customers')}`}
                </button>
              ) : (
                <button
                  className="button button-dark min-h-[48px]"
                  type="button"
                  onClick={() => void importRows()}
                  disabled={busy || !ready}
                >
                  {busy ? 'Saving customers…' : attempted ? 'Continue saving' : `Save ${count(included.length, 'customer', 'customers')}`}{' '}
                  <CheckCircle2 size={16} />
                </button>
              )}
            </>
          )}
        </>
      )}

      {error && (
        <p className="customer-import-error" role="alert">
          <AlertCircle size={15} />
          {error}
        </p>
      )}

      {receipt && (
        <div className="customer-import-result" role="status">
          <CheckCircle2 size={17} />
          <span>
            <b>
              {receipt.allEarlier
                ? `This list was already imported${receipt.earlierRunAt ? ` on ${new Date(receipt.earlierRunAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}`
                : receipt.invalid
                  ? 'Some rows need attention'
                  : 'Customers saved'}
            </b>
            <small>
              {receipt.allEarlier
                ? 'Nothing new was saved this time.'
                : [
                    `${receipt.saved} saved`,
                    receipt.savedEarlier ? `${receipt.savedEarlier} saved earlier` : '',
                    receipt.skipped ? `${receipt.skipped} already saved, skipped` : '',
                    receipt.leftOut ? `${receipt.leftOut} left out` : '',
                    receipt.invalid ? count(receipt.invalid, 'needs attention', 'need attention') : '',
                  ].filter(Boolean).join(' · ')}
            </small>
          </span>
          {receipt.only && (
            <Link className="button button-dark" to={'/workspace/customers/' + encodeURIComponent(receipt.only.id)}>
              Open {receipt.only.name}
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              clear();
              setPasted('');
              setVoiceTranscript('');
              setOcrText('');
              setPhotoName('');
            }}
          >
            Add more customers
          </button>
        </div>
      )}
    </section>
  );
}
