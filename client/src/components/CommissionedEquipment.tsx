import {useEffect,useState,type FormEvent} from 'react';
import {apiGet,apiPost} from '@/lib/api';
import {getOrganizationContext,type Asset} from '@/lib/operational-api';

type Correction={id:string;revision:number;action:'WITHDRAW'|'RESTORE';reason:string;recorded_at:string;actor?:{display_name:string|null;email?:string|null}|null};
type EquipmentRecord={id:string;asset_id:string;recorded_at:string;revision:number;linkStatus:'ACTIVE'|'WITHDRAWN';correction:Correction|null;equipment:Pick<Asset,'asset_type'|'manufacturer'|'model'|'serial_number'>};
type Draft={recordId:string;action:Correction['action'];reason:string;expectedRevision:number;requestKey:string};
const label=(item:EquipmentRecord['equipment'])=>[item.manufacturer,item.model,item.asset_type].filter(Boolean).join(' ');
const message=(reason:unknown,fallback:string)=>reason instanceof Error?reason.message.replace(/\s+\([A-Z][A-Z0-9_]+\)$/,''):fallback;
const correctionLabel=(action:Correction['action'])=>action==='WITHDRAW'?'Removed from this acceptance':'Restored to this acceptance';
type Aftercare={warranty:boolean;policyReference:string;coverageType:string;months:string;evidenceReference:string;maintenance:boolean;maintenanceType:string;intervalDays:string};
const freshAftercare=():Aftercare=>({warranty:false,policyReference:'',coverageType:'Manufacturer warranty',months:'60',evidenceReference:'',maintenance:false,maintenanceType:'Preventive service',intervalDays:'90'});
const wholeNumber=(value:string,min:number,max:number)=>/^\d+$/.test(value)&&Number(value)>=min&&Number(value)<=max;
const endpoint=(runId:string)=>'/capability-operations/commissioning/'+encodeURIComponent(runId)+'/equipment';

function CorrectionHistory({runId,recordId}:{runId:string;recordId:string}){
 const [page,setPage]=useState(1),[retry,setRetry]=useState(0);
 const [data,setData]=useState<{corrections:Correction[];more:boolean}>(),[error,setError]=useState('');
 useEffect(()=>{
  let current=true;setData(undefined);setError('');
  apiGet<{corrections:Correction[];more:boolean}>(endpoint(runId)+'/'+encodeURIComponent(recordId)+'/corrections?page='+page)
   .then(result=>{if(current)setData(result);}).catch(reason=>{if(current)setError(message(reason,'Could not load the correction history.'));});
  return()=>{current=false;};
 },[runId,recordId,page,retry]);
 return <div className="form-stack" aria-label="Equipment correction history">
  {error?<div role="alert"><p>{error}</p><button className="button button-light" type="button" onClick={()=>setRetry(value=>value+1)}>Try again</button></div>:!data?<p role="status">Loading correction history…</p>:<>
   {data.corrections.length?<ol className="form-stack">{data.corrections.map(item=><li key={item.id} style={{overflowWrap:'anywhere'}}><b>{correctionLabel(item.action)}</b><p>{item.reason}</p><small>{item.actor?.display_name||item.actor?.email||'Team member'} · {new Date(item.recorded_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></li>)}</ol>:<p>No corrections have been recorded.</p>}
   {(page>1||data.more)&&<div className="button-row"><button className="button button-light" type="button" disabled={page===1} onClick={()=>setPage(value=>value-1)}>Newer corrections</button><button className="button button-light" type="button" disabled={!data.more} onClick={()=>setPage(value=>value+1)}>Older corrections</button></div>}
  </>}
 </div>;
}

export default function CommissionedEquipment({runId,siteId,assets,canRead,canWrite,canCorrect=false}: {
 runId:string;siteId:string;assets:Asset[];canRead:boolean;canWrite:boolean;canCorrect?:boolean;
}){
 const [result,setResult]=useState<{records:EquipmentRecord[];more:boolean}>();
 const [page,setPage]=useState(1),[revision,setRevision]=useState(0),[selected,setSelected]=useState('');
 const [error,setError]=useState(''),[saveError,setSaveError]=useState(''),[saving,setSaving]=useState(false),[notice,setNotice]=useState('');
 const [draft,setDraft]=useState<Draft|null>(null),[historyId,setHistoryId]=useState(''),[correctionError,setCorrectionError]=useState('');
 const [aftercare,setAftercare]=useState<Aftercare>(freshAftercare),[areas,setAreas]=useState<{warranty:boolean;maintenance:boolean}>({warranty:false,maintenance:false});
 useEffect(()=>{
  if(!canWrite)return;let current=true;
  // Aftercare is offered only for work areas this organisation has switched on.
  getOrganizationContext().then(result=>{if(current){const on=result.operatingContext.capabilities;setAreas({warranty:on.includes('WARRANTY'),maintenance:on.includes('MAINTENANCE')});}}).catch(()=>{});
  return()=>{current=false;};
 },[canWrite]);
 const setCare=(patch:Partial<Aftercare>)=>{setAftercare(value=>({...value,...patch}));setSaveError('');};
 const warrantyReady=!aftercare.warranty||(aftercare.policyReference.trim()!==''&&aftercare.coverageType.trim()!==''&&aftercare.evidenceReference.trim()!==''&&wholeNumber(aftercare.months,1,300));
 const maintenanceReady=!aftercare.maintenance||(aftercare.maintenanceType.trim()!==''&&wholeNumber(aftercare.intervalDays,1,365));
 useEffect(()=>{
  if(!canRead)return;
  let current=true;setResult(undefined);setError('');
  apiGet<{records:EquipmentRecord[];more:boolean}>(endpoint(runId)+'?page='+page)
   .then(data=>{if(current)setResult(data);})
   .catch(reason=>{if(current)setError(message(reason,'Could not load accepted equipment.'));});
  return()=>{current=false;};
 },[runId,canRead,page,revision]);
 const atSite=assets.filter(asset=>asset.site_id===siteId&&asset.status!=='RETIRED');
 const available=atSite.filter(asset=>!result?.records.some(record=>record.asset_id===asset.id));
 async function save(event:FormEvent){
  event.preventDefault();if(saving||!selected||!available.some(asset=>asset.id===selected)||!warrantyReady||!maintenanceReady)return;
  setSaving(true);setSaveError('');setNotice('');
  try{
   const body:Record<string,unknown>={assetId:selected};
   if(areas.warranty&&aftercare.warranty)body.warranty={policyReference:aftercare.policyReference.trim(),coverageType:aftercare.coverageType.trim(),months:Number(aftercare.months),evidenceReference:aftercare.evidenceReference.trim()};
   if(areas.maintenance&&aftercare.maintenance)body.maintenance={maintenanceType:aftercare.maintenanceType.trim(),intervalDays:Number(aftercare.intervalDays)};
   const saved=await apiPost<{duplicate:boolean;warrantyCoverage:unknown;maintenancePlan:unknown}>(endpoint(runId),body);
   const started=[saved.warrantyCoverage?'warranty cover started':'',saved.maintenancePlan?'servicing planned':''].filter(Boolean).join(' and ');
   setSelected('');setAftercare(freshAftercare());setNotice(saved.duplicate?'This equipment is already recorded.':'Equipment linked to the accepted commissioning results'+(started?', '+started:'')+'.');setPage(1);setRevision(value=>value+1);
  }catch(reason){setSaveError(message(reason,'Could not save the equipment. Your selection has been kept.'));}
  finally{setSaving(false);}
 }
 function startCorrection(record:EquipmentRecord){
  setDraft({recordId:record.id,action:record.linkStatus==='WITHDRAWN'?'RESTORE':'WITHDRAW',reason:'',expectedRevision:record.revision,requestKey:crypto.randomUUID()});setCorrectionError('');setNotice('');
 }
 async function saveCorrection(event:FormEvent){
  event.preventDefault();if(!draft||saving||draft.reason.trim().length<10)return;
  const current=result?.records.find(record=>record.id===draft.recordId);if(!current||current.revision!==draft.expectedRevision)return;
  setSaving(true);setCorrectionError('');setNotice('');
  try{
   const saved=await apiPost<{duplicate:boolean}>(endpoint(runId)+'/'+encodeURIComponent(draft.recordId)+'/corrections',{
    action:draft.action,reason:draft.reason.trim(),expectedRevision:draft.expectedRevision,requestKey:draft.requestKey,
   });
   setNotice(saved.duplicate?'This correction was already recorded. The current record has been reloaded.':draft.action==='WITHDRAW'?'Equipment link removed. The original record is kept in its history.':'Equipment link restored with your explanation.');
   setDraft(null);setRevision(value=>value+1);
  }catch(reason){setCorrectionError(message(reason,'Could not save the correction. Your explanation has been kept.'));}
  finally{setSaving(false);}
 }
 return <section className="panel form-stack" aria-label="Commissioned equipment">
  <h4>Accepted equipment</h4>
  <p className="muted">Connect equipment at this site to the accepted commissioning results.</p>
  {!canRead?<p>Equipment access is needed to view these records.</p>:error?<div role="alert"><p>{error}</p><button type="button" className="button button-light" onClick={()=>setRevision(value=>value+1)}>Try again</button></div>:!result?<p role="status">Loading equipment…</p>:<>
   {result.records.length?<ul className="form-stack">{result.records.map(record=>{
    const editing=draft?.recordId===record.id;
    const stale=editing&&draft.expectedRevision!==record.revision;
    const applicable=editing&&(draft.action==='WITHDRAW'?record.linkStatus!=='WITHDRAWN':record.linkStatus==='WITHDRAWN');
    return <li key={record.id} className="form-stack" style={{overflowWrap:'anywhere'}}>
     <div><b>{label(record.equipment)}</b><p>{record.linkStatus==='WITHDRAWN'?'Link removed from this acceptance':'Linked to this acceptance'}</p>{record.equipment.serial_number&&<p>Serial number: {record.equipment.serial_number}</p>}<small>Originally recorded {new Date(record.recorded_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div>
     {record.correction&&<div><p>{record.correction.reason}</p><small>{record.correction.actor?.display_name||record.correction.actor?.email||'Team member'} · {new Date(record.correction.recorded_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div>}
     <div className="button-row"><button className="button button-light" type="button" aria-expanded={historyId===record.id} onClick={()=>setHistoryId(value=>value===record.id?'':record.id)}>{historyId===record.id?'Hide correction history':'View correction history'}</button>{canCorrect&&!draft&&<button className="button button-light" type="button" disabled={saving} onClick={()=>startCorrection(record)}>{record.linkStatus==='WITHDRAWN'?'Restore equipment link':'Correct equipment link'}</button>}</div>
     {historyId===record.id&&<CorrectionHistory key={record.id+':'+record.revision} runId={runId} recordId={record.id}/>}
     {editing&&<form className="form-stack" onSubmit={event=>void saveCorrection(event)}>
      <h5>{draft.action==='WITHDRAW'?'Remove equipment from this acceptance':'Restore equipment to this acceptance'}</h5>
      <p className="muted">The correction keeps the original record and acceptance evidence.</p>
      <label className="field-wrap"><span className="field-label">Reason for this correction</span><textarea className="field" rows={3} minLength={10} maxLength={2000} required disabled={saving} value={draft.reason} onChange={event=>{const reason=event.target.value;setDraft(value=>value?{...value,reason,requestKey:crypto.randomUUID()}:value);setCorrectionError('');}}/></label>
      {stale&&<p role="alert">This record has changed. {applicable?'Review the latest status and reason above before using the latest record.':'The requested change is already reflected in the current status. Review the correction history before closing this form.'}</p>}
      {correctionError&&<p role="alert">{correctionError}</p>}
      <div className="button-row"><button className="button button-dark" type="submit" disabled={saving||stale||!applicable||draft.reason.trim().length<10}>{saving?'Saving…':draft.action==='WITHDRAW'?'Remove equipment link':'Restore equipment link'}</button><button className="button button-light" type="button" disabled={saving} onClick={()=>{setDraft(null);setCorrectionError('');}}>{stale&&!applicable?'Close correction':'Cancel correction'}</button>
       {correctionError&&<button className="button button-light" type="button" disabled={saving} onClick={()=>{setCorrectionError('');setRevision(value=>value+1);}}>Reload latest record</button>}
       {stale&&applicable&&<button className="button button-light" type="button" onClick={()=>{setDraft(value=>value?{...value,expectedRevision:record.revision,requestKey:crypto.randomUUID()}:value);setCorrectionError('');}}>Use latest record</button>}
      </div>
     </form>}
    </li>;
   })}</ul>:<p>No equipment has been linked to this acceptance yet.</p>}
   {(page>1||result.more)&&<div className="button-row"><button className="button button-light" type="button" disabled={page===1||saving||Boolean(draft)} onClick={()=>setPage(value=>value-1)}>Newer records</button><button className="button button-light" type="button" disabled={!result.more||saving||Boolean(draft)} onClick={()=>setPage(value=>value+1)}>Older records</button></div>}
   {canWrite&&!draft&&(available.length?<form className="form-stack" onSubmit={event=>void save(event)}>
    <label className="field-wrap"><span className="field-label">Equipment at this site</span><select className="field" value={selected} onChange={event=>{setSelected(event.target.value);setSaveError('');}} disabled={saving} required><option value="">Choose equipment</option>{available.map(asset=><option key={asset.id} value={asset.id}>{label(asset)}{asset.serial_number?' · '+asset.serial_number:''}</option>)}</select></label>
    {areas.warranty&&<fieldset className="form-stack"><legend className="field-label">Warranty</legend>
     <label className="settings-row"><span>Start warranty cover from the acceptance date</span><input type="checkbox" checked={aftercare.warranty} disabled={saving} onChange={event=>setCare({warranty:event.target.checked})}/></label>
     {aftercare.warranty&&<div className="two-fields">
      <label className="field-wrap"><span className="field-label">Warranty or policy reference *</span><input className="field" required maxLength={160} value={aftercare.policyReference} disabled={saving} onChange={event=>setCare({policyReference:event.target.value})}/></label>
      <label className="field-wrap"><span className="field-label">Cover type *</span><input className="field" required maxLength={100} value={aftercare.coverageType} disabled={saving} onChange={event=>setCare({coverageType:event.target.value})}/></label>
      <label className="field-wrap"><span className="field-label">Length (months) *</span><input className="field" type="number" min={1} max={300} step={1} required value={aftercare.months} disabled={saving} onChange={event=>setCare({months:event.target.value})}/></label>
      <label className="field-wrap"><span className="field-label">Where is the warranty document? *</span><input className="field" required maxLength={300} placeholder="e.g. Warranty card photo in the job folder" value={aftercare.evidenceReference} disabled={saving} onChange={event=>setCare({evidenceReference:event.target.value})}/></label>
     </div>}
    </fieldset>}
    {areas.maintenance&&<fieldset className="form-stack"><legend className="field-label">Servicing</legend>
     <label className="settings-row"><span>Plan regular servicing for this equipment</span><input type="checkbox" checked={aftercare.maintenance} disabled={saving} onChange={event=>setCare({maintenance:event.target.checked})}/></label>
     {aftercare.maintenance&&<div className="two-fields">
      <label className="field-wrap"><span className="field-label">Service type *</span><input className="field" required maxLength={100} value={aftercare.maintenanceType} disabled={saving} onChange={event=>setCare({maintenanceType:event.target.value})}/></label>
      <label className="field-wrap"><span className="field-label">Repeat every (days) *</span><input className="field" type="number" min={1} max={365} step={1} required value={aftercare.intervalDays} disabled={saving} onChange={event=>setCare({intervalDays:event.target.value})}/></label>
     </div>}
     {aftercare.maintenance&&<small className="muted">The first service is due {aftercare.intervalDays||'…'} days after the acceptance date.</small>}
    </fieldset>}
    {saveError&&<p role="alert">{saveError}</p>}<button type="submit" className="button button-dark" disabled={saving||!available.some(asset=>asset.id===selected)||!warrantyReady||!maintenanceReady}>{saving?'Saving…':'Link accepted equipment'}</button>
   </form>:<p className="muted">{atSite.length?'All listed equipment has a handover record. Review any corrections above.':'Register equipment at this site in Sites and equipment before adding it here.'}</p>)}
  </>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
