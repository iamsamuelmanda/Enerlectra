import { plainTime } from '@/lib/calendar-days';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Activity, CalendarClock, Pause, Play, Plus, RefreshCw, ShieldCheck, Workflow } from 'lucide-react';
import toast from 'react-hot-toast';
import { apiGet, apiPatch, apiPost } from '@/lib/api';

type Step = { stepKey: string; sequenceNumber: number; stepType: 'OBSERVE_OPERATIONAL_STATE' | 'ANALYZE_OPERATIONAL_STATE' | 'PLAN_OPERATIONAL_RESPONSE' | 'REQUEST_APPROVAL'; input: Record<string, unknown>; maxAttempts: number };
type Schedule = { id: string; objective: string; interval_seconds: number; starts_at: string; next_run_at: string; ends_at: string | null; occurrence_count: number; max_occurrences: number; enabled: boolean; created_at: string };
type Trigger = { id: string; event_type: string; connector_key: string | null; objective: string; enabled: boolean; created_at: string };
type Run = { id: string; objective: string; status: string; input: Record<string, unknown>; created_at: string; started_at: string | null; finished_at: string | null; error_code: string | null; agent_steps?: Array<{ step_key: string; step_type: string; status: string; sequence_number: number }> };

const field = 'field';
const dark = 'button button-dark';
const light = 'button button-light';
const isoLocalFuture = () => { const d = new Date(Date.now() + 5 * 60000); d.setSeconds(0,0); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16); };

const INTERVALS=[['3600','Every hour'],['14400','Every 4 hours'],['86400','Every day'],['604800','Every week']] as const;
const EVENTS=[['whatsapp.message.received','A WhatsApp message arrives']] as const;
const plain=(value:string)=>{const words=value.replace(/[._-]/g,' ').toLowerCase();return words.charAt(0).toUpperCase()+words.slice(1);};
const everyLabel=(seconds:number)=>INTERVALS.find(([value])=>Number(value)===seconds)?.[1]??(seconds%3600===0?'Every '+seconds/3600+' hours':'Every '+Math.round(seconds/60)+' minutes');
const eventLabel=(type:string)=>EVENTS.find(([key])=>key===type)?.[1]??plain(type);

export default function AutomationCenter({ canManage }: { canManage: boolean }) {
  const [tab,setTab]=useState<'schedules'|'events'|'history'>('schedules');
  const [schedules,setSchedules]=useState<Schedule[]>([]);
  const [triggers,setTriggers]=useState<Trigger[]>([]);
  const [runs,setRuns]=useState<Run[]>([]);
  const [busy,setBusy]=useState(false);
  const [objective,setObjective]=useState('');
  const [interval,setInterval]=useState('3600');
  const [startsAt,setStartsAt]=useState(isoLocalFuture);
  const [maxOccurrences,setMaxOccurrences]=useState('24');
  const [eventType,setEventType]=useState('whatsapp.message.received');
  const [eventObjective,setEventObjective]=useState('');
  const [reason,setReason]=useState('Tell me what you found and what we should do next.');
  const [saving,setSaving]=useState(false);

  const load=useCallback(async()=>{
    setBusy(true);
    try {
      const [s,r,h]=await Promise.all([
        apiGet<{schedules:Schedule[]}>('/agent-schedules'),
        apiGet<{triggers:Trigger[]}>('/agent-event-triggers'),
        apiGet<{runs:Run[]}>('/agent-runs'),
      ]);
      setSchedules(s.schedules||[]);setTriggers(r.triggers||[]);setRuns(h.runs||[]);
    } catch(e){toast.error(e instanceof Error?e.message:'Couldn’t load Ellie’s checks');}
    finally{setBusy(false);}
  },[]);
  useEffect(()=>{if(canManage)void load();},[canManage,load]);

  const step=(why:string,level:string):Step[]=>[
    {stepKey:'observe-operational-state',sequenceNumber:0,stepType:'OBSERVE_OPERATIONAL_STATE',input:{limit:50},maxAttempts:3},
    {stepKey:'analyze-operational-state',sequenceNumber:1,stepType:'ANALYZE_OPERATIONAL_STATE',input:{},maxAttempts:3},
    {stepKey:'plan-operational-response',sequenceNumber:2,stepType:'PLAN_OPERATIONAL_RESPONSE',input:{},maxAttempts:3},
    {stepKey:'request-approval',sequenceNumber:3,stepType:'REQUEST_APPROVAL',input:{consequenceClass:level,reason:why.trim()},maxAttempts:3},
  ];
  const createSchedule=async(e:FormEvent)=>{
    e.preventDefault();setSaving(true);
    try{
      await apiPost('/agent-schedules',{objective:objective.trim(),intervalSeconds:Number(interval),startsAt:new Date(startsAt).toISOString(),maxOccurrences:Number(maxOccurrences),plan:step(reason,'OPERATIONAL'),enabled:true});
      setObjective('');toast.success('Schedule created.');await load();
    }catch(err){toast.error(err instanceof Error?err.message:'Could not create schedule');}
    finally{setSaving(false);}
  };
  const createTrigger=async(e:FormEvent)=>{
    e.preventDefault();setSaving(true);
    try{
      await apiPost('/agent-event-triggers',{eventType:eventType.trim(),connectorKey:null,agentKey:'ellie',objective:eventObjective.trim(),plan:step(reason,'OPERATIONAL'),enabled:true});
      setEventObjective('');toast.success('Rule created.');await load();
    }catch(err){toast.error(err instanceof Error?err.message:'Couldn’t create the rule');}
    finally{setSaving(false);}
  };
  const toggle=async(kind:'schedule'|'event',id:string,enabled:boolean)=>{
    try{await apiPatch(kind==='schedule'?'/agent-schedules/'+id+'/enabled':'/agent-event-triggers/'+id+'/enabled',{enabled});toast.success(enabled?'Turned on':'Paused');await load();}
    catch(e){toast.error(e instanceof Error?e.message:'Couldn’t change it');}
  };

  if(!canManage)return <section className="panel"><div className="notice"><ShieldCheck size={18}/> Only an owner can set up Ellie’s regular checks.</div></section>;
  return <div className="automation-center">
    <div className="page-title"><div><h1>Ellie’s regular checks</h1><p>Ask Ellie to look at something on a schedule, or whenever a message arrives. She brings you a suggestion; you decide.</p></div><button className={light} onClick={()=>void load()} disabled={busy}><RefreshCw size={15} className={busy?'spin':''}/> Refresh</button></div>
    <div className="automation-tabs" role="tablist">
      <button className={tab==='schedules'?'active':''} onClick={()=>setTab('schedules')}><CalendarClock size={16}/> On a schedule <span>{schedules.length}</span></button>
      <button className={tab==='events'?'active':''} onClick={()=>setTab('events')}><Workflow size={16}/> When something happens <span>{triggers.length}</span></button>
      <button className={tab==='history'?'active':''} onClick={()=>setTab('history')}><Activity size={16}/> Past checks <span>{runs.length}</span></button>
    </div>
    {busy&&<p className="muted">Loading…</p>}
    {tab==='schedules'&&<div className="automation-grid"><section className="panel"><h2>Your schedules</h2>{schedules.length===0?<p className="muted">No schedules yet.</p>:schedules.map(x=><article className="automation-row" key={x.id}><div><b>{x.objective}</b><small>{everyLabel(x.interval_seconds)} · done {x.occurrence_count} of {x.max_occurrences} times</small><small>Next check: {plainTime(x.next_run_at)}</small></div><div><span className={'status '+(x.enabled?'status-success':'status-neutral')}>{x.enabled?'On':'Paused'}</span><button className={light} onClick={()=>void toggle('schedule',x.id,!x.enabled)}>{x.enabled?<Pause size={14}/>:<Play size={14}/>} {x.enabled?'Pause':'Turn on'}</button></div></article>)}</section>
      <section className="panel"><h2>New schedule</h2><form className="form-stack" onSubmit={createSchedule}><label className="field-wrap"><span className="field-label">What should Ellie check?</span><textarea className={field+' textarea'} rows={3} value={objective} onChange={e=>setObjective(e.target.value)} required maxLength={2000}/></label><div className="two-fields"><label className="field-wrap"><span className="field-label">How often?</span><select className={field} value={interval} onChange={e=>setInterval(e.target.value)}>{INTERVALS.map(([seconds,label])=><option key={seconds} value={seconds}>{label}</option>)}</select></label><label className="field-wrap"><span className="field-label">Stop after how many times?</span><input className={field} type="number" min="1" max="10000" value={maxOccurrences} onChange={e=>setMaxOccurrences(e.target.value)} required/></label></div><label className="field-wrap"><span className="field-label">First check</span><input className={field} type="datetime-local" value={startsAt} onChange={e=>setStartsAt(e.target.value)} required/></label><label className="field-wrap"><span className="field-label">What should she bring you?</span><textarea className={field+' textarea'} rows={2} value={reason} onChange={e=>setReason(e.target.value)} required maxLength={2000}/></label><button className={dark} disabled={saving}>{saving?'Saving…':'Create schedule'} <Plus size={15}/></button></form></section></div>}
    {tab==='events'&&<div className="automation-grid"><section className="panel"><h2>Your rules</h2>{triggers.length===0?<p className="muted">No rules yet.</p>:triggers.map(x=><article className="automation-row" key={x.id}><div><b>{eventLabel(x.event_type)}</b><small>{x.objective}</small></div><div><span className={'status '+(x.enabled?'status-success':'status-neutral')}>{x.enabled?'On':'Paused'}</span><button className={light} onClick={()=>void toggle('event',x.id,!x.enabled)}>{x.enabled?<Pause size={14}/>:<Play size={14}/>} {x.enabled?'Pause':'Turn on'}</button></div></article>)}</section>
      <section className="panel"><h2>New rule</h2><form className="form-stack" onSubmit={createTrigger}><label className="field-wrap"><span className="field-label">When this happens</span><select className={field} value={eventType} onChange={e=>setEventType(e.target.value)}>{EVENTS.map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label><label className="field-wrap"><span className="field-label">What should Ellie check?</span><textarea className={field+' textarea'} rows={3} value={eventObjective} onChange={e=>setEventObjective(e.target.value)} required maxLength={2000}/></label><label className="field-wrap"><span className="field-label">What should she bring you?</span><textarea className={field+' textarea'} rows={2} value={reason} onChange={e=>setReason(e.target.value)} required maxLength={2000}/></label><button className={dark} disabled={saving}>{saving?'Saving…':'Create rule'} <Plus size={15}/></button></form></section></div>}
    {tab==='history'&&<section className="panel"><h2>Past checks</h2>{runs.length===0?<p className="muted">Ellie hasn’t run a check yet.</p>:runs.map(run=><article className="history-row" key={run.id}><div className="history-top"><b>{run.objective}</b><span className="status status-neutral">{plain(run.status)}</span></div><small>{plainTime(run.created_at)}</small><div className="history-steps">{(run.agent_steps||[]).map(s=><span key={s.step_key}>{plain(s.step_key)}: {plain(s.status).toLowerCase()}</span>)}</div>{run.error_code&&<small className="error-text">This check didn’t finish. Ellie will try again next time.</small>}{run.finished_at&&<small>Finished {plainTime(run.finished_at)}</small>}</article>)}</section>}
    <p className="automation-footnote"><ShieldCheck size={15}/> Ellie only suggests. Nothing happens until someone approves it.</p>
  </div>;
}
