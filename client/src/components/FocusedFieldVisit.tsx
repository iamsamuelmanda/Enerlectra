import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {getActiveOrganizationId} from '@/lib/api';
import {useAuth} from '@/hooks/useAuth';
import {
  listNativeCapabilityRecords,listSites,transitionNativeCapabilityRecord,
  type NativeCapabilityRecord,type Site
} from '@/lib/operational-api';
import FieldServiceReport from './FieldServiceReport';
import { InAppRouteMap } from './SiteMapComponents';
import { GOOGLE_MAPS_API_KEY } from '@/lib/google-maps';
import { siteDirectionsUrl } from '@/lib/site-pin';
import './field-visit-activity.css';

type Props={record:NativeCapabilityRecord;actorId:string;canWrite:boolean;canManage:boolean;sites:Site[];activity:ReactNode;onChanged:()=>void};
const evidenceType='TECHNICIAN_ATTESTATION';
const stages:Record<string,{status:string;label:string;statement:string;noteLabel:string}>={
  DISPATCHED:{status:'ACCEPTED',label:'Accept dispatch',statement:'I accepted this dispatch.',noteLabel:'Anything to note?'},
  ACCEPTED:{status:'EN_ROUTE',label:'Record departure',statement:'I left for the site.',noteLabel:'Departure note'},
  EN_ROUTE:{status:'ON_SITE',label:'Record arrival',statement:'I arrived at the site.',noteLabel:'Arrival note'},
  ON_SITE:{status:'IN_PROGRESS',label:'Start work on site',statement:'I started work on site.',noteLabel:'What work did you start?'},
};
const failed={status:'FAILED',label:'Record unsuccessful visit',statement:'I could not carry out or finish this visit.',noteLabel:'What prevented the visit from proceeding?'};
const terminal=new Set(['COMPLETED','FAILED','CANCELLED']);

function inspectServiceRequest(record:NativeCapabilityRecord){
  const details=record.details;
  if(!details||typeof details!=='object'||!('serviceRequest' in details))return null;
  const request=details.serviceRequest;
  return request&&typeof request==='object'&&'purpose' in request&&typeof request.purpose==='string'?request.purpose:null;
}
type Progress={status:string;outcome:string;evidence:Array<{type:string;reference:string}>};
function savedMatchingProgress(record:NativeCapabilityRecord,progress:Progress,actorId:string){
  return record.status===progress.status&&record.last_actor_id===actorId&&record.outcome===progress.outcome&&
    Array.isArray(record.evidence)&&record.evidence.some(item=>item?.type===evidenceType&&item.reference===progress.evidence[0].reference);
}

export default function FocusedFieldVisit({record,actorId,canWrite,canManage,sites,activity,onChanged}:Props){
  const {user}=useAuth();
  const organization=useRef(getActiveOrganizationId()),alive=useRef(true),busy=useRef(false);
  const [visit,setVisit]=useState(record),[site,setSite]=useState<Site|null>(null);
  const [isCurrent,setIsCurrent]=useState(true),[saving,setSaving]=useState(false),[failure,setFailure]=useState(false);
  const [note,setNote]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [pending,setPending]=useState<Progress|null>(null);
  const [showRouteMap,setShowRouteMap]=useState(false);
  const [routeOrigin,setRouteOrigin]=useState<{lat:number;lng:number;label:string}|null>(null);
  const [originBusy,setOriginBusy]=useState(false);
  const [originError,setOriginError]=useState('');
  const current=()=>alive.current&&organization.current===getActiveOrganizationId();
  useEffect(()=>{
    alive.current=true;
    const changed=()=>{setIsCurrent(false);setPending(null);setNote('');};
    window.addEventListener('enerlectra:organization-changed',changed);
    return()=>{alive.current=false;window.removeEventListener('enerlectra:organization-changed',changed);};
  },[]);
  // Never let a stale parent request replace a just-confirmed transition.
  useEffect(()=>{
    setVisit(previous=>typeof previous.updated_at==='string'&&typeof record.updated_at==='string'
      &&Date.parse(previous.updated_at)>Date.parse(record.updated_at)?previous:record);
  },[record]);
  const siteId=typeof visit.site_id==='string'?visit.site_id:'';
  const loadedSite=sites.find(entry=>entry.id===siteId&&entry.organization_id===organization.current);
  useEffect(()=>{
    if(!siteId||loadedSite)return;
    let active=true;
    void listSites({recordId:siteId,page:1,pageSize:1}).then(result=>{
      if(active&&current()&&result.organizationId===organization.current)setSite(result.sites.find(entry=>entry.id===siteId&&entry.organization_id===organization.current)??null);
    }).catch(()=>{/* A missing address must not be replaced by an inferred location. */});
    return()=>{active=false;};
  },[siteId,loadedSite]);
  const displayedSite=loadedSite??(site?.id===siteId?site:null);
  const hasPinnedSite=Boolean(
    displayedSite&&
    typeof displayedSite.latitude==='number'&&
    Number.isFinite(displayedSite.latitude)&&
    typeof displayedSite.longitude==='number'&&
    Number.isFinite(displayedSite.longitude),
  );
  const pinnedSites=sites.filter(
    (entry): entry is Site & {latitude:number;longitude:number} =>
      typeof entry.latitude==='number'&&
      Number.isFinite(entry.latitude)&&
      typeof entry.longitude==='number'&&
      Number.isFinite(entry.longitude)&&
      entry.id!==displayedSite?.id,
  );
  const useDeviceLocation=()=>{
    if(!navigator.geolocation){
      setOriginError('Device location is unavailable here. Choose a saved location below.');
      return;
    }
    setOriginBusy(true);
    setOriginError('');
    navigator.geolocation.getCurrentPosition(
      ({coords})=>{
        setOriginBusy(false);
        if(!Number.isFinite(coords.latitude)||!Number.isFinite(coords.longitude)){
          setOriginError('Could not read your device coordinates.');
          return;
        }
        setRouteOrigin({
          lat:Number(coords.latitude.toFixed(6)),
          lng:Number(coords.longitude.toFixed(6)),
          label:'My current location',
        });
      },
      ()=>{
        setOriginBusy(false);
        setOriginError('Could not get your current location. Choose a starting location below.');
      },
      {enableHighAccuracy:true,timeout:12000,maximumAge:60000},
    );
  };
  const assigned=Boolean(actorId&&visit.assigned_to===actorId);
  const allowedFailure=['EN_ROUTE','ON_SITE','IN_PROGRESS'].includes(visit.status);
  const step=failure&&allowedFailure?failed:stages[visit.status];

  // Moving a job along takes one tap. Only an unsuccessful visit needs a reason.
  const noteNeeded=step===failed,noteMissing=noteNeeded&&!note.trim();

  const save=async(event:FormEvent)=>{
    event.preventDefault();
    if(!isCurrent||!current()||busy.current||!step||!assigned||!canWrite||!user||!organization.current||noteMissing||pending)return;
    const progress={status:step.status,outcome:step.statement,evidence:[{type:evidenceType,reference:note.trim()||step.statement}]};
    busy.current=true;setSaving(true);setError('');setMessage('');
    try{
      const result=await transitionNativeCapabilityRecord('FIELD_SERVICE',visit.id,progress,{userId:user.id,organizationId:organization.current,timeoutMs:15000});
      if(!current())return;
      if(result.record.id!==visit.id||result.record.organization_id!==organization.current||!savedMatchingProgress(result.record,progress,actorId))throw new Error('Visit progress was not confirmed.');
      setVisit({...visit,...result.record});setNote('');setFailure(false);setMessage('Job progress saved.');onChanged();
    }catch{
      if(current()){setPending(progress);setError('The update wasn’t confirmed. Check the saved job before trying again.');}
    }finally{busy.current=false;if(current())setSaving(false);}
  };
  const recheck=async()=>{
    if(!isCurrent||!current()||busy.current||!pending)return;
    busy.current=true;setSaving(true);setError('');
    try{
      const result=await listNativeCapabilityRecords('FIELD_SERVICE',{recordId:visit.id,page:1,pageSize:1});
      if(!current())return;
      const saved=result.records.find(row=>row.id===visit.id&&row.organization_id===organization.current);
      if(!saved||result.actorId!==actorId){setIsCurrent(false);return;}
      const matched=savedMatchingProgress(saved,pending,actorId);
      const unchanged=saved.status===visit.status&&saved.assigned_to===visit.assigned_to;
      setVisit(saved);setPending(null);
      // An unchanged read confirms it is safe to retry the same action, not to switch actions.
      if(matched||!unchanged){setFailure(false);setNote('');}
      setMessage(matched?'Your update was saved.':unchanged?'The job still shows the earlier status. Review your note before trying again.':'This job changed. Review the saved status before taking another step.');
      onChanged();
    }catch{if(current())setError('Could not check the saved job. Your note is still here.');}
    finally{busy.current=false;if(current())setSaving(false);}
  };
  if(!isCurrent)return <section className="native-capability-section"><p role="alert">This job is no longer available in this workspace.</p><Link className="tap-link" to="/workspace">Back to Home</Link></section>;
  const purpose=inspectServiceRequest(visit);
  const failureNotes=visit.status==='FAILED'&&Array.isArray(visit.evidence) ? visit.evidence.flatMap(item => item?.type===evidenceType&&typeof item.reference==='string'&&item.reference.trim()?[item.reference]:[]) : [];
  const date=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):null;
  const start=date(visit.scheduled_start),end=date(visit.scheduled_end);
  return <section className="native-capability-section form-stack cp-field-visit" aria-labelledby="focused-visit-title">
    <nav aria-label="Service job navigation" className="button-row"><Link className="tap-link" to="/workspace">Back to Home</Link><Link className="tap-link" to="/workspace/capabilities/FIELD_SERVICE">All service & repair jobs</Link>{canManage&&<Link to={'/workspace/capabilities/FIELD_SERVICE?recordId='+encodeURIComponent(visit.id)+'&manageVisit=1'}>Manage job details</Link>}</nav>
    <div>
      <p className="muted">Service & repair job{assigned?' · Assigned to you':''}</p>
      <h2 id="focused-visit-title">{visit.title}</h2>
      <p>Status: {(s=>s.charAt(0).toUpperCase()+s.slice(1))(visit.status.replaceAll('_',' ').toLowerCase())}</p>
      <p><strong>Location:</strong> {displayedSite?<Link className="tap-link" to={'/workspace/capabilities/SITE_MANAGEMENT?siteId='+encodeURIComponent(displayedSite.id)}>{displayedSite.name}</Link>:(siteId?'Saved location details unavailable':'No location recorded')}{displayedSite?.address?' · '+displayedSite.address:''}</p>
      {hasPinnedSite&&displayedSite&&<a className="button button-light" href={siteDirectionsUrl(displayedSite.latitude,displayedSite.longitude)} target="_blank" rel="noopener noreferrer">Open directions in Google Maps</a>}
      {hasPinnedSite&&GOOGLE_MAPS_API_KEY&&<div className="button-row">
        <button type="button" className="button button-light" onClick={()=>{
          const next=!showRouteMap;
          setShowRouteMap(next);
          if(next&&!routeOrigin){
            if(pinnedSites.length>0) setRouteOrigin({lat:pinnedSites[0].latitude,lng:pinnedSites[0].longitude,label:pinnedSites[0].name});
          }
        }}>{showRouteMap?'Hide in-app directions':'Directions inside Enerlectra'}</button>
      </div>}
      {showRouteMap&&hasPinnedSite&&displayedSite&&GOOGLE_MAPS_API_KEY&&<div className="panel form-stack mt-2" aria-label="In-app directions">
        <div className="button-row">
          <button type="button" className="button button-light" disabled={originBusy} onClick={useDeviceLocation}>
            {originBusy?'Finding your location…':'Start from my location'}
          </button>
          {pinnedSites.length>0&&<label className="field-wrap">
            <span className="field-label">Or start from saved location</span>
            <select className="field" value={pinnedSites.find(s=>routeOrigin&&s.name===routeOrigin.label)?.id||''} onChange={event=>{
              const chosen=pinnedSites.find(s=>s.id===event.target.value);
              if(chosen){setRouteOrigin({lat:chosen.latitude,lng:chosen.longitude,label:chosen.name});setOriginError('');}
            }}>
              <option value="">Choose starting location…</option>
              {pinnedSites.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>}
        </div>
        {originError&&<small role="alert" className="text-amber-800">{originError}</small>}
        {routeOrigin ? (
          <InAppRouteMap
            title={'Directions to '+displayedSite.name}
            stops={[routeOrigin,{lat:displayedSite.latitude as number,lng:displayedSite.longitude as number,label:displayedSite.name}]}
            onClose={()=>setShowRouteMap(false)}
          />
        ) : (
          <p className="muted m-0">Tap “Start from my location” or pick a saved starting location above to view turn-by-turn directions without leaving Enerlectra.</p>
        )}
      </div>}
      <p><strong>Appointment:</strong> {start&&end?(start.split(', ')[0]===end.split(', ')[0]&&end.includes(', ')?start+'–'+end.split(', ').slice(1).join(', '):start+' to '+end):'No appointment set yet'}</p>
      {purpose&&<p><strong>What needs doing:</strong> {purpose}</p>}
      {visit.status==='FAILED'&&<div aria-label="Saved job outcome">
        {visit.outcome&&<p><strong>Recorded outcome:</strong> {visit.outcome}</p>}
        {failureNotes.map((entry,index)=><p key={index}><strong>Technician’s note:</strong> {entry}</p>)}
      </div>}
    </div>
    <div className="cp-field-visit-layout"><div className="cp-field-visit-action">
    {message&&<p role="status">{message}</p>}
    {error&&<p role="alert">{error}</p>}
    {assigned&&canWrite&&step&&<form className="panel form-stack" onSubmit={event=>void save(event)}>
      <h3>{step.label}</h3>
      <p>{step.statement}</p>
      <label className="field-wrap"><span className="field-label">{step.noteLabel}{noteNeeded?' *':' (optional)'}</span>
        <textarea className="field" rows={2} required={noteNeeded} maxLength={1000} value={note} disabled={saving||!!pending} onChange={event=>setNote(event.target.value)}/>
      </label>
      <div className="button-row">
        {pending?<button className="button button-light" type="button" disabled={saving} onClick={()=>void recheck()}>{saving?'Checking…':'Check saved status'}</button>
        :<button className="button button-dark" disabled={saving||!user||noteMissing}>{saving?'Saving…':step.label}</button>}
        {allowedFailure&&<button type="button" className="button button-light" disabled={saving||!!pending} onClick={()=>{setFailure(value=>!value);setNote('');}}>{failure?'Back to next step':'Could not complete this job'}</button>}
      </div>
    </form>}
    {visit.status==='OPEN'&&<p className="muted">This job is waiting for dispatch.</p>}
    {(visit.status==='IN_PROGRESS'||terminal.has(visit.status))&&<FieldServiceReport visit={visit} onChanged={onChanged}/>}
    {!step&&assigned&&canWrite&&allowedFailure&&<button type="button" className="button button-light" disabled={saving} onClick={()=>{setFailure(true);setNote('');}}>Could not complete this job</button>}
    </div>{activity}</div>
  </section>;
}
