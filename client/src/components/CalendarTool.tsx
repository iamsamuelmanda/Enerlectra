import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus, Wrench } from 'lucide-react';
import { ApiRequestError, type ApiWriteScope } from '@/lib/api';
import { dayFrom, dayKey, localInput, monthDays, onDay } from '@/lib/calendar-days';
import { addEvent, changeEvent, deleteEvent, putJobOnCalendar, readCalendar, type CalendarEvent, type CalendarJob, type EventDraft } from '@/lib/calendar';
import { CONNECTIONS_CHANGED } from '@/lib/connection-return';
import ConnectTool from './ConnectTool';
import './calendar-tool.css';

export const CALENDAR_TOOL_PATH = '/workspace/tools/google.calendar';
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SIGN_IN = ['CALENDAR_SIGN_IN_AGAIN', 'CALENDAR_NOT_CONNECTED'];
const says = (error: unknown) => error instanceof ApiRequestError ? error.message : 'That didn’t go through. Check your connection and try again.';
const clock = (value: string) => new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const when = (item: { start: string; end: string; allDay: boolean }) => item.allDay ? 'All day' : clock(item.start) + ' – ' + clock(item.end);
const blank = (day: string): EventDraft => ({ title: '', allDay: false, start: day + 'T09:00', end: day + 'T10:00', location: '', notes: '' });

/** Google Calendar and the business's own planned jobs, on one calendar. A job stays the one job: opening it goes to its record. */
export default function CalendarTool({ scope, permissions }: { scope: ApiWriteScope; permissions: string[] }) {
  const [params, setParams] = useSearchParams();
  const connection = params.get('connection');
  const today = dayKey(new Date());
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date')! : today;
  const monthKey = day.slice(0, 7);
  const days = useMemo(() => monthDays(dayFrom(monthKey + '-01')), [monthKey]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [jobs, setJobs] = useState<CalendarJob[]>([]);
  const [incomplete, setIncomplete] = useState(false);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [problem, setProblem] = useState<{ text: string; signIn: boolean } | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; attemptId: string; draft: EventDraft } | null>(null);
  const [removing, setRemoving] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const { userId, organizationId } = scope;
  const allowed = permissions.includes('work.assign');

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const last = days[days.length - 1];
      const result = await readCalendar(days[0], new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1), connection, { userId, organizationId }, signal);
      if (signal.aborted) return;
      setEvents(result.events); setJobs(result.jobs); setIncomplete(result.incomplete); setProblem(null); setPhase('ready');
    } catch (error) {
      if (signal.aborted) return;
      setProblem({ text: says(error), signIn: error instanceof ApiRequestError && SIGN_IN.includes(error.code ?? '') }); setPhase('failed');
    }
  }, [days, connection, userId, organizationId]);
  useEffect(() => {
    if (!allowed) return;
    let controller = new AbortController();
    const start = () => { controller.abort(); controller = new AbortController(); void load(controller.signal); };
    setPhase('loading'); setEvents([]); setJobs([]);
    start();
    window.addEventListener(CONNECTIONS_CHANGED, start);
    return () => { controller.abort(); window.removeEventListener(CONNECTIONS_CHANGED, start); };
  }, [load, allowed]);
  useEffect(() => { if (editing) form.current?.querySelector('input')?.focus(); }, [editing?.attemptId]);

  if (!allowed) return <section><Link className="tap-link" to="/workspace">Back to Home</Link>
    <header className="page-title"><div><h1>Google Calendar</h1></div></header><p role="status">Your role doesn’t include the business calendar.</p></section>;

  const go = (next: string) => { setEditing(null); setRemoving(''); setNote(''); setParams(current => { const updated = new URLSearchParams(current); updated.set('date', next); return updated; }, { replace: true }); };
  const move = (by: number) => { const month = dayFrom(monthKey + '-01'); go(dayKey(new Date(month.getFullYear(), month.getMonth() + by, 1))); };
  const sorted = <T extends { start: string; allDay: boolean }>(items: T[]) => [...items].sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
  const on = (key: string) => ({ events: sorted(events.filter(item => onDay(item, key))), jobs: sorted(jobs.filter(item => onDay(item, key))) });
  const chosen = on(day);
  const canBook = permissions.includes('work.execute') && permissions.includes('site.read');

  async function finish(work: () => Promise<unknown>, done: string) {
    if (busy) return false;
    setBusy(true); setNote(''); setFormError('');
    try { await work(); await load(new AbortController().signal); setNote(done); return true; }
    catch (error) { setFormError(says(error)); return false; }
    finally { setBusy(false); }
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    const { draft, id, attemptId } = editing;
    if (draft.allDay ? draft.end < draft.start : !(new Date(draft.end) > new Date(draft.start))) { setFormError('The end needs to come after the start.'); return; }
    const sent = draft.allDay ? draft : { ...draft, start: new Date(draft.start).toISOString(), end: new Date(draft.end).toISOString() };
    void finish(() => id ? changeEvent(id, sent, connection, scope) : addEvent(sent, attemptId, connection, scope), id ? 'Event updated.' : 'Event added.').then(saved => {
      if (saved) { setEditing(null); const at = draft.start.slice(0, 10); if (at !== day) setParams(current => { const next = new URLSearchParams(current); next.set('date', at); return next; }, { replace: true }); }
    });
  }
  const edit = (item: CalendarEvent) => { setNote(''); setFormError(''); setRemoving(''); setEditing({ id: item.id, attemptId: window.crypto.randomUUID(), draft: {
    title: item.title, allDay: item.allDay, location: item.location, notes: item.notes, start: item.allDay ? item.start : localInput(item.start), end: item.allDay ? item.end : localInput(item.end) } }); };
  const change = (patch: Partial<EventDraft>) => setEditing(current => current && { ...current, draft: { ...current.draft, ...patch } });
  const setAllDay = (allDay: boolean) => editing && change(allDay ? { allDay, start: editing.draft.start.slice(0, 10), end: editing.draft.end.slice(0, 10) }
    : { allDay, start: editing.draft.start + 'T09:00', end: editing.draft.end + 'T10:00' });
  const setStart = (start: string) => {
    if (!editing || !start) return;
    // Moving the start keeps the length, so a one-hour event stays one hour.
    const { draft } = editing, length = Date.parse(draft.end) - Date.parse(draft.start);
    const end = new Date(new Date(start).getTime() + (length >= 0 ? length : 0));
    change({ start, end: draft.allDay ? end.toISOString().slice(0, 10) : localInput(end) });
  };

  return <section className="calendar-tool" aria-labelledby="calendar-title">
    <Link className="tap-link" to="/workspace">Back to Home</Link>
    <header className="page-title"><div><h1 id="calendar-title">Google Calendar</h1></div></header>
    {problem && <div className="notice" role="alert"><p>{problem.text}</p>
      {problem.signIn ? permissions.includes('organization.manage') ? <ConnectTool label="Connect Google Calendar" provider="GOOGLE_WORKSPACE" signIn className="button button-dark" /> : <p>Ask the workspace owner to connect it.</p>
        : <button type="button" className="button button-light" onClick={() => { setPhase('loading'); void load(new AbortController().signal); }}>Try again</button>}</div>}
    <div className="calendar-bar">
      <button type="button" className="button button-light" aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft size={16} aria-hidden="true" /></button>
      <h2 aria-live="polite">{dayFrom(monthKey + '-01').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
      <button type="button" className="button button-light" aria-label="Next month" onClick={() => move(1)}><ChevronRight size={16} aria-hidden="true" /></button>
      {day !== today && <button type="button" className="button button-light" onClick={() => go(today)}>Today</button>}
    </div>
    {phase === 'loading' && <p role="status">Loading your calendar…</p>}
    <div className="calendar-layout">
      <div className="calendar-month">
        <div className="calendar-weekdays" aria-hidden="true">{WEEKDAYS.map(name => <span key={name}>{name}</span>)}</div>
        <div className="calendar-grid" role="group" aria-label="Days">{days.map(date => {
          const key = dayKey(date), items = on(key), all = [...items.jobs.map(item => ({ item, job: true })), ...items.events.map(item => ({ item, job: false }))];
          return <button type="button" key={key} onClick={() => go(key)} aria-pressed={key === day} aria-current={key === today ? 'date' : undefined}
            className={'calendar-day' + (key.slice(0, 7) !== monthKey ? ' is-outside' : '')}
            aria-label={date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) + (all.length ? ', ' + all.length + (all.length === 1 ? ' item' : ' items') : '')}>
            <span className="calendar-number">{date.getDate()}</span>
            {all.slice(0, 3).map(({ item, job }) => <span key={item.id} className={'calendar-chip' + (job ? ' is-job' : '')}>{item.allDay ? '' : clock(item.start) + ' '}{item.title}</span>)}
            {all.length > 3 && <span className="calendar-more">{all.length - 3} more</span>}
          </button>;
        })}</div>
      </div>
      <section className="panel calendar-agenda" aria-labelledby="calendar-day-title">
        <h2 id="calendar-day-title">{dayFrom(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
        {phase === 'ready' && !editing && <div className="button-row">
          <button type="button" className="button button-dark" onClick={() => { setNote(''); setFormError(''); setEditing({ id: null, attemptId: window.crypto.randomUUID(), draft: blank(day) }); }}><Plus size={15} aria-hidden="true" /> Add event</button>
          {canBook && <Link className="button button-light" to={'/workspace/capabilities/FIELD_SERVICE?' + new URLSearchParams({ start: '1', scheduledStart: day + 'T09:00', scheduledEnd: day + 'T10:00' })}><Wrench size={15} aria-hidden="true" /> Book a visit</Link>}
        </div>}
        {note && <p role="status">{note}</p>}
        {editing && <form ref={form} className="form-stack" aria-label={editing.id ? 'Change event' : 'New event'} onSubmit={save}>
          <label className="field-wrap"><span className="field-label">Title</span><input className="field" required maxLength={250} value={editing.draft.title} onChange={event => change({ title: event.target.value })} /></label>
          <label className="calendar-check"><input type="checkbox" checked={editing.draft.allDay} onChange={event => setAllDay(event.target.checked)} /> All day</label>
          <div className="calendar-times">
            <label className="field-wrap"><span className="field-label">Starts</span><input className="field" required type={editing.draft.allDay ? 'date' : 'datetime-local'} value={editing.draft.start} onChange={event => setStart(event.target.value)} /></label>
            <label className="field-wrap"><span className="field-label">Ends</span><input className="field" required type={editing.draft.allDay ? 'date' : 'datetime-local'} value={editing.draft.end} onChange={event => event.target.value && change({ end: event.target.value })} /></label>
          </div>
          <label className="field-wrap"><span className="field-label">Place (optional)</span><input className="field" maxLength={500} value={editing.draft.location} onChange={event => change({ location: event.target.value })} /></label>
          <label className="field-wrap"><span className="field-label">Notes (optional)</span><textarea className="field textarea" maxLength={4000} value={editing.draft.notes} onChange={event => change({ notes: event.target.value })} /></label>
          {formError && <p role="alert">{formError}</p>}
          <div className="button-row"><button className="button button-dark" disabled={busy}>{busy ? 'Saving…' : editing.id ? 'Save changes' : 'Save event'}</button>
            <button type="button" className="button button-light" disabled={busy} onClick={() => { setEditing(null); setFormError(''); }}>Cancel</button></div>
        </form>}
        {!editing && formError && <p role="alert">{formError}</p>}
        {phase === 'ready' && !chosen.jobs.length && !chosen.events.length && !editing && <p className="muted">Nothing planned.</p>}
        <ul className="calendar-items">
          {chosen.jobs.map(job => <li key={job.id} className="is-job">
            <p className="calendar-when">{when(job)} · {job.label}</p>
            <h3><Link to={'/workspace/capabilities/' + job.capability + '?recordId=' + job.id}>{job.title}</Link></h3>
            {job.site && <p>{job.site}</p>}
            {job.google === 'ADDED' ? <p className="muted">On Google Calendar</p> : <>
              {job.google === 'DIFFERENT_TIME' && <p>Google Calendar shows a different time.</p>}
              <button type="button" className="button button-light" disabled={busy} aria-label={(job.google === 'DIFFERENT_TIME' ? 'Update Google Calendar: ' : 'Add to Google Calendar: ') + job.title}
                onClick={() => void finish(() => putJobOnCalendar(job.capability, job.id, connection, scope), 'Google Calendar is up to date.')}>{job.google === 'DIFFERENT_TIME' ? 'Update Google Calendar' : 'Add to Google Calendar'}</button></>}
          </li>)}
          {chosen.events.map(item => <li key={item.id}>
            <p className="calendar-when">{when(item)}</p><h3>{item.title}</h3>
            {item.location && <p>{item.location}</p>}{item.notes && <p className="calendar-notes">{item.notes.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')}</p>}
            {!item.canEdit ? <p className="muted">Repeats, has guests or is private. Change it in Google.</p> : removing === item.id ? <div role="group" aria-label={'Delete ' + item.title}>
              <p>Delete this from Google Calendar?</p><div className="button-row"><button type="button" className="button button-dark" disabled={busy} onClick={() => void finish(() => deleteEvent(item.id, connection, scope), 'Event deleted.').then(() => setRemoving(''))}>Delete event</button>
                <button type="button" className="button button-light" disabled={busy} onClick={() => setRemoving('')}>Keep it</button></div></div>
              : !editing && <div className="button-row"><button type="button" className="button button-light" aria-label={'Change ' + item.title} onClick={() => edit(item)}>Change</button>
                <button type="button" className="button button-light" aria-label={'Delete ' + item.title} onClick={() => { setNote(''); setRemoving(item.id); }}>Delete</button></div>}
          </li>)}
        </ul>
        {incomplete && <p role="status">This is a very full month, so some later events aren’t shown.</p>}
      </section>
    </div>
  </section>;
}
