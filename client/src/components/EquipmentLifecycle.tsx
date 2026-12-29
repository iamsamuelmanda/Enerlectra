import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError, getActiveOrganizationId } from '@/lib/api';
import { arrangeServiceCaseVisit, getEquipmentLifecycle, openFaultCase, raiseFaultWarrantyClaim, recordFaultResolution, type EquipmentLifecycle as Lifecycle, type EquipmentReport } from '@/lib/operational-api';

const stageLabels:Record<string,string>={INSTALLED:'Installed',COMMISSIONED:'Commissioned',MONITORED:'Monitoring',MAINTENANCE:'Maintenance',WARRANTY:'Warranty',REPLACEMENT:'Service life'};
const evidenceLabels:Record<EquipmentReport['evidence'],string>={VERIFIED_TELEMETRY:'Verified reading',STAFF_OBSERVATION:'Staff report',CUSTOMER_REPORT:'Customer report'};
const channelLabels:Record<EquipmentReport['channel'],string>={MANUAL:'entered by staff',WHATSAPP:'by WhatsApp',WEBHOOK:'from the connected system',ADAPTER:'from the connected system'};
const when=(value:string|null)=>{if(!value)return '';const d=new Date(value);return Number.isNaN(d.getTime())?'':d.toLocaleString('en-GB',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});};
const recordPath=(source:string,id:string)=>'/workspace/capabilities/'+source+'?recordId='+encodeURIComponent(id);

function reportLine(report:EquipmentReport){
  const parts=[evidenceLabels[report.evidence]+' '+channelLabels[report.channel],when(report.observedAt),(report.occurrences??1)>1?'happened '+report.occurrences+' times':'',report.stoppedAt?'alarm stopped '+when(report.stoppedAt):'',report.status.toLowerCase().replaceAll('_',' ')];
  if(report.stale==='DELAYED')parts.push('arrived '+when(report.receivedAt)+', hours after it happened');
  if(report.stale==='OLDER_THAN_LATEST')parts.push('older than the latest report');
  return parts.filter(Boolean).join(' · ');
}

/** Where one unit of equipment stands and what to do next. It records work; it never controls equipment. */
export default function EquipmentLifecycle({assetId,organizationId,permissions=[]}:{assetId:string;organizationId:string;permissions?:string[]}){
  const [state,setState]=useState<{phase:'loading'|'ready'|'error';data:Lifecycle|null}>({phase:'loading',data:null});
  const [retry,setRetry]=useState(0);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState<{tone:'status'|'alert';text:string}|null>(null);
  const [fix,setFix]=useState<{open:boolean;outcome:string;evidence:string;amount:string;currency:string;borneBy:''|'WARRANTY'|'CUSTOMER'|'COMPANY'}>({open:false,outcome:'',evidence:'',amount:'',currency:'ZMW',borneBy:''});
  const canAct=permissions.includes('work.execute');
  const canAssign=permissions.includes('work.assign');
  const tomorrowNine=()=>{const d=new Date(Date.now()+86400000);d.setHours(9,0,0,0);const p=(n:number)=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T09:00';};
  const [visitAt,setVisitAt]=useState(tomorrowNine);
  async function act(run:()=>Promise<string>){
    setBusy(true);setNotice(null);
    try{const text=await run();setNotice({tone:'status',text});setFix(f=>({...f,open:false}));setRetry(v=>v+1);}
    catch(error){setNotice({tone:'alert',text:error instanceof ApiRequestError?error.message:'That did not save. Try again.'});}
    finally{setBusy(false);}
  }
  function saveFix(alertId:string){
    const amount=fix.amount.trim()===''?null:Number(fix.amount);
    if(!fix.outcome.trim()||!fix.evidence.trim()){setNotice({tone:'alert',text:'Say what fixed it and where the evidence is.'});return;}
    if(amount!==null&&(!Number.isFinite(amount)||amount<0||!fix.borneBy)){setNotice({tone:'alert',text:'Enter the cost and who paid it, or leave the cost empty.'});return;}
    void act(async()=>{await recordFaultResolution(alertId,{outcome:fix.outcome.trim(),evidence:[{type:'FIX_EVIDENCE',reference:fix.evidence.trim()}],cost:amount===null?null:{amount:Math.round(amount*100)/100,currency:fix.currency.trim().toUpperCase(),borneBy:fix.borneBy as 'WARRANTY'|'CUSTOMER'|'COMPANY'}});return 'Fix recorded.';});
  }
  useEffect(()=>{
    let current=true;
    setState({phase:'loading',data:null});
    void getEquipmentLifecycle(assetId).then(data=>{
      if(!current||organizationId!==getActiveOrganizationId())return;
      if(data.organizationId!==organizationId||data.asset.id!==assetId){setState({phase:'error',data:null});return;}
      setState({phase:'ready',data});
    }).catch(()=>{if(current)setState({phase:'error',data:null});});
    return()=>{current=false;};
  },[assetId,organizationId,retry]);
  if(state.phase==='loading')return <p role="status">Loading where this equipment stands…</p>;
  if(state.phase==='error'||!state.data)return <div role="alert"><p>Could not load where this equipment stands.</p><button className="button button-light" type="button" onClick={()=>setRetry(v=>v+1)}>Try again</button></div>;
  const d=state.data,next=d.nextAction;
  const nextHref=next?.recordId&&next.recordSource?recordPath(next.recordSource,next.recordId):'';
  return <section className="equipment-lifecycle" aria-labelledby="equipment-lifecycle-heading">
    <h3 id="equipment-lifecycle-heading">Where it stands</h3>
    {next?<div className="equipment-next-step" role="note">
      <div className="eyebrow">Ellie suggests</div>
      <strong>{next.text}</strong>
      <p>{next.reason}</p>
      {(d.possibleParts?.length??0)>0&&<><strong>Parts to take along</strong><ul>{d.possibleParts!.map(part=><li key={part.name}>{part.name}. {part.reason}{part.inStock===null?'':part.inStock>0?', '+part.inStock+' '+(part.unit??'')+' in stock':', none in stock'}</li>)}</ul></>}
      <div className="button-row">
        {canAct&&next.recordSource==='MONITORING'&&next.recordId&&next.kind==='OPEN_CASE'&&<button className="button" type="button" disabled={busy} onClick={()=>void act(async()=>{const r=await openFaultCase(next.recordId!);return r.duplicate?'Linked to the case already open for this equipment.':'Case opened for the customer.';})}>Open the case</button>}
        {canAct&&next.recordSource==='MONITORING'&&next.recordId&&next.kind==='RAISE_WARRANTY_CLAIM'&&<button className="button" type="button" disabled={busy} onClick={()=>void act(async()=>{const r=await raiseFaultWarrantyClaim(next.recordId!);return r.duplicate?'Linked to the open warranty claim.':'Warranty claim raised.';})}>Raise the claim</button>}
        {canAct&&next.recordSource==='MONITORING'&&next.recordId&&next.kind==='RECORD_RESOLUTION'&&!fix.open&&<button className="button" type="button" onClick={()=>setFix(f=>({...f,open:true}))}>Record the fix</button>}
        {nextHref&&<Link className="button button-light" to={nextHref}>Open</Link>}
      </div>
      {next.kind==='ARRANGE_VISIT'&&canAssign&&d.openCaseId&&d.suggestedTechnician&&<div className="equipment-visit-suggestion">
        <p><strong>Suggested technician: {d.suggestedTechnician.name}</strong><br/>{d.suggestedTechnician.reason}</p>
        <label>Visit time<input type="datetime-local" value={visitAt} onChange={e=>setVisitAt(e.target.value)}/></label>
        <button className="button" type="button" disabled={busy||!visitAt} onClick={()=>{const start=new Date(visitAt);if(Number.isNaN(start.getTime())){setNotice({tone:'alert',text:'Choose when the visit should start.'});return;}const tech=d.suggestedTechnician!;void act(async()=>{await arrangeServiceCaseVisit('CUSTOMER_SUPPORT',d.openCaseId!,crypto.randomUUID(),{purpose:('Repair: '+(d.openFault?.title??next.text)).slice(0,2000),assignedTo:tech.actorId,scheduledStart:start.toISOString(),scheduledEnd:new Date(start.getTime()+2*3600000).toISOString()});return 'Visit arranged with '+tech.name+'.';});}}>Arrange visit with {d.suggestedTechnician.name}</button>
      </div>}
      {fix.open&&next.recordId&&<form className="equipment-fix-form" onSubmit={event=>{event.preventDefault();saveFix(next.recordId!);}}>
        <label>What fixed it<textarea value={fix.outcome} maxLength={2000} onChange={e=>setFix(f=>({...f,outcome:e.target.value}))}/></label>
        <label>Evidence (visit report, photo or invoice reference)<input value={fix.evidence} maxLength={300} onChange={e=>setFix(f=>({...f,evidence:e.target.value}))}/></label>
        <div className="equipment-fix-cost">
          <label>Cost<input inputMode="decimal" value={fix.amount} onChange={e=>setFix(f=>({...f,amount:e.target.value}))}/></label>
          <label>Currency<input value={fix.currency} maxLength={3} onChange={e=>setFix(f=>({...f,currency:e.target.value}))}/></label>
          <label>Paid by<select value={fix.borneBy} onChange={e=>setFix(f=>({...f,borneBy:e.target.value as typeof f.borneBy}))}><option value="">Choose</option><option value="WARRANTY">Warranty</option><option value="CUSTOMER">Customer</option><option value="COMPANY">Your company</option></select></label>
        </div>
        <div className="button-row"><button className="button" type="submit" disabled={busy}>Save the fix</button><button className="button button-light" type="button" onClick={()=>setFix(f=>({...f,open:false}))}>Cancel</button></div>
      </form>}
    </div>:<p>Nothing needs doing on this equipment right now.</p>}
    {notice&&<p role={notice.tone}>{notice.text}</p>}
    <dl className="workspace-resource-facts">
      {d.stages.map(stage=><div key={stage.key}><dt>{stageLabels[stage.key]??stage.key}</dt><dd>{stage.detail}</dd></div>)}
    </dl>
    {d.resolved.length>0&&<>
      <h4>Past fixes</h4>
      <ul className="workspace-resource-history">{d.resolved.slice(0,5).map(item=><li key={item.id}>
        <strong>{item.title}</strong><small>{item.currency} {item.cost.toFixed(2)} · paid by {item.borneBy.toLowerCase()}</small>
      </li>)}</ul>
    </>}
    <h4>Reports</h4>
    {d.reports.length===0?<p>No reports about this equipment yet.</p>
      :<ul className="workspace-resource-history">{d.reports.slice(0,8).map(report=><li key={report.source+':'+report.id}>
        <Link to={recordPath(report.source,report.id)}>{report.title}</Link>
        <small>{reportLine(report)}</small>
      </li>)}</ul>}
  </section>;
}
