import { useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { arrangeWorkFieldVisit, listAssignableMembers, type AssignableMember, type WorkCentreItem } from '@/lib/operational-api';

const visitLabel: Record<string, string> = {
  OPEN: 'Booked, not yet dispatched', DISPATCHED: 'Sent to the technician', ACCEPTED: 'Accepted by the technician',
  EN_ROUTE: 'Technician on the way', ON_SITE: 'Technician on site', IN_PROGRESS: 'Work under way',
  COMPLETED: 'Visit completed', FAILED: 'Visit did not finish', CANCELLED: 'Visit cancelled',
};
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const clean = (message: string) => message.replace(/\s+\([A-Z][A-Z0-9_]+\)$/, '');

/** Send a site job to a technician as a field visit, and show the visit's progress. */
export default function WorkFieldVisit({ work, canDispatch, fieldServiceEnabled, onChanged }: {
  work: WorkCentreItem & { site_id?: string | null }; canDispatch: boolean; fieldServiceEnabled: boolean; onChanged: () => void;
}) {
  const visit = work.fieldVisit ?? null;
  const open = visit && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(visit.status);
  const closed = ['COMPLETED', 'CANCELLED'].includes(work.status);
  const [members, setMembers] = useState<AssignableMember[]>([]);
  const [teamFailed, setTeamFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const start = work.due_at ? new Date(work.due_at) : new Date(Date.now() + 86400000);
  const [draft, setDraft] = useState({ assignedTo: '', start: localInput(start), end: localInput(new Date(start.getTime() + 2 * 3600000)), purpose: work.title });
  useEffect(() => {
    if (!form) return;
    let current = true;
    setTeamFailed(false);
    setMembers([]);
    listAssignableMembers().then(result => { if (current) setMembers(result.members); })
      .catch(() => { if (current) setTeamFailed(true); });
    return () => { current = false; };
  }, [form, retry, work.id]);
  if (!fieldServiceEnabled || (!work.site && !visit)) return null;
  const ready = members.some(member => member.actorId === draft.assignedTo) && draft.purpose.trim() && draft.start && draft.end && Date.parse(draft.end) > Date.parse(draft.start);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      await arrangeWorkFieldVisit(work.id, { id: crypto.randomUUID(), purpose: draft.purpose.trim(), assignedTo: draft.assignedTo,
        scheduledStart: new Date(draft.start).toISOString(), scheduledEnd: new Date(draft.end).toISOString() });
      toast.success('Technician booked. Dispatch the job from Service & repair jobs when it is ready to go.');
      setForm(false); onChanged();
    } catch (error) { toast.error(error instanceof Error ? clean(error.message) : 'Could not send a technician'); }
    finally { setBusy(false); }
  };
  return <section className="form-stack" aria-label="Service & repair job" style={{margin:"18px 0",paddingTop:16,borderTop:"1px solid var(--line)"}}>
    <div className="eyebrow">SERVICE & REPAIR JOB</div>
    {visit && <p><b>{visitLabel[visit.status] ?? visit.status}</b>{visit.scheduled_start ? ' · ' + new Date(visit.scheduled_start).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : ''}</p>}
    {visit && <a className="button button-light" href={'/workspace/capabilities/FIELD_SERVICE?recordId=' + encodeURIComponent(visit.id)}>Open the service job</a>}
    {open && <p className="muted">When the technician completes the job with a report, this work completes with the report summary as its evidence.</p>}
    {visit?.status === 'FAILED' && !closed && <p className="muted">The last visit did not finish. Book another one below.</p>}
    {canDispatch && !closed && !open && work.site && (!form
      ? <div className="button-row"><button type="button" className="button button-dark" onClick={() => setForm(true)}>Send a technician</button></div>
      : <form className="form-stack" onSubmit={event => void submit(event)}>
        {teamFailed && <div className="notice" role="alert">We couldn’t load the team list. <button type="button" className="button button-light" onClick={()=>setRetry(n=>n+1)}>Retry team list</button></div>}
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">Technician *</span>
            <select className="field" required value={draft.assignedTo} disabled={busy} onChange={event => setDraft({ ...draft, assignedTo: event.target.value })}>
              <option value="">Choose a team member</option>
              {members.map(member => <option key={member.actorId} value={member.actorId}>{member.label??member.name}</option>)}
            </select></label>
          <label className="field-wrap"><span className="field-label">What needs doing *</span>
            <input className="field" required maxLength={2000} value={draft.purpose} disabled={busy} onChange={event => setDraft({ ...draft, purpose: event.target.value })}/></label>
          <label className="field-wrap"><span className="field-label">Arrive from *</span>
            <input className="field" type="datetime-local" required value={draft.start} disabled={busy} onChange={event => setDraft({ ...draft, start: event.target.value })}/></label>
          <label className="field-wrap"><span className="field-label">Until *</span>
            <input className="field" type="datetime-local" required value={draft.end} disabled={busy} onChange={event => setDraft({ ...draft, end: event.target.value })}/></label>
        </div>
        <p className="muted">Visit at {work.site?.name ?? 'the job\'s site'}{work.asset ? ' for ' + [work.asset.manufacturer, work.asset.model, work.asset.asset_type].filter(Boolean).join(' ') : ''}.</p>
        <div className="button-row"><button type="submit" className="button button-dark" disabled={busy || !ready}>{busy ? 'Booking…' : 'Book the visit'}</button>
          <button type="button" className="button button-light" disabled={busy} onClick={() => setForm(false)}>Cancel</button></div>
      </form>)}
  </section>;
}
