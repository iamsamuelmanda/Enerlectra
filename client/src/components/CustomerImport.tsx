import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, FileUp, Upload } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { parseCustomerCsv, customerCsvBatchId, customerCsvRowProblem } from '@/lib/customer-import-csv';
import { intakeHeaders, intakeRecords, parsePastedCustomers, parseVcard, pastedTable, type IntakeRow } from '@/lib/customer-intake';

type Row = { name: string; email: string; phone: string; externalRef: string };
type Existing = { id: string; name: string; email?: string | null; phone?: string | null };
type Match = { rowIndex: number; duplicate: null | Existing; nameMatch?: null | Existing };
type Mapping = Record<keyof Row, string>;
type Receipt = { saved: number; skipped: number; invalid: number; leftOut: number; savedEarlier: number; allEarlier: boolean; earlierRunAt: string | null };
/** What to do with one row: leave it out, skip it as an existing customer, or save it as a new one. */
type Decision = 'leave' | 'skip' | 'create';

const empty: Mapping = { name: '', email: '', phone: '', externalRef: '' };
const contactOf = (row: { email?: string | null; phone?: string | null }) => [row.email, row.phone].filter(Boolean).join(' · ');
const count = (value: number, one: string, many: string) => value + ' ' + (value === 1 ? one : many);
function suggest(headers: string[], names: string[]) {
  return headers.find(header => names.includes(header.toLowerCase().replace(/[^a-z]/g, ''))) || '';
}

export default function CustomerImport({ onImported }: { onImported: () => void }) {
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [records, setRecords] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Mapping>(empty);
  const [fixes, setFixes] = useState<Record<number, Partial<Row>>>({});
  const [fixing, setFixing] = useState<number | null>(null);
  const [decisions, setDecisions] = useState<Record<number, Decision>>({});
  /** Keyed by the row's place in the list. Null until the rows have been checked. */
  const [matches, setMatches] = useState<Record<number, Match> | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [pasted, setPasted] = useState('');

  const rows = useMemo<Row[]>(() => records.map((record, index) => {
    const value = (key: keyof Row) => fixes[index]?.[key] ?? (mapping[key] ? String(record[headers.indexOf(mapping[key])] ?? '').trim() : '');
    return { name: value('name').trim(), email: value('email').trim(), phone: value('phone').trim(), externalRef: value('externalRef').trim() };
  }), [records, headers, mapping, fixes]);
  const problems = rows.map(customerCsvRowProblem);
  const included = rows.map((_, index) => index).filter(index => !problems[index] && decisions[index] !== 'leave');
  const leftOut = rows.length - included.length;
  const problemCount = problems.filter(Boolean).length;
  const possible = matches ? Object.values(matches).filter(item => item.duplicate || item.nameMatch).length : 0;
  const ready = Boolean(mapping.name) && included.length > 0 && fixing === null;
  const locked = busy || attempted;

  const clear = () => {
    setError(''); setReceipt(null); setMatches(null); setAttempted(false); setFixes({}); setFixing(null); setDecisions({});
    setFileName(''); setHeaders([]); setRecords([]); setMapping(empty);
  };
  const useTable = (source: string, label: string) => {
    const parsed = parseCustomerCsv(source.replace(/^\uFEFF/, ''));
    if (parsed.length < 2) throw new Error('The list needs a header row and at least one customer row.');
    if (parsed.length - 1 > 250) throw new Error('Import up to 250 customers at a time. Split the list into smaller parts.');
    const nextHeaders = parsed[0].map(value => value.trim());
    if (nextHeaders.some(value => !value) || new Set(nextHeaders.map(value => value.toLowerCase())).size !== nextHeaders.length) throw new Error('Every column needs its own heading.');
    setFileName(label); setHeaders(nextHeaders); setRecords(parsed.slice(1));
    setMapping({
      name: suggest(nextHeaders, ['name', 'fullname', 'customer', 'client', 'customername', 'clientname', 'businessname', 'companyname']),
      email: suggest(nextHeaders, ['email', 'emailaddress']),
      phone: suggest(nextHeaders, ['phone', 'phonenumber', 'mobile', 'mobilephone', 'mobilenumber', 'cell', 'telephone', 'tel']),
      externalRef: suggest(nextHeaders, ['externalref', 'customerid', 'reference', 'accountnumber']),
    });
  };
  // Phone contacts and pasted lists become the same three columns as a CSV import.
  const useIntakeRows = (intake: IntakeRow[], label: string) => {
    if (!intake.length) throw new Error('No names or phone numbers were found.');
    if (intake.length > 250) throw new Error('Import up to 250 customers at a time. Split the list into smaller parts.');
    setFileName(label); setHeaders(intakeHeaders); setRecords(intakeRecords(intake));
    setMapping({ name: 'Name', email: 'Email', phone: 'Phone', externalRef: '' });
  };
  const chooseFile = async (file?: File) => {
    if (!file) return;
    clear(); setBusy(true);
    try {
      const text = await file.text();
      if (/\.vcf$/i.test(file.name) || /vcard/i.test(file.type)) useIntakeRows(parseVcard(text), file.name);
      else useTable(text, file.name);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read this file.'); }
    finally { setBusy(false); }
  };
  const usePasted = () => {
    clear();
    try {
      const table = pastedTable(pasted);
      if (table) useTable(table.source, 'Pasted table');
      else useIntakeRows(parsePastedCustomers(pasted), 'Pasted list');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read this list.'); }
  };
  const fix = (index: number, key: keyof Row, value: string) => {
    setFixes(current => ({ ...current, [index]: { ...current[index], [key]: value } })); setMatches(null);
  };

  const previewImport = async () => {
    if (!ready) return;
    setBusy(true); setError('');
    try {
      const result = await apiPost<{ rows: Match[] }>('/resources/customers/import/preview', { rows: included.map(index => rows[index]) });
      const checked: Record<number, Match> = {}, next = { ...decisions };
      for (const item of result.rows || []) {
        const index = included[item.rowIndex];
        if (index === undefined) continue;
        checked[index] = item;
        if (item.duplicate) next[index] = 'skip';
        // The same name with no phone or email to tell them apart is left out unless someone says otherwise.
        else if (item.nameMatch) next[index] = contactOf(rows[index]) || rows[index].externalRef ? 'create' : 'leave';
        else delete next[index];
      }
      setMatches(checked); setDecisions(next);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not check this list. Try again.'); }
    finally { setBusy(false); }
  };

  const importRows = async () => {
    if (!matches || !included.length) return;
    setBusy(true); setError(''); setAttempted(true);
    try {
      const sent = included.map(index => rows[index]);
      const result = await apiPost<{ imported: number; skipped: number; invalid: number; savedEarlier?: number; checkedEarlier?: number; earlierRunAt?: string | null }>('/resources/customers/import', {
        batchId: await customerCsvBatchId(sent),
        rows: sent.map((row, position) => ({ ...row, duplicateMode: decisions[included[position]] === 'create' ? 'create' : 'skip' })),
      });
      const savedEarlier = result.savedEarlier ?? 0;
      setReceipt({ saved: result.imported - savedEarlier, skipped: result.skipped, invalid: result.invalid, leftOut, savedEarlier,
        allEarlier: (result.checkedEarlier ?? 0) === sent.length, earlierRunAt: result.earlierRunAt ?? null });
      onImported();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The import stopped. Continue it to save the rest; saved rows are not added twice.'); }
    finally { setBusy(false); }
  };

  const review = (row: Row, index: number) => {
    const problem = problems[index], match = matches?.[index], existing = match?.duplicate ?? match?.nameMatch;
    if (receipt) return problem || decisions[index] === 'leave' ? 'Left out' : 'Included';
    if (problem) return <><small>{problem}</small><small>This row is left out until it is fixed.</small><button className="button button-light" type="button" disabled={locked} aria-label={'Fix row ' + (index + 1)} onClick={() => setFixing(index)}>Fix row</button></>;
    const choices: Array<[Decision, string]> = match?.duplicate ? [['skip', 'Skip, already saved'], ['create', 'Save as a new customer']]
      : [['create', 'Save as a new customer'], ['leave', 'Leave out']];
    if (existing) return <><small>{match?.duplicate ? (existing.id.startsWith('file-row-') ? 'Same phone, email or reference in this list: ' : 'Already a customer: ') : 'A customer already has this name: '}{existing.name}{contactOf(existing) && ' (' + contactOf(existing) + ')'}</small>
      <select disabled={locked} aria-label={'Decision for ' + row.name} value={decisions[index] ?? choices[0][0]} onChange={event => setDecisions(current => ({ ...current, [index]: event.target.value as Decision }))}>{choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></>;
    const left = decisions[index] === 'leave';
    return <><small>{left ? 'Left out' : match ? 'New customer' : 'Not checked yet'}</small>{!left && !contactOf(row) && <small>No phone or email. Check the name.</small>}
      <span className="customer-import-row-actions"><button type="button" disabled={locked} aria-label={'Edit row ' + (index + 1)} onClick={() => setFixing(index)}>Edit</button>
        <button type="button" disabled={locked} aria-label={(left ? 'Include row ' : 'Leave out row ') + (index + 1)} onClick={() => { setDecisions(current => { const next = { ...current }; if (left) delete next[index]; else next[index] = 'leave'; return next; }); if (left) setMatches(null); }}>{left ? 'Include' : 'Leave out'}</button></span></>;
  };

  return <section className="customer-import">
    <div className="customer-import-head"><div><h2 tabIndex={-1}>Add many customers at once</h2><p>Choose a spreadsheet saved as CSV, contacts shared from your phone (.vcf), or paste a list. You check every row before anything is saved.</p></div><FileUp size={22}/></div>
    <label className="customer-import-file"><Upload size={17}/><span className="customer-import-file-name">{fileName || 'Choose a CSV or phone contacts (.vcf) file'}</span>{fileName&&<span className="customer-import-file-action" aria-hidden="true">Change file</span>}<input aria-label={fileName?'Choose a different CSV file':'Choose a CSV file'} type="file" accept=".csv,text/csv,.vcf,text/vcard,text/x-vcard" onChange={event => { const file = event.target.files?.[0]; event.currentTarget.value = ''; void chooseFile(file); }} disabled={busy}/></label>
    <details className="customer-import-paste"><summary>Or paste a list</summary>
      <p className="muted">Paste rows copied from a spreadsheet with their headings, or one customer per line: a name and a phone number or email, in any order. A list from WhatsApp, an SMS or your notes works.</p>
      <textarea className="field" rows={6} value={pasted} disabled={busy} onChange={event => setPasted(event.target.value)} placeholder={'Chanda Mulenga 0977 123456\nKabwe Farms, ops@kabwefarms.co.zm\n0966 555 123 - Mwila Phiri'} aria-label="Pasted customer list"/>
      <button className="button button-light" type="button" disabled={busy || !pasted.trim()} onClick={usePasted}>Use this list</button>
    </details>
    {headers.length > 0 && <>
      <div className="customer-import-mapping"><strong>Match your columns</strong><div className="customer-import-fields">
        {(['name', 'email', 'phone', 'externalRef'] as const).map(key => <label key={key}><span>{key === 'externalRef' ? 'Your customer number (optional)' : key === 'name' ? 'Customer name *' : key[0].toUpperCase() + key.slice(1) + ' (optional)'}</span><select disabled={locked} value={mapping[key]} onChange={event => { setMapping(current => ({ ...current, [key]: event.target.value })); setMatches(null); setDecisions({}); }}><option value="">Not used</option>{headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}
      </div></div>
      <div className="customer-import-preview"><div className="customer-import-summary"><strong>{count(rows.length, 'row', 'rows')}</strong><span>{mapping.name ? [count(included.length, 'to import', 'to import'), leftOut ? count(leftOut, 'left out', 'left out') : '', possible ? count(possible, 'possible match', 'possible matches') : ''].filter(Boolean).join(' · ') : 'Choose the customer name column'}</span></div>
        {mapping.name && <div className="customer-import-table" role="region" aria-label="Customer rows" tabIndex={0}><div className="customer-import-row customer-import-row-head"><span>Name</span><span>Email / phone</span><span>Check</span></div>
          {rows.map((row, index) => fixing === index
            ? <form className="customer-import-row-fix" key={index} aria-label={'Row ' + (index + 1)} onSubmit={event => { event.preventDefault(); if (!problems[index]) setFixing(null); }}>
              <strong>Row {index + 1}</strong>
              {(['name', 'phone', 'email'] as const).map(key => <label key={key}><span>{key[0].toUpperCase() + key.slice(1)}</span><input className="field" autoFocus={key === 'name'} value={fixes[index]?.[key] ?? row[key]} onChange={event => fix(index, key, event.target.value)}/></label>)}
              {problems[index] && <small role="status">{problems[index]}</small>}
              <div className="button-row"><button className="button button-dark" type="submit" disabled={Boolean(problems[index])}>Done</button><button className="button button-light" type="button" onClick={() => { setFixing(null); setDecisions(current => ({ ...current, [index]: 'leave' })); }}>Leave out</button></div>
            </form>
            : <div className="customer-import-row" key={index}><span data-label="Customer">{row.name || 'Missing name'}</span><span data-label="Contact details">{contactOf(row) || 'No contact details'}</span><span data-label="Check">{review(row, index)}</span></div>)}
        </div>}
      </div>
      {!receipt && <>
        {mapping.name && !included.length && <small className="muted">Fix or include at least one row to continue.</small>}
        {!matches && problemCount > 0 && included.length > 0 && <small className="muted">{count(problemCount, 'row has', 'rows have')} a problem and will be left out unless you fix {problemCount === 1 ? 'it' : 'them'}.</small>}
        {!matches ? <button className="button button-light" type="button" onClick={() => void previewImport()} disabled={busy || !ready}>{busy ? 'Checking records…' : 'Preview import'}</button>
          : <button className="button button-dark" type="button" onClick={() => void importRows()} disabled={busy || !ready}>{busy ? 'Importing…' : attempted ? 'Continue import' : 'Import customers'} <CheckCircle2 size={15}/></button>}
      </>}
    </>}
    {error && <p className="customer-import-error" role="alert"><AlertCircle size={15}/>{error}</p>}
    {receipt && <div className="customer-import-result" role="status"><CheckCircle2 size={17}/><span>
      <b>{receipt.allEarlier ? 'This list was already imported' + (receipt.earlierRunAt ? ' on ' + new Date(receipt.earlierRunAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '') : receipt.invalid ? 'Some rows need attention' : 'Import completed'}</b>
      <small>{receipt.allEarlier ? 'Nothing new was saved this time.' : [receipt.saved + ' saved', receipt.savedEarlier ? receipt.savedEarlier + ' saved earlier' : '', receipt.skipped ? receipt.skipped + ' already saved, skipped' : '', receipt.leftOut ? receipt.leftOut + ' left out' : '', receipt.invalid ? count(receipt.invalid, 'needs attention', 'need attention') : ''].filter(Boolean).join(' · ')}</small>
    </span><button type="button" onClick={() => { clear(); setPasted(''); }}>Import another list</button></div>}
  </section>;
}
