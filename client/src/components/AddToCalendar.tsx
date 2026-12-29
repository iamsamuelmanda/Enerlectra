import { useEffect, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { ApiRequestError, type ApiWriteScope } from '@/lib/api';
import { calendarStatus, putJobOnCalendar } from '@/lib/calendar';
import { dayKey } from '@/lib/calendar-days';
import { conversationScope } from './CustomerConversation';
import { Link } from 'react-router-dom';
import { CALENDAR_TOOL_PATH } from './CalendarTool';

/** On a planned job: put it on Google Calendar from here. Shown only when a calendar is connected. */
export default function AddToCalendar({ capability, id, at }: { capability: string; id: string; at: string }) {
  const [scope, setScope] = useState<ApiWriteScope | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    void conversationScope().then(async next => { 
      if (!next) return;
      const status = await calendarStatus(next, id);
      if (live && status.connected) { if (status.added) setState('done'); setScope(next); }
    }).catch(() => undefined);
    return () => { live = false; };
  }, [id]);
  if (!scope) return null;
  async function add() {
    if (!scope || state === 'busy') return;
    setState('busy'); setProblem('');
    try { await putJobOnCalendar(capability, id, null, scope); setState('done'); }
    catch (error) { setState('idle'); setProblem(error instanceof ApiRequestError ? error.message : 'That didn’t go through. Try again.'); }
  }
  return <div className="button-row">
    {state === 'done' ? <p role="status">On Google Calendar. It moves if you change this date.</p>
      : <button type="button" className="button button-light" disabled={state === 'busy'} onClick={() => void add()}><CalendarPlus size={15} aria-hidden="true" /> {state === 'busy' ? 'Adding…' : 'Add to Google Calendar'}</button>}
    <Link className="tap-link" to={CALENDAR_TOOL_PATH + '?date=' + dayKey(new Date(at))}>See that day</Link>
    {problem && <p role="alert">{problem}</p>}
  </div>;
}
