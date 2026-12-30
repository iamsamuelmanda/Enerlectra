import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { listSettlementImports, importSettlementCsv, type SettlementImportHistory, type SettlementImportResult } from '@/lib/settlement-import';
import { readStatement, statementHeadings, type Statement } from '@/lib/settlement-import-csv';
import { openSpreadsheet } from '@/lib/open-spreadsheet';
import { plainMoney } from '@/lib/calendar-days';

type Props = { canWrite: boolean; onImported: () => Promise<void> };

export default function SettlementStatementImport({ canWrite, onImported }: Props) {
  const [fileName, setFileName] = useState('');
  const [statement, setStatement] = useState<Statement | null>(null);
  const [importedRows, setImportedRows] = useState<number[]>([]);
  const rows = statement?.rows ?? [];
  const [currency, setCurrency] = useState('ZMW');
  const [file, setFile] = useState<File | null>(null);
  const [history, setHistory] = useState<SettlementImportHistory[]>([]);
  const [result, setResult] = useState<SettlementImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHistory = async () => {
    try { setHistory((await listSettlementImports()).imports); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not load import history.'); }
  };
  useEffect(() => { void loadHistory(); }, []);
  const chooseFile = async (chosen: File | null, inCurrency = currency) => {
    setResult(null); setStatement(null); setFileName(''); setFile(chosen);
    if (!chosen) return;
    const file = chosen;
    try {
      const { source, rowNumbers } = await openSpreadsheet(file, statementHeadings);
      setStatement(readStatement(source, inCurrency, rowNumbers));
      setFileName(file.name.split(/[\\/]/).pop()?.slice(0, 120) || 'Statement.csv');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not read this statement.'); }
  };
  const submit = async () => {
    if (!canWrite || !fileName || rows.length === 0) return;
    setBusy(true);
    try {
      const saved = await importSettlementCsv(fileName, rows);
      setImportedRows(statement?.rowNumbers ?? []); setResult(saved); setStatement(null); setFile(null);
      toast.success('Statement imported. Review the results below.');
      await Promise.all([loadHistory(), onImported()]);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not import the statement.'); }
    finally { setBusy(false); }
  };
  const leftOut = !statement ? [] : [
    statement.moneyOut && statement.moneyOut + ' money out',
    statement.notCompleted && statement.notCompleted + ' not completed',
    statement.noReference && statement.noReference + ' with no reference',
  ].filter(Boolean);
  return <section className="panel form-stack" aria-label="Import settlement statement">
    <div><h3>Import a settlement statement</h3><p className="muted">Choose the Excel or CSV statement you download from your bank or mobile money account. A payment you already have is matched to its line. Any other payment received becomes a new payment check. This upload does not collect money or change a customer’s token.</p></div>
    {canWrite && <div className="two-fields">
      <label className="field-wrap"><span className="field-label">Statement (Excel or CSV)</span><input key={result?.batchId ?? 'new'} className="field" type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => void chooseFile(event.target.files?.[0] ?? null)}/></label>
      <label className="field-wrap"><span className="field-label">Currency, if the statement doesn’t say</span><select className="field" value={currency} onChange={event => { setCurrency(event.target.value); if (file) void chooseFile(file, event.target.value); }}><option value="ZMW">ZMW</option><option value="USD">USD</option></select></label>
    </div>}
    {rows.length > 0 && <div className="form-stack"><p>{fileName} · {rows.length} {rows.length === 1 ? 'payment' : 'payments'} ready</p>{leftOut.length > 0 && <p className="muted">Left out: {leftOut.join(', ')}.</p>}<div className="table-scroll"><table><thead><tr><th>Reference</th><th>Amount</th><th>Details</th></tr></thead><tbody>{rows.slice(0, 5).map((row, index) => <tr key={index}><td>{row.providerTransactionReference}</td><td>{row.currency} {plainMoney(Number(row.transactionAmount))}</td><td>{row.transactionStatus === 'REVERSED' ? 'Reversed' : row.title || 'None given'}{row.feeAmount ? ' · fee ' + plainMoney(Number(row.feeAmount)) : ''}</td></tr>)}</tbody></table></div>{rows.length > 5 && <small className="muted">Showing the first five rows.</small>}<button className="button button-dark" type="button" disabled={busy || !canWrite} onClick={() => void submit()}>{busy ? 'Importing…' : 'Import statement'}</button></div>}
    {!canWrite && <p className="muted">You can view import history. Ask an organisation manager to import a statement.</p>}
    {result && <div role="status" className="notice"><b>Import complete</b><p>{result.imported} added · {result.skipped} {result.skipped === 1 ? 'duplicate row' : 'duplicate rows'} skipped · {result.verified} matched to payments you already have · {result.reversed} {result.reversed === 1 ? 'reversal' : 'reversals'} · {result.failed + result.review} {result.failed + result.review === 1 ? 'row needs' : 'rows need'} attention</p>{result.rows.filter(row => row.status !== 'imported').slice(0, 10).map(row => <small key={row.row}>Row {importedRows[row.row - 2] ?? row.row}: {row.message}</small>)}</div>}
    <div><h4>Recent imports</h4>{history.length === 0 ? <p className="muted">No statements imported yet.</p> : <ul>{history.map(item => <li key={item.batchId}>{item.fileName} · {item.recordCount} {item.recordCount === 1 ? 'check' : 'checks'} · {new Date(item.importedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</li>)}</ul>}</div>
  </section>;
}
