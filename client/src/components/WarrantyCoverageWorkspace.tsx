import {subscribeToVisibleRecordReads} from '@/lib/visible-record-revalidation';
import {getActiveOrganizationId} from '@/lib/api';
import ResourcePicker from './ResourcePicker';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { createWarrantyCoverage, createWorkItem, listWarrantyCoverages, type Asset, type WarrantyCoverage, type WorkCentreItem } from '@/lib/operational-api';
import CustomerMessageComposer from './CustomerMessageComposer';

type Props={canMessage?:boolean;coverageId?:string;assets:Asset[];canRead:boolean;canWrite:boolean;canCreateWork:boolean;onChanged:()=>void;onOpenWork:(item:WorkCentreItem)=>void};
const today=()=>new Date().toISOString().slice(0,10);
function coverageState(record:WarrantyCoverage){
  const now=today(),days=Math.ceil((Date.parse(record.ends_on+'T00:00:00Z')-Date.parse(now+'T00:00:00Z'))/86400000);
  if(record.status==='VOID')return 'Voided';
  if(record.starts_on>now)return 'Starts '+record.starts_on;
  if(record.ends_on<now)return 'Expired '+Math.abs(days)+' days ago';
  if(days<=30)return `Expires in ${days} days`;
  return 'Current';
}

export default function WarrantyCoverageWorkspace({canMessage=false,coverageId,assets,canRead,canWrite,canCreateWork,onChanged,onOpenWork}:Props){
  const [records,setRecords]=useState<WarrantyCoverage[]>([]),[busy,setBusy]=useState(false),[saving,setSaving]=useState(false);
  const [followupBusy,setFollowupBusy]=useState('');
  const [assetId,setAssetId]=useState(''),[policyReference,setPolicyReference]=useState(''),[coverageType,setCoverageType]=useState(''),[startsOn,setStartsOn]=useState(''),[endsOn,setEndsOn]=useState(''),[evidenceReference,setEvidenceReference]=useState('');
  const [loadedView,setLoadedView]=useState(''),[failedView,setFailedView]=useState('');
  const scope=getActiveOrganizationId();
  const view=JSON.stringify([scope,coverageId,canRead]);
  const latest=useRef(0),currentView=useRef(view);
  useLayoutEffect(()=>{currentView.current=view;},[view]);
  const hasCurrentRecords=loadedView===view,error=failedView===view;
  const load=useCallback(async(quiet=false)=>{
    if(!canRead||currentView.current!==view||getActiveOrganizationId()!==scope)return;
    const request=++latest.current;
    const current=()=>request===latest.current&&currentView.current===view&&getActiveOrganizationId()===scope;
    if(!quiet)setBusy(true);
    setFailedView('');
    try{
      const result=await listWarrantyCoverages(coverageId);
      if(current()){setRecords(result.coverages||[]);setLoadedView(view);}
    }catch{if(current())setFailedView(view);}
    finally{if(current())setBusy(false);}
  },[canRead,coverageId,scope,view]);
  useEffect(()=>{void load();return()=>{latest.current++;};},[load]);
  const visibleLoad=useRef(load);
  useLayoutEffect(()=>{visibleLoad.current=load;return()=>{visibleLoad.current=async()=>{};};},[load]);

  const editing=Boolean(assetId||policyReference||coverageType||startsOn||endsOn||evidenceReference);
  useEffect(()=>{
    if(!canRead)return;
    return subscribeToVisibleRecordReads({document,window,read:()=>load(true),isSafe:()=>!busy&&!saving&&!editing&&!followupBusy&&getActiveOrganizationId()===scope});
  },[canRead,busy,saving,editing,followupBusy,scope,load]);
  const save=async(event:FormEvent)=>{event.preventDefault();if(!assetId||!policyReference.trim()||!coverageType.trim()||!startsOn||!endsOn||!evidenceReference.trim())return;setSaving(true);try{await createWarrantyCoverage({assetId,policyReference:policyReference.trim(),coverageType:coverageType.trim(),startsOn,endsOn,evidenceReference:evidenceReference.trim()});toast.success('Equipment coverage saved.');setAssetId('');setPolicyReference('');setCoverageType('');setStartsOn('');setEndsOn('');setEvidenceReference('');await visibleLoad.current();onChanged();}catch(error){toast.error(error instanceof Error?error.message:'Could not save coverage');}finally{setSaving(false);}};
  const assetLabel=(id:string)=>{const asset=records.find(record=>record.asset_id===id)?.asset??assets.find(item=>item.id===id);return asset?[asset.asset_type,asset.manufacturer,asset.model,asset.serial_number].filter(Boolean).join(' · '):'Equipment record unavailable';};
  const createExpiryReview=async(record:WarrantyCoverage)=>{const state=coverageState(record);if(!canCreateWork||!(state.startsWith('Expires in')||state.startsWith('Expired')))return;setFollowupBusy(record.id);try{const asset=record.asset??assets.find(item=>item.id===record.asset_id);const result=await createWorkItem({title:`Review equipment coverage: ${assetLabel(record.asset_id)}`.slice(0,250),workType:'INVESTIGATE',priority:state.startsWith('Expired')?'HIGH':'NORMAL',description:`Review ${record.coverage_type} coverage policy ${record.policy_reference}, ending ${record.ends_on}. Policy evidence: ${record.evidence_reference}.`,customerId:asset?.customer_id||undefined,siteId:asset?.site_id||undefined,assetId:record.asset_id,dueAt:record.ends_on>today()?new Date(`${record.ends_on}T09:00:00.000Z`).toISOString():undefined,idempotencyKey:`warranty-coverage-review:${record.id}`});toast.success('Coverage review added to Work.');onOpenWork(result.work);}catch(error){toast.error(error instanceof Error?error.message:'Could not create coverage review work');}finally{setFollowupBusy('');}};
  return <section className="native-capability-section" aria-label="Equipment warranty coverage">
    <header><div><h3>Equipment coverage</h3></div></header>
    <p className="muted">Save each policy against registered equipment. Expiry dates are shown here and can be used when reviewing claims.</p>
    {!canRead&&<div className="notice">Equipment access is required to view warranty coverage records.</div>}
    {canRead&&!canWrite&&<div className="notice">Warranty work permission is required to manage these records.</div>}
    {canRead&&error&&<div className="notice" role="alert"><p>Couldn’t load coverage records.{hasCurrentRecords?' Showing previously loaded coverage.':''}</p><button className="button button-light" type="button" disabled={busy||saving} onClick={()=>void load(hasCurrentRecords)}>Try again</button></div>}
    {canRead&&(!hasCurrentRecords?(error?null:<p className="muted" role="status">Loading coverage records…</p>):records.length?<div className="native-work-list">{records.map(record=>{const state=coverageState(record);const reviewNeeded=state.startsWith('Expires in')||state.startsWith('Expired');return <article key={record.id}><div className="native-work-main"><b>{assetLabel(record.asset_id)}</b><small>{record.coverage_type} · {record.policy_reference} · {record.starts_on} to {record.ends_on}</small><small>{state} · Evidence: {record.evidence_reference}</small></div>{reviewNeeded&&canCreateWork&&<button className="button button-light" type="button" disabled={followupBusy===record.id} onClick={()=>void createExpiryReview(record)}>{followupBusy===record.id?'Adding…':'Create coverage review work'}</button>}{reviewNeeded&&<CustomerMessageComposer purpose="WARRANTY_COVERAGE_EXPIRY" sourceId={record.id} canSend={canMessage}/>}</article>})}</div>:<p className="muted">{coverageId?'This coverage record is unavailable.':'No equipment coverage saved yet.'}</p>)}
    {canWrite&&!coverageId&&<details><summary>Add equipment coverage</summary><form className="portfolio-report-form" onSubmit={event=>void save(event)}>
      <ResourcePicker kind="asset" label="Equipment" required value={assetId} initial={assets} canSearch={canRead} onChange={setAssetId}/>
      <div className="two-fields"><label className="field-wrap"><span className="field-label">Policy or warranty reference *</span><input className="field" maxLength={160} required value={policyReference} onChange={event=>setPolicyReference(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Coverage type *</span><input className="field" maxLength={100} required value={coverageType} onChange={event=>setCoverageType(event.target.value)} placeholder="e.g. parts, service, full cover"/></label></div>
      <div className="two-fields"><label className="field-wrap"><span className="field-label">Coverage starts *</span><input className="field" type="date" required value={startsOn} max={endsOn||undefined} onChange={event=>setStartsOn(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Coverage ends *</span><input className="field" type="date" required value={endsOn} min={startsOn||undefined} onChange={event=>setEndsOn(event.target.value)}/></label></div>
      <label className="field-wrap"><span className="field-label">Policy document or evidence reference *</span><input className="field" maxLength={300} required value={evidenceReference} onChange={event=>setEvidenceReference(event.target.value)}/></label>
      <button className="button button-dark" disabled={saving||!assetId||!policyReference.trim()||!coverageType.trim()||!startsOn||!endsOn||!evidenceReference.trim()}>{saving?'Saving…':'Save coverage'}</button>
    </form></details>}
  </section>;
}
