import { useEffect, useId, useRef, useState } from 'react';
import { apiGet, apiPost, getActiveOrganizationId } from '@/lib/api';

type EvidenceCandidate = {
  eventId: string;
  channel: string;
  occurredAt: string;
  excerpt: string | null;
  attachedAt: string | null;
};

type AttachedEvidence = { id: string; attachedAt: string; channel: string | null; excerpt: string | null; independentlyVerified?: true };

export default function SupportEvidenceReview({ caseId, canPropose = true }: { caseId: string; canPropose?: boolean }) {
  const scope = getActiveOrganizationId();
  const pickerId = useId();
  const revision = useRef(0);
  const busy = useRef(false);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'sending' | 'queued'>('idle');
  const [candidates, setCandidates] = useState<EvidenceCandidate[]>([]);
  const [requested, setRequested] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [history, setHistory] = useState<AttachedEvidence[] | null>(null);
  const [historyOffset, setHistoryOffset] = useState<number | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const historyRevision = useRef(0);
  const path = '/capability-operations/customer-support/' + encodeURIComponent(caseId);

  useEffect(() => {
    function reset() {
      revision.current++;
      busy.current = false;
      setState('idle');
      setCandidates([]);
      setRequested(new Set());
      setSelected('');
      setError('');
      historyRevision.current++;
      setHistory(null);
      setHistoryOffset(null);
      setHistoryBusy(false);
      setHistoryError('');
    }
    reset();
    window.addEventListener('enerlectra:organization-changed', reset);
    return () => {
      window.removeEventListener('enerlectra:organization-changed', reset);
      revision.current++;
      historyRevision.current++;
    };
  }, [caseId, scope]);

  async function load() {
    if (busy.current || !scope || scope !== getActiveOrganizationId()) return;
    const active = ++revision.current;
    busy.current = true;
    setError('');
    setSelected('');
    setCandidates([]);
    setState('loading');
    try {
      const result = await apiGet<{ candidates: EvidenceCandidate[] }>(path + '/evidence-candidates');
      if (active !== revision.current || scope !== getActiveOrganizationId()) return;
      setCandidates(result.candidates);
      setState('ready');
    } catch (e) {
      if (active !== revision.current || scope !== getActiveOrganizationId()) return;
      setError(e instanceof Error ? e.message : 'Could not load connected evidence.');
      setState('idle');
    } finally {
      if (active === revision.current) busy.current = false;
    }
  }

  async function loadHistory(offset = 0) {
    if (historyBusy || !scope || scope !== getActiveOrganizationId()) return;
    const active = ++historyRevision.current;
    setHistoryBusy(true);
    setHistoryError('');
    try {
      const page = await apiGet<{attachments: AttachedEvidence[]; nextOffset: number | null}>(
        path + '/evidence-history?offset=' + offset,
      );
      if (active !== historyRevision.current || scope !== getActiveOrganizationId()) return;
      setHistory(current => offset ? [...new Map([...(current ?? []), ...page.attachments].map(item => [item.id,item])).values()] : page.attachments);
      setHistoryOffset(page.nextOffset);
    } catch (e) {
      if (active === historyRevision.current && scope === getActiveOrganizationId()) {
        setHistoryError(e instanceof Error ? e.message : 'Could not load attached evidence.');
      }
    } finally {
      if (active === historyRevision.current) setHistoryBusy(false);
    }
  }

  async function propose() {
    if (!canPropose || busy.current || requested.has(selected) || state !== 'ready' || !candidates.some(item => item.eventId === selected && !item.attachedAt)
        || !scope || scope !== getActiveOrganizationId()) return;
    const active = ++revision.current;
    busy.current = true;
    setError('');
    setState('sending');
    try {
      await apiPost<{ runId: string; duplicate: boolean }>(path + '/evidence-review', { eventId: selected });
      if (active !== revision.current || scope !== getActiveOrganizationId()) return;
      setRequested(current => new Set([...current, selected]));
      setState('queued');
    } catch (e) {
      if (active !== revision.current || scope !== getActiveOrganizationId()) return;
      setError(e instanceof Error ? e.message : 'Could not confirm the request. Retry with the same message.');
      setState('ready');
    } finally {
      if (active === revision.current) busy.current = false;
    }
  }

  return <div className="form-stack">
    {canPropose && (state === 'idle' || state === 'loading') && <button type="button" className="button button-light" disabled={state === 'loading'} onClick={() => void load()}>
      {state === 'loading' ? 'Looking for messages…' : 'Find connected evidence'}
    </button>}
    {canPropose && (state === 'ready' || state === 'sending') && (candidates.length ? <>
      <div className="field-wrap"><label className="field-label" htmlFor={pickerId}>Connected message</label>
        <select id={pickerId} className="field" value={selected} disabled={state === 'sending'} onChange={event => setSelected(event.target.value)}>
          <option value="">Choose a message</option>
          {candidates.map(item => <option key={item.eventId} value={item.eventId} disabled={!!item.attachedAt || requested.has(item.eventId)}>{item.channel} · {new Date(item.occurredAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {item.excerpt || 'No text preview'}{item.attachedAt ? ' (Attached)' : requested.has(item.eventId) ? ' (Review requested)' : ''}</option>)}
        </select>
      </div>
      <p className="muted">Ellie will prepare a proposal for this case. Another authorised person must approve it before the message is attached.</p>
      <button type="button" className="button button-dark" disabled={!selected || state === 'sending'} onClick={() => void propose()}>
        {state === 'sending' ? 'Requesting review…' : 'Ask Ellie to prepare a proposal'}
      </button>
    </> : <p role="status">No recent connected messages match this case’s verified customer.</p>)}
    {canPropose && requested.size > 0 && <p role="status">Review requested. Check organisation approvals when the proposal appears.</p>}
    {canPropose && (state === 'queued' || state === 'ready') && <button type="button" className="button button-light" onClick={() => void load()}>
      {state === 'queued' ? 'Find another message' : 'Refresh matching messages'}
    </button>}
    <button type="button" className="button button-light" disabled={historyBusy} onClick={() => void loadHistory()}>
      {historyBusy ? 'Loading attached evidence…' : state === 'queued' ? 'Check attached evidence' : 'View attached evidence'}
    </button>
    {history && (history.length ? <ul aria-label="Attached connected messages">
      {history.map(item => <li key={item.id}>{item.excerpt || item.channel || 'Source preview unavailable'} · Attached{item.independentlyVerified === true ? ' · Attachment independently verified' : ''}</li>)}
    </ul> : <p role="status">No saved evidence is visible for this case.</p>)}
    {historyOffset !== null && <button type="button" className="button button-light" disabled={historyBusy} onClick={() => void loadHistory(historyOffset)}>Show older attachments</button>}
    {historyError && <p role="alert">{historyError}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
