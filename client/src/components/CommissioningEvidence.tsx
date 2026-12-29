import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { apiGet } from '@/lib/api';

export type CommissioningAttempt = {
  id: string; test_name: string; test_code: string; result: string;
  is_required: boolean; performed_at: string; measured_value: unknown;
  acceptance_criteria: Record<string, unknown>; evidence: { reference: string }[];
};
type Result = { attempts: CommissioningAttempt[]; total: number; acceptance?: 'ALLOWED' | 'SOMEONE_ELSE' | 'OWNER' | null };

function heading(key:string){
 return key.replace(/([a-z0-9])([A-Z])/g,(_,previous,letter)=>previous+' '+letter.toLowerCase()).replaceAll('_',' ').replace(/^./,letter=>letter.toUpperCase());
}
function describeReading(value:unknown,depth=0):string{
 if(typeof value==='string'||typeof value==='number')return String(value);
 if(typeof value==='boolean')return value?'Yes':'No';
 if(!value||depth>=3)return '';
 if(Array.isArray(value))return value.map(item=>describeReading(item,depth+1)).filter(Boolean).join(', ');
 if(typeof value==='object')return Object.entries(value).map(([label,reading])=>{
  const description=describeReading(reading,depth+1);
  return description?heading(label)+': '+description:'';
 }).filter(Boolean).join(' · ');
 return '';
}

const resultWords: Record<string, string> = { PASS: 'Passed', FAIL: 'Failed', NOT_APPLICABLE: 'Not applicable' };

export default function CommissioningEvidence({ runId, onRetest, acceptanceForm }: { runId: string; onRetest?: (test: CommissioningAttempt) => void; acceptanceForm?: ReactNode }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    setError(false);
    setResult(undefined);
    apiGet<Result>(
      '/capability-operations/commissioning/' + encodeURIComponent(runId) + '/tests?page=' + page
    ).then(data => { if (current) setResult(data); })
      .catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [runId, page, retry]);

  // The newest attempt at each check says whether it still needs a retest.
  const latest = new Set<string>(), needsRetest = new Set<string>();
  if (page === 1) for (const test of result?.attempts ?? []) if (!latest.has(test.test_code)) { latest.add(test.test_code); if (test.result === 'FAIL') needsRetest.add(test.id); }

  return <><section className="panel form-stack" aria-label="Commissioning test history">
    <h4>Test results and evidence</h4>
    {error ? <div role="alert">Could not load the test results. <button type="button" onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !result ? <p role="status">Loading results…</p>
      : result.total === 0 ? <p>No tests recorded yet.</p>
      : <><ol className="form-stack">{result.attempts.map(test => {
        const failed = test.result === 'FAIL';
        const passed = test.result === 'PASS';
        const badgeClass = failed
          ? 'inline-block rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800'
          : passed
          ? 'inline-block rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800'
          : 'inline-block rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700';
        return <li key={test.id} className={failed ? 'rounded border border-red-200 bg-red-50/40 p-3' : 'rounded border border-slate-200 p-3'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <b>{test.test_name}</b>
          <span className={badgeClass}>{resultWords[test.result] ?? heading(test.result.toLowerCase())}</span>
        </div>
        <p className="muted">{test.is_required ? 'Required check' : 'Optional check'} · {new Date(test.performed_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</p>
        {test.measured_value != null && <p><b>Reading:</b> {describeReading(test.measured_value)}</p>}
        {Object.entries(test.acceptance_criteria).map(([label, value]) => <p key={label}><b>{heading(label)}:</b> {describeReading(value)}</p>)}
        <p><b>Evidence:</b> {test.evidence.map(item => item.reference).join(', ')}</p>
        {onRetest && needsRetest.has(test.id) && <div className="mt-2"><button className="button button-dark" type="button" onClick={() => onRetest(test)}>Retest {test.test_name}</button></div>}
      </li>;})}</ol>
      {result.total > 20 && <div className="button-row"><button type="button" className="button button-light" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer results</button><button type="button" className="button button-light" disabled={page * 20 >= result.total} onClick={() => setPage(page + 1)}>Older results</button></div>}</>}
  </section>
  {result?.acceptance === 'OWNER' && <p role="status">The checks passed. The business owner accepts them on this page.</p>}
  {acceptanceForm && result && (result.acceptance === 'SOMEONE_ELSE'
    ? <section className="panel form-stack" aria-label="Commissioning acceptance"><h4>You ran these checks yourself</h4><p>Normally one person runs the checks and the owner accepts them. To accept your own checks, allow it in <Link to="/workspace/settings/approvals">Settings, Approvals</Link>, then come back here.</p></section>
    : result.acceptance === 'ALLOWED' ? acceptanceForm : null)}</>;
}
