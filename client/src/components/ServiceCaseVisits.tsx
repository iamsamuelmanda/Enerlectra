import { endAfterMove } from '@/lib/calendar-days';
import {AgreementCaseContact} from './AgreementOperatingRelationships';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import toast from 'react-hot-toast';
import {Link,useLocation,useNavigate} from 'react-router-dom';
import {arrangeServiceCaseVisit,listServiceCaseVisits,listSites,type Asset,type AssignableMember,type Customer,type NativeCapabilityRecord,type ServiceCaseCapability,type ServiceCaseVisitHistory,type Site} from '@/lib/operational-api';

import {ApiRequestError,getActiveOrganizationId} from '@/lib/api';
import {supabase} from '@/lib/supabase';
import {clearVisitRecovery,loadVisitRecovery,saveVisitRecovery,visitResumeSignInPath,visitRetryConfirmedNotSaved,type PendingVisit,type VisitForm,type VisitScope} from '@/lib/service-visit-recovery';

type Props={capability:ServiceCaseCapability;source:NativeCapabilityRecord;sites:Site[];assets:Asset[];customers?:Customer[];canReadSite?:boolean;members:AssignableMember[];canAssign:boolean;canManage:boolean;onChanged:()=>void};
const terminal=new Set(['COMPLETED','CANCELLED','FAILED']);
export default function ServiceCaseVisits({capability,source,sites,assets,customers=[],canReadSite=false,members,canAssign,canManage,onChanged}:Props){
 const mounted=useRef(true);
 const [userId,setUserId]=useState('');
 useEffect(()=>{
  mounted.current=true;let seenEvent=false;
  const {data:auth}=supabase.auth.onAuthStateChange((_event,session)=>{
   seenEvent=true;setUserId(session?.user.id??'');
  });
  void supabase.auth.getSession().then(({data})=>{if(mounted.current&&!seenEvent)setUserId(data.session?.user.id??'');}).catch(()=>{});
  return()=>{mounted.current=false;auth.subscription.unsubscribe();};
 },[]);
 const navigate=useNavigate(),dialog=useRef<HTMLDialogElement>(null),request=useRef<PendingVisit|null>(null),inFlight=useRef(false);
 const location=useLocation();
 const setupLink='/workspace/settings/capabilities?returnTo='+encodeURIComponent(location.pathname+location.search);
 const reauthLink=visitResumeSignInPath('/workspace/capabilities/'+capability,'?recordId='+encodeURIComponent(source.id),true);
 const organizationId=getActiveOrganizationId();
 const scope:VisitScope|null=userId&&organizationId?{userId,organizationId,capability,recordId:source.id}:null;
 const scopeKey=scope?JSON.stringify(scope):'';
 const editingScope=useRef('');
 const [history,setHistory]=useState<ServiceCaseVisitHistory|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[page,setPage]=useState(1),[reload,setReload]=useState(0);
 const [purpose,setPurpose]=useState(''),[siteId,setSiteId]=useState(''),[assignedTo,setAssignedTo]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState('');
 const [saving,setSaving]=useState(false),[slow,setSlow]=useState(false),[saveError,setSaveError]=useState(''),[uncertain,setUncertain]=useState(false);
 const [offline,setOffline]=useState(!navigator.onLine),[needsSignIn,setNeedsSignIn]=useState(false),[stored,setStored]=useState(false),[fieldErrors,setFieldErrors]=useState<Partial<Record<keyof VisitForm,string>>>({});
 const savedSite=typeof source.site_id==='string'?source.site_id:assets.find(item=>item.id===source.asset_id)?.site_id||'';
 const [lookedUpSite,setLookedUpSite]=useState<{organizationId:string;record:Site}|null>(null);
 const hasSavedSite=sites.some(site=>site.id===savedSite);
 useEffect(()=>{
  if(!canReadSite||!organizationId||!savedSite||hasSavedSite)return;
  let current=true;
  void listSites({recordId:savedSite,pageSize:1}).then(result=>{
   const record=result.sites.find(item=>item.id===savedSite);
   if(current&&record&&getActiveOrganizationId()===organizationId)setLookedUpSite({organizationId,record});
  }).catch(()=>{});
  return()=>{current=false;};
 },[canReadSite,organizationId,savedSite,hasSavedSite]);
 const exactSite=canReadSite&&!hasSavedSite&&lookedUpSite?.organizationId===organizationId&&lookedUpSite?.record.id===savedSite?lookedUpSite.record:null;
 const locations=[...sites,...(exactSite?[exactSite]:[])].filter(site=>site.status==='ACTIVE'&&(!source.customer_id||!site.customer_id||site.customer_id===source.customer_id));
 const inheritedLocation=locations.find(site=>site.id===savedSite)?.name;
 // When the customer has exactly one site of their own, choose it for them.
 const customerSites=source.customer_id?locations.filter(site=>site.customer_id===source.customer_id):[];
 const customerOnlySite=customerSites.length===1?customerSites[0].id:'';
 const inheritedCustomer=customers.find(item=>item.id===source.customer_id)?.name;
 const equipment=assets.find(item=>item.id===source.asset_id);
 const inheritedEquipment=equipment?[equipment.asset_type,equipment.manufacturer,equipment.model,equipment.serial_number].filter(Boolean).join(' · '):'';
 const selectedLocation=savedSite||siteId;
 const form={purpose,siteId:selectedLocation,assignedTo,start,end};
 const recovery=scope&&history?.canCreate?loadVisitRecovery(scope):null;
 useEffect(()=>{
  const online=()=>{setOffline(false);setReload(v=>v+1);};
  const disconnected=()=>setOffline(true);
  window.addEventListener('online',online);window.addEventListener('offline',disconnected);
  return()=>{window.removeEventListener('online',online);window.removeEventListener('offline',disconnected);};
 },[]);
 useEffect(()=>{
  let current=true;
  setHistory(null);setLoading(true);setError('');
  if(offline){setLoading(false);return;}
  void listServiceCaseVisits(capability,source.id,page).then(result=>{
   if(current&&(!result.available||result.organizationId===organizationId))setHistory(result);
  }).catch(()=>{if(current)setError('Related visits could not be loaded.');}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[capability,source.id,source.updated_at,page,reload,organizationId,offline]);
 useEffect(()=>{
  if(editingScope.current&&editingScope.current!==scopeKey){
   dialog.current?.close();editingScope.current='';request.current=null;
   setPurpose('');setSiteId('');setAssignedTo('');setStart('');setEnd('');setUncertain(false);setNeedsSignIn(false);setStored(false);
  }
 },[scopeKey]);
 const persist=(next:VisitForm,pending:PendingVisit|null=request.current)=>{
  if(!scope||editingScope.current!==scopeKey||getActiveOrganizationId()!==scope.organizationId)return false;
  return saveVisitRecovery(scope,{form:next,pending});
 };
 const change=(field:keyof VisitForm,value:string)=>{
  const setters={purpose:setPurpose,siteId:setSiteId,assignedTo:setAssignedTo,start:setStart,end:setEnd};
  const moved=field==='start'?{end:endAfterMove(form.start,value,form.end)}:{};
  setters[field](value);if(moved.end)setEnd(moved.end);setFieldErrors(old=>({...old,[field]:undefined,...(field==='start'?{end:undefined}:{})}));
  setStored(persist({...form,[field]:value,...moved}));
 };
 const openVisit=(id:string)=>{dialog.current?.close();navigate('/workspace/capabilities/FIELD_SERVICE?recordId='+encodeURIComponent(id));};
 const openForm=()=>{
  if(!scope||!history?.canCreate)return;
  const isSameForm=editingScope.current===scopeKey;
  editingScope.current=scopeKey;
  const restored=loadVisitRecovery(scope);
  if(!restored&&isSameForm){dialog.current?.showModal();return;}
  request.current=restored?.pending??null;
  setPurpose(restored?.form.purpose??'');setSiteId(restored?.form.siteId||savedSite||customerOnlySite);setAssignedTo(restored?.form.assignedTo??'');
  setStart(restored?.form.start??'');setEnd(restored?.form.end??'');
  setStored(!!restored);setSaveError('');setNeedsSignIn(false);setUncertain(!!request.current);setFieldErrors({});
  dialog.current?.showModal();
 };
 const discard=()=>{
  if(!scope||inFlight.current||request.current)return;
  clearVisitRecovery(scope);editingScope.current='';setStored(false);dialog.current?.close();
 };
 const submit=async(event:FormEvent)=>{
  event.preventDefault();
  if(inFlight.current||offline||needsSignIn||!scope||scopeKey!==editingScope.current)return;
  const wasPending=!!request.current;
  if(!request.current){
   const fields:typeof fieldErrors={};
   if(!purpose.trim())fields.purpose='Describe what this visit should achieve.';
   if(!selectedLocation||!locations.some(site=>site.id===selectedLocation))fields.siteId='Choose an active location.';
   if(end&&(!start||Date.parse(end)<=Date.parse(start)))fields.end='The end must be after the start.';
   if(Object.keys(fields).length){
    setFieldErrors(fields);const name=Object.keys(fields)[0];
    dialog.current?.querySelector<HTMLElement>('[name="'+name+'"]')?.focus();return;
   }
   request.current={id:crypto.randomUUID(),payload:{purpose:purpose.trim(),siteId:selectedLocation,...(assignedTo?{assignedTo}:{}),...(start?{scheduledStart:new Date(start).toISOString()}:{}),...(end?{scheduledEnd:new Date(end).toISOString()}:{} )}};
  }
  const pending=request.current;
  setStored(persist(form,pending));
  inFlight.current=true;setSaving(true);setSaveError('');setSlow(false);
  const timer=window.setTimeout(()=>{if(mounted.current)setSlow(true);},3500);
  try{
   const result=await arrangeServiceCaseVisit(capability,source.id,pending.id,pending.payload,{...scope,timeoutMs:15000});
   if(result.organizationId!==scope.organizationId||result.visit.id!==pending.id)throw new Error('Could not verify the saved visit.');
   clearVisitRecovery(scope);
   if(!mounted.current||editingScope.current!==scopeKey||getActiveOrganizationId()!==scope.organizationId)return;
   request.current=null;setStored(false);setUncertain(false);dialog.current?.close();onChanged();
   toast.success('Visit saved. Review the appointment in Service & repair jobs.');
   navigate('/workspace/capabilities/FIELD_SERVICE?recordId='+encodeURIComponent(result.visit.id));
  }catch(failure){
   if(!mounted.current||editingScope.current!==scopeKey)return;
   const err=failure instanceof ApiRequestError?failure:null;
   const confirmedNotSaved=err!==null&&visitRetryConfirmedNotSaved(err.status,err.code);
   if(err?.status===401){setNeedsSignIn(true);setSaveError('Sign in again to continue on this case.');}
   else if(err?.status===403){setSaveError('Your role can’t arrange this service visit. Ask an administrator to check your Service & repair jobs and case access.');}
   else if(err?.code==='REQUEST_SCOPE_CHANGED'){setSaveError('The account or organisation changed. Reopen the case in the original workspace.');}
   else if(err?.status===422&&(!wasPending||confirmedNotSaved)){
    const field=err.code==='SERVICE_VISIT_PURPOSE_REQUIRED'?'purpose':err.code?.includes('LOCATION')?'siteId':err.code?.includes('SCHEDULE')?'end':err.code?.includes('TECHNICIAN')?'assignedTo':null;
    const message=err.message.replace(/\s*\([A-Z_]+\)$/,'');
    if(field){
     setFieldErrors({[field]:message});
     // The input is disabled until React commits the cleared saving/uncertain state.
     window.requestAnimationFrame(()=>{if(editingScope.current===scopeKey&&dialog.current?.open)dialog.current.querySelector<HTMLElement>('[name="'+field+'"]')?.focus();});
    }
    else setSaveError(message);
   }else if(err?.status===409){setSaveError(err.message.replace(/\s*\([A-Z_]+\)$/,''));}
   else setSaveError('We couldn’t confirm the save. Check your connection and retry this same request.');
   const maybeSaved=!confirmedNotSaved&&(wasPending||!err||err.status>=500||[408,425,429].includes(err.status)||err.code==='SERVICE_VISIT_REQUEST_CONFLICT');
   if(!maybeSaved){request.current=null;setStored(persist(form,null));}
   setUncertain(maybeSaved);
   if(!err||err.status!==401){setPage(1);setReload(value=>value+1);}
  }finally{
   window.clearTimeout(timer);inFlight.current=false;
   if(mounted.current){setSaving(false);setSlow(false);}
  }
 };
 const active=history?.visits.find(item=>!terminal.has(item.visit.status));
 const alreadySaved=!!recovery?.pending&&history?.visits.some(item=>item.visit.id===recovery.pending?.id);
 const errorId=(field:keyof VisitForm)=>'visit-'+source.id+'-'+field;
 const invalid=(field:keyof VisitForm)=>({name:field,'aria-invalid':!!fieldErrors[field],'aria-describedby':fieldErrors[field]?errorId(field):undefined});
 const fieldError=(field:keyof VisitForm)=>fieldErrors[field]?<small role="alert" id={errorId(field)}>{fieldErrors[field]}</small>:null;
 return <section className="panel form-stack" aria-label="Related service & repair visits">
  <div><h4>Service & repair visits</h4><p className="muted">Book a repair or service visit from this case and review its progress here. Completing a visit does not close the case.</p></div>
  {offline?<p role="status">You’re offline. Reconnect to check related visits. An open form can still keep your notes in this tab.</p>:loading?<p role="status" className="muted">Loading related visits…</p>:error?<div role="alert"><p>{error}</p><button type="button" className="button button-light" onClick={()=>setReload(value=>value+1)}>Try again</button></div>:!history?.available?<div><p className="muted">{history?.reason==='NOT_ENABLED'?'Service & repair jobs need to be enabled before this case can have a service visit.':'Ask a team member with access to locations and service & repair jobs to review related visits.'}</p>{canManage&&history?.reason==='NOT_ENABLED'&&<Link className="button button-light" to={setupLink}>Set up Service & repair jobs</Link>}</div>:<>
   {history.visits.length===0?<p className="muted">No service visits have been booked from this case.</p>:<div className="native-work-list">{history.visits.map(item=><article key={item.visit.id}><div className="native-work-main"><b>{item.visit.title}</b><small>{item.visit.status.replaceAll('_',' ').toLowerCase()}{item.visit.scheduled_start?' · '+new Date(item.visit.scheduled_start).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):' · Appointment not scheduled'}</small>{item.visit.outcome&&<p>{item.visit.outcome}</p>}</div><button className="button button-light" type="button" onClick={()=>openVisit(item.visit.id)}>Open job</button></article>)}</div>}
   {(history.total??0)>20&&<div className="button-row"><button type="button" className="button button-light" disabled={page===1} onClick={()=>setPage(value=>value-1)}>Newer visits</button><span>Page {page}</span><button type="button" className="button button-light" disabled={page*20>=(history.total??0)} onClick={()=>setPage(value=>value+1)}>Older visits</button></div>}
   {history.canCreate&&scope&&recovery&&!alreadySaved&&(!active||recovery.pending)&&<button type="button" className="button button-light" onClick={openForm}>{recovery.pending?'Continue checking your visit':'Resume unsaved visit'}</button>}
   {history.canCreate&&scope&&!active&&!recovery&&<button type="button" className="button button-dark" onClick={openForm}>Book service or repair</button>}
   {alreadySaved&&recovery?.pending&&<button type="button" className="button button-light" onClick={()=>{if(scope)clearVisitRecovery(scope);openVisit(recovery.pending!.id);}}>Open the job you saved</button>}
   {active&&<p className="muted">A service job is already open. Review its appointment or outcome before arranging another.</p>}
  </>}
  <dialog className="service-visit-dialog" ref={dialog} aria-labelledby={'service-visit-title-'+source.id} onCancel={event=>{if(saving)event.preventDefault();}}>
   <form noValidate className="form-stack" onSubmit={event=>void submit(event)}>
    <h3 id={'service-visit-title-'+source.id}>Book service or repair</h3><p className="muted">We’ll use the details already on this case. Saving the job does not dispatch a technician.</p>
    {(inheritedCustomer||inheritedEquipment)&&<dl>{inheritedCustomer&&<div><dt>Customer</dt><dd>{inheritedCustomer}</dd></div>}{inheritedEquipment&&<div><dt>Equipment</dt><dd>{inheritedEquipment}</dd></div>}</dl>}
    <label className="field-wrap"><span className="field-label">What needs servicing or repairing? *</span><textarea {...invalid('purpose')} className="field" rows={3} required maxLength={2000} value={purpose} disabled={saving||uncertain} onChange={event=>change('purpose',event.target.value)}/>{fieldError('purpose')}</label>
    {savedSite?<div><b>Location</b><p>{inheritedLocation||'Case location not available to this view'}</p>{fieldError('siteId')}</div>:<label className="field-wrap"><span className="field-label">Location *</span><select {...invalid('siteId')} className="field" required value={siteId} disabled={saving||uncertain} onChange={event=>change('siteId',event.target.value)}><option value="">Choose a location</option>{locations.map(site=><option key={site.id} value={site.id}>{site.name}</option>)}</select>{fieldError('siteId')}{locations.length===0&&<small className="muted">This customer has no location yet. <Link to="/workspace/capabilities/SITE_MANAGEMENT">Add a location in Sites and equipment</Link>, then come back to this case. Your notes stay in this tab.</small>}</label>}
    {savedSite&&!locations.some(site=>site.id===savedSite)&&<p role="alert">The saved location is no longer active or available. Review the case location first.</p>}
    <p className="muted">Before dispatch, Service & repair jobs need an assigned technician and an appointment window. You can add those now or later.</p>
    <details open={assignedTo||start||end||fieldErrors.assignedTo||fieldErrors.end?true:undefined}><summary>Technician and appointment (optional now)</summary>
    {canAssign&&<label className="field-wrap"><span className="field-label">Assigned technician</span><select {...invalid('assignedTo')} className="field" value={assignedTo} disabled={saving||uncertain} onChange={event=>change('assignedTo',event.target.value)}><option value="">Assign later in Service & repair jobs</option>{members.map(member=><option key={member.actorId} value={member.actorId}>{member.label??member.name}</option>)}</select>{fieldError('assignedTo')}</label>}
    <div className="two-fields"><label className="field-wrap"><span className="field-label">Appointment starts</span><input className="field" type="datetime-local" value={start} disabled={saving||uncertain} onChange={event=>change('start',event.target.value)}/></label><label className="field-wrap"><span className="field-label">Appointment ends</span><input {...invalid('end')} className="field" type="datetime-local" value={end} disabled={saving||uncertain} onChange={event=>change('end',event.target.value)}/>{fieldError('end')}</label></div>
    </details>
    {!stored&&purpose.trim()&&<p className="muted">This browser hasn’t kept a recovery copy. Keep the form open until your visit is saved.</p>}
    {stored&&<p className="muted">Unsaved details are kept in this tab for up to 30 minutes. They aren’t shared with your team until saved.</p>}
    {offline&&<p role="status">You’re offline. Reconnect before saving.</p>}
    {saving&&<p role="status">{slow?'Still checking whether the job was saved. Don’t submit a second job.':'Saving your job…'}</p>}
    {saveError&&<p role="alert" className="auth-error">{saveError}</p>}
    {needsSignIn&&<Link to={reauthLink}>Sign in and return to this case</Link>}
    {uncertain&&<p className="muted">The result is not confirmed yet. Retrying uses the same request so it cannot create a duplicate job.</p>}
    {active&&<button className="button button-light" type="button" onClick={()=>openVisit(active.visit.id)}>Open existing job</button>}
    <div className="button-row"><button className="button button-dark" type="submit" disabled={saving||offline||needsSignIn||!scope}>{saving?'Confirming…':uncertain?'Retry this request':'Save job'}</button><button type="button" className="button button-light" disabled={saving} onClick={()=>dialog.current?.close()}>Close</button>{stored&&!uncertain&&!saving&&<button type="button" className="button button-light" onClick={discard}>Discard unsaved draft</button>}</div>
   </form>
  </dialog>
 <AgreementCaseContact key={capability+":"+source.id} capability={capability} id={source.id}/>
 </section>;
}
