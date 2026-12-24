import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api';

type Attempt = {
  id: string; test_name: string; test_code: string; result: string;
  is_required: boolean; performed_at: string; measured_value: unknown;
  acceptance_criteria: Record<string, unknown>; evidence: { reference: string }[];
};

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

export default function CommissioningEvidence({ runId }: { runId: string }) {
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ attempts: Attempt[]; total: number }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let current = true;
    setError(false);
    setResult(undefined);
    apiGet<{ attempts: Attempt[]; total: number }>(
      '/capability-operations/commissioning/' + encodeURIComponent(runId) + '/tests?page=' + page
    ).then(data => { if (current) setResult(data); })
      .catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [runId, page, retry]);

  return <section className="panel form-stack" aria-label="Commissioning test history">
    <h4>Test results and evidence</h4>
    {error ? <div role="alert">Could not load the test results. <button type="button" onClick={() => setRetry(retry + 1)}>Try again</button></div>
      : !result ? <p role="status">Loading results…</p>
      : result.total === 0 ? <p>No tests recorded yet.</p>
      : <><ol>{result.attempts.map(test => <li key={test.id}>
        <b>{test.test_name} ({test.test_code})</b>
        <p>{test.result.replaceAll('_', ' ')} · {test.is_required ? 'Required' : 'Optional'} · {new Date(test.performed_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</p>
        {test.measured_value != null && <p>Measurement: {describeReading(test.measured_value)}</p>}
        {Object.entries(test.acceptance_criteria).map(([label, value]) => <p key={label}>{heading(label)}: {describeReading(value)}</p>)}
        <p>Evidence: {test.evidence.map(item => item.reference).join(', ')}</p>
      </li>)}</ol>
      {result.total > 20 && <div className="button-row"><button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer results</button><button type="button" disabled={page * 20 >= result.total} onClick={() => setPage(page + 1)}>Older results</button></div>}</>}
  </section>;
}
