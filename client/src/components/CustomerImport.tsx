import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, FileUp, Upload } from 'lucide-react';
import { apiPost } from '@/lib/api';
import { parseCustomerCsv, customerCsvBatchId, customerCsvRowProblem } from '@/lib/customer-import-csv';
import { intakeHeaders, intakeRecords, parsePastedCustomers, parseVcard, type IntakeRow } from '@/lib/customer-intake';

type Row = { name: string; email?: string; phone?: string; externalRef?: string };
type Match = { rowIndex: number; duplicate: null | { id: string; name: string; email?: string | null; phone?: string | null } };
type Mapping = { name: string; email: string; phone: string; externalRef: string };

function suggest(headers: string[], names: string[]) {
  return headers.find(header => names.includes(header.toLowerCase().replace(/[^a-z]/g, ''))) || '';
}

export default function CustomerImport({ onImported }: { onImported: () => void }) {
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [records, setRecords] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Mapping>({ name: '', email: '', phone: '', externalRef: '' });
  const [matches, setMatches] = useState<Match[]>([]);
  const [duplicateModes, setDuplicateModes] = useState<Record<number, 'skip' | 'create'>>({});
  const [batchId, setBatchId] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState<{ imported: number; skipped: number; invalid: number } | null>(null);
  const [pasted, setPasted] = useState('');

  const rows = useMemo<Row[]>(() => records.map(record => ({
    name: mapping.name ? String(record[headers.indexOf(mapping.name)] ?? '').trim() : '',
    email: mapping.email ? String(record[headers.indexOf(mapping.email)] ?? '').trim() : '',
    phone: mapping.phone ? String(record[headers.indexOf(mapping.phone)] ?? '').trim() : '',
    externalRef: mapping.externalRef ? String(record[headers.indexOf(mapping.externalRef)] ?? '').trim() : '',
  })), [records, headers, mapping]);
  const duplicateCount = matches.filter(item => item.duplicate).length;
  const rowProblem = rows.map(customerCsvRowProblem).find(Boolean);
  const ready = Boolean(mapping.name) && rows.length > 0 && !rowProblem;

  const chooseFile = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError(''); setSummary(null); setMatches([]); setBatchId(''); setAttempted(false);
    setFileName(''); setHeaders([]); setRecords([]);
    try {
      if (/\.vcf$/i.test(file.name) || /vcard/i.test(file.type)) { useIntakeRows(parseVcard(await file.text()), file.name); return; }
      const parsed = parseCustomerCsv((await file.text()).replace(/^\uFEFF/, ''));
      if (parsed.length < 2) throw new Error('The CSV needs a header row and at least one customer row.');
      if (parsed.length - 1 > 250) throw new Error('Import up to 250 customers per batch. Split larger files into separate batches.');
      const nextHeaders = parsed[0].map(value => value.trim());
      if (nextHeaders.some(value => !value) || new Set(nextHeaders.map(value => value.toLowerCase())).size !== nextHeaders.length) throw new Error('Column headers must be non-empty and unique.');
      setFileName(file.name); setHeaders(nextHeaders); setRecords(parsed.slice(1));
      setMapping({
        name: suggest(nextHeaders, ['name', 'customername', 'businessname', 'companyname']),
        email: suggest(nextHeaders, ['email', 'emailaddress']),
        phone: suggest(nextHeaders, ['phone', 'phonenumber', 'mobile', 'mobilephone']),
        externalRef: suggest(nextHeaders, ['externalref', 'customerid', 'reference', 'accountnumber']),
      });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read this CSV file.'); }
    finally { setBusy(false); }
  };

  // Phone contacts and pasted lists become the same three columns as a CSV import.
  function useIntakeRows(intake: IntakeRow[], label: string) {
    if (!intake.length) throw new Error('No names or phone numbers were found.');
    if (intake.length > 250) throw new Error('Import up to 250 customers at a time. Split the list into smaller parts.');
    setFileName(label); setHeaders(intakeHeaders); setRecords(intakeRecords(intake));
    setMapping({ name: 'Name', email: 'Email', phone: 'Phone', externalRef: '' });
  }
  const usePasted = () => {
    setError(''); setSummary(null); setMatches([]); setBatchId(''); setAttempted(false);
    try { useIntakeRows(parsePastedCustomers(pasted), 'Pasted list'); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read this list.'); }
  };

  const previewImport = async () => {
    if (!ready) { setError('Map a customer-name column, provide every name and check any email or phone values.'); return; }
    setBusy(true); setError('');
    try {
      const result = await apiPost<{ rows: Match[] }>('/resources/customers/import/preview', { rows });
      setMatches(result.rows || []);
      setDuplicateModes(Object.fromEntries((result.rows || []).filter(item => item.duplicate).map(item => [item.rowIndex, 'skip'])) as Record<number, 'skip' | 'create'>);
      setBatchId(await customerCsvBatchId(rows));
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not preview this import.'); }
    finally { setBusy(false); }
  };

  const importRows = async () => {
    if (!matches.length || !batchId) return;
    setBusy(true); setError(''); setAttempted(true);
    try {
      const result = await apiPost<{ imported: number; skipped: number; invalid: number }>('/resources/customers/import', {
        batchId, rows: rows.map((row, index) => ({ ...row, duplicateMode: duplicateModes[index] || 'skip' })),
      });
      setSummary({ imported: result.imported, skipped: result.skipped, invalid: result.invalid });
      onImported();
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Import paused. Retry this file to continue safely.'); }
    finally { setBusy(false); }
  };

  return <section className="customer-import">
    <div className="customer-import-head"><div><span className="eyebrow">GUIDED INTAKE</span><h2 tabIndex={-1}>Add many customers at once</h2><p>Choose a spreadsheet saved as CSV, contacts shared from your phone (.vcf), or paste a list. You review possible duplicates before anything is saved.</p></div><FileUp size={22}/></div>
    <label className="customer-import-file"><Upload size={17}/><span className="customer-import-file-name">{fileName || 'Choose a CSV or phone contacts (.vcf) file'}</span>{fileName&&<span className="customer-import-file-action" aria-hidden="true">Change file</span>}<input aria-label={fileName?'Choose a different CSV file':'Choose a CSV file'} type="file" accept=".csv,text/csv,.vcf,text/vcard,text/x-vcard" onChange={event => { const file = event.target.files?.[0]; event.currentTarget.value = ''; void chooseFile(file); }} disabled={busy}/></label>
    <details className="customer-import-paste"><summary>Or paste a list</summary>
      <p className="muted">One customer per line: a name and a phone number or email, in any order. A list copied from WhatsApp, an SMS or your notes works. On a phone, share contacts as a .vcf file and choose it above.</p>
      <textarea className="field" rows={6} value={pasted} disabled={busy} onChange={event => setPasted(event.target.value)} placeholder={'Chanda Mulenga 0977 123456\nKabwe Farms, ops@kabwefarms.co.zm\n0966 555 123 - Mwila Phiri'} aria-label="Pasted customer list"/>
      <button className="button button-light" type="button" disabled={busy || !pasted.trim()} onClick={usePasted}>Use this list</button>
    </details>
    {headers.length > 0 && <>
      <div className="customer-import-mapping"><strong>Match your columns</strong><div className="customer-import-fields">
        {(['name', 'email', 'phone', 'externalRef'] as const).map(key => <label key={key}><span>{key === 'externalRef' ? 'External reference' : key === 'name' ? 'Customer name *' : key[0].toUpperCase() + key.slice(1) + ' (optional)'}</span><select disabled={busy} value={mapping[key]} onChange={event => { setMapping(current => ({ ...current, [key]: event.target.value })); setMatches([]); setBatchId(''); setAttempted(false); setSummary(null); }}><option value="">Not mapped</option>{headers.map(header => <option key={header} value={header}>{header}</option>)}</select></label>)}
      </div></div>
      <div className="customer-import-preview"><div className="customer-import-summary"><strong>{rows.length} rows detected</strong><span>{matches.length ? duplicateCount + (duplicateCount === 1 ? ' possible duplicate' : ' possible duplicates') : 'Preview required before import'}</span></div>
        <div className="customer-import-table" role="region" aria-label="Customer rows" tabIndex={0}><div className="customer-import-row customer-import-row-head"><span>Name</span><span>Email / phone</span><span>Duplicate review</span></div>
          {rows.map((row, index) => {
            const duplicate = matches.find(item => item.rowIndex === index)?.duplicate;
            return <div className="customer-import-row" key={index}><span data-label="Customer">{row.name || 'Missing name'}</span><span data-label="Contact details">{[row.email,row.phone].filter(Boolean).join(' · ') || 'No contact details'}</span><span data-label="Duplicate review">{duplicate ? <><small>{duplicate.id.startsWith('file-row-')?'Match in this file: ':'Existing customer: '}{duplicate.name}</small><select disabled={busy} aria-label={'Duplicate decision for ' + row.name} value={duplicateModes[index] || 'skip'} onChange={event => setDuplicateModes(current => ({ ...current, [index]: event.target.value as 'skip' | 'create' }))}><option value="skip">Skip duplicate</option><option value="create">Import as new</option></select></> : matches.length ? 'New record' : 'Pending review'}</span></div>;
          })}
        </div><small className="muted">Review all {rows.length} rows before importing. Enerlectra checks each row when you save.</small>
      </div>
      {!ready && <small className="muted">{rowProblem || 'Choose the customer-name column before preview.'}</small>}{!matches.length ? <button className="button button-light" type="button" onClick={() => void previewImport()} disabled={busy || !ready}>{busy ? 'Checking records…' : 'Preview import'}</button> : <button className="button button-dark" type="button" onClick={() => void importRows()} disabled={busy}>{busy ? 'Importing…' : attempted ? 'Resume import' : 'Import customers'} <CheckCircle2 size={15}/></button>}
    </>}
    {error && <p className="customer-import-error" role="alert"><AlertCircle size={15}/>{error}</p>}
    {summary && <div className="customer-import-result" role="status"><CheckCircle2 size={17}/><span><b>{summary.invalid ? 'Some rows need attention' : 'Import completed'}</b><small>{summary.imported} saved · {summary.skipped} {summary.skipped === 1 ? 'matching row skipped' : 'matching rows skipped'} · {summary.invalid} {summary.invalid === 1 ? 'row needs attention' : 'rows need attention'}</small></span><button type="button" onClick={() => { setFileName(''); setHeaders([]); setRecords([]); setMatches([]); setBatchId(''); setSummary(null); setAttempted(false); }}>Import another file</button></div>}
  </section>;
}
