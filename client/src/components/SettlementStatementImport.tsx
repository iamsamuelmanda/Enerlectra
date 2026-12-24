import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { listSettlementImports, importSettlementCsv, type SettlementImportHistory, type SettlementImportResult } from '@/lib/settlement-import';
import { parseSettlementImportCsv, type SettlementImportRow } from '@/lib/settlement-import-csv';

type Props = { canWrite: boolean; onImported: () => Promise<void> };

export default function SettlementStatementImport({ canWrite, onImported }: Props) {
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<SettlementImportRow[]>([]);
  const [history, setHistory] = useState<SettlementImportHistory[]>([]);
  const [result, setResult] = useState<SettlementImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const loadHistory = async () => {
    try { setHistory((await listSettlementImports()).imports); }
    catch (error) { toast.error(error instanceof Error ? error.message : 'Could not load import history.'); }
  };
  useEffect(() => { void loadHistory(); }, []);
  const chooseFile = async (file?: File) => {
    setResult(null); setRows([]); setFileName('');
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error('Choose a statement smaller than 2 MB.'); return; }
    try {
      const content = await file.text();
      const parsed = parseSettlementImportCsv(content);
      setRows(parsed);
      setFileName(file.name.split(/[\\/]/).pop()?.slice(0, 120) || 'Statement.csv');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not read this statement.'); }
  };
  const submit = async () => {
    if (!canWrite || !fileName || rows.length === 0) return;
    setBusy(true);
    try {
      const saved = await importSettlementCsv(fileName, rows);
      setResult(saved);
      toast.success('Statement imported. Review the results below.');
      await Promise.all([loadHistory(), onImported()]);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not import the statement.'); }
    finally { setBusy(false); }
  };
  return <section className="panel form-stack" aria-label="Import settlement statement">
    <div><h3>Import a settlement statement</h3><p className="muted">Bring in a CSV file from your bank or payment service. Each valid row becomes a payment check for your team to review. Rows with a merchant account and transaction status can verify an exact existing payment. This upload does not collect money or change a customer’s token.</p></div>
    {canWrite && <label className="field-wrap"><span className="field-label">CSV statement</span><input className="field" type="file" accept=".csv,text/csv" onChange={event => void chooseFile(event.target.files?.[0])}/></label>}
    {rows.length > 0 && <div className="form-stack"><p>{fileName} · {rows.length} rows ready</p><p className="muted">Required columns: provider_transaction_reference, transaction_amount, currency. Optional: provider_key, settlement_reference, settlement_amount, title. To match a staff payment include provider_key, merchant_reference and transaction_status.</p><div className="table-scroll"><table><thead><tr><th>Transaction</th><th>Amount</th><th>Currency</th><th>Merchant account</th><th>Status</th><th>Settlement</th></tr></thead><tbody>{rows.slice(0, 5).map((row, index) => <tr key={index}><td>{row.providerTransactionReference}</td><td>{row.transactionAmount}</td><td>{row.currency}</td><td>{row.merchantReference || 'Not provided'}</td><td>{row.transactionStatus || 'Check only'}</td><td>{row.settlementReference || 'Not provided'}</td></tr>)}</tbody></table></div>{rows.length > 5 && <small className="muted">Showing the first five rows.</small>}<button className="button button-dark" type="button" disabled={busy || !canWrite} onClick={() => void submit()}>{busy ? 'Importing…' : 'Import statement'}</button></div>}
    {!canWrite && <p className="muted">You can view import history. Ask an organisation manager to import a statement.</p>}
    {result && <div role="status" className="notice"><b>Import complete</b><p>{result.imported} added · {result.skipped} duplicate rows skipped · {result.verified} verified · {result.reversed} reversals · {result.failed + result.review} rows need attention</p>{result.rows.filter(row => row.status !== 'imported').slice(0, 10).map(row => <small key={row.row}>Row {row.row}: {row.message}</small>)}</div>}
    <div><h4>Recent imports</h4>{history.length === 0 ? <p className="muted">No statements imported yet.</p> : <ul>{history.map(item => <li key={item.batchId}>{item.fileName} · {item.recordCount} checks · {new Date(item.importedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</li>)}</ul>}</div>
  </section>;
}
