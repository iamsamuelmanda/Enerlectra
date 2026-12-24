import { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ApiRequestError, getActiveOrganizationId } from '@/lib/api';
import { getOperationHistory, listAssets, listSites, type Asset, type OperationHistoryRecord, type Site } from '@/lib/operational-api';
import {SiteDetailsActions,SiteEquipment} from './SiteRecordActions';

const historyLabels:Record<string,string> = {
  WORK:'Work', SITE_MANAGEMENT:'Site inspection', INSTALLATION:'Installation', COMMISSIONING:'Commissioning',
  WARRANTY:'Warranty', MAINTENANCE:'Maintenance', FIELD_SERVICE:'Site visit', CUSTOMER_SUPPORT:'Customer support',
  REMOTE_SERVICE:'Remote service', MONITORING:'Monitoring', CONTRACT_MANAGEMENT:'Contract',
  PAYMENT_RECONCILIATION:'Payment reconciliation', COLLECTIONS:'Collections',
};
const directoryPath='/workspace/capabilities/SITE_MANAGEMENT';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type RecordState={kind:'site';record:Site}|{kind:'asset';record:Asset};
type HistoryState={phase:'loading'|'ready'|'error';rows:OperationHistoryRecord[]};
function historyPath(item:OperationHistoryRecord) {
  if(!Object.prototype.hasOwnProperty.call(historyLabels,item.source))return '';
  return item.source==='WORK'?'':'/workspace/capabilities/'+item.source+'?recordId='+encodeURIComponent(item.id);
}
const displayStatus=(status:string)=>status.toLowerCase().replaceAll('_',' ');
function formatDate(value:string) {
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'Date unavailable':date.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
}


export default function WorkspaceResourceRecord({kind,recordId,permissions,organizationId,canEdit=false}:{
  kind:'site'|'asset'; recordId:string; permissions:string[]; organizationId:string|null; canEdit?:boolean;
}) {
  const [record,setRecord]=useState<RecordState|null>(null);
  const [recordPhase,setRecordPhase]=useState<'loading'|'ready'|'missing'|'denied'|'error'>('loading');
  const [history,setHistory]=useState<HistoryState>({phase:'loading',rows:[]});
  const [recordRetry,setRecordRetry]=useState(0);
  const [historyRetry,setHistoryRetry]=useState(0);
  const heading=useRef<HTMLHeadingElement>(null);
  const canRead=permissions.includes(kind==='site'?'site.read':'asset.read');
  const valid=uuid.test(recordId);
  const label=kind==='site'?'Site':'Equipment';
  const exactRecord=record?.record.id===recordId&&record.record.organization_id===organizationId?record:null;
  useEffect(()=>{heading.current?.focus();},[]);
  useEffect(()=>{
    if(!canRead||!valid||!organizationId||organizationId!==getActiveOrganizationId())return;
    let current=true;
    setRecord(null);
    setRecordPhase('loading');
    setHistory({phase:'loading',rows:[]});
    const options={recordId,page:1,pageSize:1};
    const lookup: Promise<RecordState|null> = kind==='site'
      ?listSites(options).then(result=>{const row=result.sites.find(item=>item.id===recordId&&item.organization_id===organizationId);return row?{kind:'site',record:row}:null;})
      :listAssets(options).then(result=>{const row=result.assets.find(item=>item.id===recordId&&item.organization_id===organizationId);return row?{kind:'asset',record:row}:null;});
    void lookup.then(result=>{
      if(!current||organizationId!==getActiveOrganizationId())return;
      setRecord(result);
      setRecordPhase(result?'ready':'missing');
    }).catch(error=>{
      if(!current||organizationId!==getActiveOrganizationId())return;
      setRecordPhase(error instanceof ApiRequestError&&error.status===403?'denied':error instanceof ApiRequestError&&error.status===404?'missing':'error');
    });
    return()=>{current=false;};
  },[canRead,valid,kind,recordId,organizationId,recordRetry]);
  useEffect(()=>{
    if(!canRead||!exactRecord||!organizationId||organizationId!==getActiveOrganizationId())return;
    let current=true;
    setHistory({phase:'loading',rows:[]});
    void getOperationHistory(kind==='site'?{siteId:recordId}:{assetId:recordId}).then(result=>{
      if(!current||organizationId!==getActiveOrganizationId())return;
      if(result.organizationId!==organizationId||result.targetId!==recordId){setHistory({phase:'error',rows:[]});return;}
      setHistory({phase:'ready',rows:result.history});
    }).catch(()=>{if(current&&organizationId===getActiveOrganizationId())setHistory({phase:'error',rows:[]});});
    return()=>{current=false;};
  },[canRead,exactRecord,kind,recordId,organizationId,historyRetry]);

  const title=canRead&&valid&&exactRecord
    ?exactRecord.kind==='site'?exactRecord.record.name:[exactRecord.record.manufacturer,exactRecord.record.model].filter(Boolean).join(' ')||exactRecord.record.asset_type
    :label+' record';
  return <div className="native-capability">
    <Link className="back-link" to={directoryPath}><ArrowLeft size={15}/> Back to sites and assets</Link>
    <section className="native-capability-section">
      <div className="eyebrow">{label}</div>
      <h2 tabIndex={-1} ref={heading}>{title}</h2>
      {!canRead||recordPhase==='denied'?<p role="status">Your role cannot view this record. Ask your workspace administrator to review your access.</p>
        :!valid||recordPhase==='missing'?<p role="status">This record is not available in this workspace. Check the workspace or search again.</p>
        :recordPhase==='error'?<div role="alert"><p>Could not load this record.</p><button className="button button-light" type="button" onClick={()=>setRecordRetry(value=>value+1)}>Try again</button></div>
        :!exactRecord?<p role="status">Loading {label.toLowerCase()} record…</p>
        :<>
          <dl className="workspace-resource-facts">
            {exactRecord.kind==='site'
              ?<><div><dt>Address</dt><dd>{exactRecord.record.address||'Not recorded'}</dd></div><div><dt>Map pin</dt><dd>{exactRecord.record.latitude!=null&&exactRecord.record.longitude!=null?'Saved':'Not recorded'}</dd></div></>
              :<><div><dt>Equipment type</dt><dd>{exactRecord.record.asset_type}</dd></div><div><dt>Serial number</dt><dd>{exactRecord.record.serial_number||'Not recorded'}</dd></div></>}
            <div><dt>Status</dt><dd>{displayStatus(exactRecord.record.status)}</dd></div>
          </dl>
          {exactRecord.kind==='site'&&<><SiteDetailsActions site={exactRecord.record} permissions={permissions} canEdit={canEdit} onSaved={site=>setRecord({kind:'site',record:site})}/>
            {permissions.includes('asset.read')&&<SiteEquipment site={exactRecord.record}/>}</>}
          <div className="button-row">
            {exactRecord.record.customer_id&&permissions.includes('customer.read')&&<Link className="button button-light" to={'/workspace/customers/'+encodeURIComponent(exactRecord.record.customer_id)}>Open customer</Link>}
            {exactRecord.kind==='asset'&&exactRecord.record.site_id&&permissions.includes('site.read')&&<Link className="button button-light" to={directoryPath+'?siteId='+encodeURIComponent(exactRecord.record.site_id)}>Open site</Link>}
          </div>
          <h3>Recent activity</h3>
          {history.phase==='loading'?<p role="status">Loading activity…</p>
            :history.phase==='error'?<div role="alert"><p>Could not load activity.</p><button className="button button-light" type="button" onClick={()=>setHistoryRetry(value=>value+1)}>Try activity again</button></div>
            :history.rows.length===0?<p>No visible work or service activity is linked to this record yet.</p>
            :<ul className="workspace-resource-history">{history.rows.slice(0,10).map(item=>{
              const href=historyPath(item);
              return <li key={item.source+':'+item.id}>
                {href?<Link to={href}>{item.title}</Link>:<strong>{item.title}</strong>}
                <small>{[historyLabels[item.source]||item.source,displayStatus(item.status),formatDate(item.occurredAt)].join(' · ')}</small>
              </li>;
            })}</ul>}
        </>}
    </section>
  </div>;
}
