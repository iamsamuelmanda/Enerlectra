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
  const [eventType,setEventType]=useState('payment.settled');
  const [connector,setConnector]=useState('');
  const [eventObjective,setEventObjective]=useState('');
  const [reason,setReason]=useState('Review the event evidence and recommend the appropriate next step.');
  const [consequence,setConsequence]=useState('OPERATIONAL');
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
    } catch(e){toast.error(e instanceof Error?e.message:'Could not load automation controls');}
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
      await apiPost('/agent-schedules',{objective:objective.trim(),intervalSeconds:Number(interval),startsAt:new Date(startsAt).toISOString(),maxOccurrences:Number(maxOccurrences),plan:step(reason,consequence),enabled:true});
      setObjective('');toast.success('Schedule created.');await load();
    }catch(err){toast.error(err instanceof Error?err.message:'Could not create schedule');}
    finally{setSaving(false);}
  };
  const createTrigger=async(e:FormEvent)=>{
    e.preventDefault();setSaving(true);
    try{
      await apiPost('/agent-event-triggers',{eventType:eventType.trim(),connectorKey:connector.trim()||null,agentKey:'ellie',objective:eventObjective.trim(),plan:step(reason,consequence),enabled:true});
      setEventObjective('');toast.success('Event trigger created.');await load();
    }catch(err){toast.error(err instanceof Error?err.message:'Could not create event trigger');}
    finally{setSaving(false);}
  };
  const toggle=async(kind:'schedule'|'event',id:string,enabled:boolean)=>{
    try{await apiPatch(kind==='schedule'?'/agent-schedules/'+id+'/enabled':'/agent-event-triggers/'+id+'/enabled',{enabled});toast.success(enabled?'Automation enabled':'Automation paused');await load();}
    catch(e){toast.error(e instanceof Error?e.message:'Could not update automation');}
  };

  if(!canManage)return <section className="panel"><div className="notice"><ShieldCheck size={18}/> Automation controls require the organization.manage permission. Your membership does not currently grant this authority.</div></section>;
  return <div className="automation-center">
    <div className="page-title"><div><div className="eyebrow">ELLIE / GOVERNED AUTOMATION</div><h1>Automation &amp; intelligence</h1><p>Configure bounded schedules and trusted event rules in this organization. Every run remains tenant-scoped and consequential work still requires explicit approval.</p></div><button className={light} onClick={()=>void load()} disabled={busy}><RefreshCw size={15} className={busy?'spin':''}/> Refresh</button></div>
    <div className="automation-tabs" role="tablist">
      <button className={tab==='schedules'?'active':''} onClick={()=>setTab('schedules')}><CalendarClock size={16}/> Scheduled automations <span>{schedules.length}</span></button>
      <button className={tab==='events'?'active':''} onClick={()=>setTab('events')}><Workflow size={16}/> Event triggers <span>{triggers.length}</span></button>
      <button className={tab==='history'?'active':''} onClick={()=>setTab('history')}><Activity size={16}/> Execution history <span>{runs.length}</span></button>
    </div>
    {busy&&<p className="muted">Refreshing organization automation records…</p>}
    {tab==='schedules'&&<div className="automation-grid"><section className="panel"><div className="eyebrow">SCHEDULE RULES</div><h2>Existing schedules</h2>{schedules.length===0?<p className="muted">No schedules have been configured for this organization.</p>:schedules.map(x=><article className="automation-row" key={x.id}><div><b>{x.objective}</b><small>Every {Math.round(x.interval_seconds/60)} min · {x.occurrence_count}/{x.max_occurrences} occurrences</small><small>Next run: {new Date(x.next_run_at).toLocaleString()}</small></div><div><span className={'status '+(x.enabled?'status-success':'status-neutral')}>{x.enabled?'Enabled':'Paused'}</span><button className={light} onClick={()=>void toggle('schedule',x.id,!x.enabled)}>{x.enabled?<Pause size={14}/>:<Play size={14}/>} {x.enabled?'Pause':'Enable'}</button></div></article>)}</section>
      <section className="panel"><div className="eyebrow">NEW SCHEDULE</div><h2>Run Ellie on an interval</h2><p className="muted">Each occurrence reviews the organisation’s persisted operational state. Consequential actions remain approval-gated; a schedule does not grant Ellie new authority.</p><form className="form-stack" onSubmit={createSchedule}><label className="field-wrap"><span className="field-label">Objective</span><textarea className={field+' textarea'} rows={3} value={objective} onChange={e=>setObjective(e.target.value)} required maxLength={2000}/></label><div className="two-fields"><label className="field-wrap"><span className="field-label">Interval (seconds, 60–2,592,000)</span><input className={field} type="number" min="60" max="2592000" value={interval} onChange={e=>setInterval(e.target.value)} required/></label><label className="field-wrap"><span className="field-label">Maximum occurrences</span><input className={field} type="number" min="1" max="10000" value={maxOccurrences} onChange={e=>setMaxOccurrences(e.target.value)} required/></label></div><label className="field-wrap"><span className="field-label">First run (your local time)</span><input className={field} type="datetime-local" value={startsAt} onChange={e=>setStartsAt(e.target.value)} required/></label><label className="field-wrap"><span className="field-label">Approval reason</span><textarea className={field+' textarea'} rows={2} value={reason} onChange={e=>setReason(e.target.value)} required maxLength={2000}/></label><label className="field-wrap"><span className="field-label">Consequence class</span><select className={field} value={consequence} onChange={e=>setConsequence(e.target.value)}>{['OBSERVATIONAL','COMMUNICATION','OPERATIONAL','FINANCIAL','PHYSICAL','EXTERNAL_SYSTEM'].map(v=><option key={v}>{v}</option>)}</select></label><button className={dark} disabled={saving}>{saving?'Saving…':'Create schedule'} <Plus size={15}/></button></form></section></div>}
    {tab==='events'&&<div className="automation-grid"><section className="panel"><div className="eyebrow">TRUSTED EVENT RULES</div><h2>Existing event triggers</h2>{triggers.length===0?<p className="muted">No event triggers have been configured.</p>:triggers.map(x=><article className="automation-row" key={x.id}><div><b>{x.event_type}</b><small>{x.connector_key||'Any registered connector'}</small><small>{x.objective}</small></div><div><span className={'status '+(x.enabled?'status-success':'status-neutral')}>{x.enabled?'Enabled':'Paused'}</span><button className={light} onClick={()=>void toggle('event',x.id,!x.enabled)}>{x.enabled?<Pause size={14}/>:<Play size={14}/>} {x.enabled?'Pause':'Enable'}</button></div></article>)}</section>
      <section className="panel"><div className="eyebrow">NEW EVENT TRIGGER</div><h2>Respond to a trusted event</h2><p className="muted">Only events authenticated, mapped to a trusted connector and normalized for this organisation can activate a rule. The event type must match exactly. A blank connector key accepts that event type from any trusted connector registered to this organisation.</p><form className="form-stack" onSubmit={createTrigger}><label className="field-wrap"><span className="field-label">Normalized event type</span><input className={field} value={eventType} onChange={e=>setEventType(e.target.value)} pattern="[a-z][a-z0-9]*(?:[._-][a-z0-9]+){1,5}" required/></label><FieldLike label="Trusted connector key (optional)" value={connector} onChange={setConnector} placeholder="Exact registered key, e.g. mtn"/><label className="field-wrap"><span className="field-label">Objective</span><textarea className={field+' textarea'} rows={3} value={eventObjective} onChange={e=>setEventObjective(e.target.value)} required maxLength={2000}/></label><label className="field-wrap"><span className="field-label">Approval reason</span><textarea className={field+' textarea'} rows={2} value={reason} onChange={e=>setReason(e.target.value)} required maxLength={2000}/></label><label className="field-wrap"><span className="field-label">Consequence class</span><select className={field} value={consequence} onChange={e=>setConsequence(e.target.value)}>{['OBSERVATIONAL','COMMUNICATION','OPERATIONAL','FINANCIAL','PHYSICAL','EXTERNAL_SYSTEM'].map(v=><option key={v}>{v}</option>)}</select></label><button className={dark} disabled={saving}>{saving?'Saving…':'Create event trigger'} <Plus size={15}/></button></form></section></div>}
    {tab==='history'&&<section className="panel"><div className="eyebrow">AUDIT / EXECUTION RECORDS</div><h2>Recent Ellie runs</h2>{runs.length===0?<p className="muted">No agent runs are recorded for this organization.</p>:runs.map(run=><article className="history-row" key={run.id}><div className="history-top"><b>{run.objective}</b><span className="status status-neutral">{run.status.replaceAll('_',' ')}</span></div><small>{String(run.input?.source||'manual')} · {new Date(run.created_at).toLocaleString()}</small><div className="history-steps">{(run.agent_steps||[]).map(s=><span key={s.step_key}>{s.sequence_number+1}. {s.step_key}: {s.status.replaceAll('_',' ')}</span>)}</div>{run.error_code&&<small className="error-text">Error: {run.error_code}</small>}{run.finished_at&&<small>Finished {new Date(run.finished_at).toLocaleString()}</small>}</article>)}</section>}
    <p className="automation-footnote"><ShieldCheck size={15}/> Rules are organization-scoped. Plans are fixed to approval requests; they cannot define arbitrary tools or bypass authorization.</p>
  </div>;
}
function FieldLike({label,value,onChange,placeholder}:{label:string;value:string;onChange:(v:string)=>void;placeholder?:string}){return <label className="field-wrap"><span className="field-label">{label}</span><input className={field} value={value} onChange={e=>onChange(e.target.value)} placeholder={placeholder}/></label>;}
