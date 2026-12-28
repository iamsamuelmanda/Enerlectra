import ConnectTool from './ConnectTool';
import {useEffect,useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {apiPost,ApiRequestError,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';
import {listIntegrationSourceRecords,type IntegrationSourceRecord,type WorkspaceCapability,type WorkspaceCapabilityRegistryEntry,type WorkspaceConnectionStatus} from '@/lib/operational-api';
import {readGoogleSheetSnapshot} from '@/lib/google-sheet-range';
import GoogleSheetPickerWorkspace from './GoogleSheetPickerWorkspace';

export default function GoogleSheetWorkspace({scope,canRead,canManage,capabilities,connections,registry,onSyncComplete}:{
 scope:ApiWriteScope;canRead:boolean;canManage:boolean;capabilities:WorkspaceCapability[];connections:WorkspaceConnectionStatus[];
 registry?:WorkspaceCapabilityRegistryEntry[];
 onSyncComplete?:()=>Promise<unknown>|unknown;
}) {
 const [params]=useSearchParams(), selected=params.get('connection');
 const sheets=capabilities.filter(item=>item.key==='google.sheets');
 const capability=sheets.find(item=>selected?item.connectionId===selected:sheets.length===1);
 const selectedGoogle=selected && canManage ? connections.find(item=>item.connectionId===selected && item.providerKey==='GOOGLE_WORKSPACE' && item.status==='ACTIVE' && item.grantedRead):undefined;
 const availableEntry=registry?.find(e=>e.key==='google.sheets'&&e.enabled&&e.authorized&&e.connectionId===selectedGoogle?.connectionId&&
   (e.sheetsPicker===true||e.missingWorkflows.includes('SHEETS_RANGE_NOT_SYNCHRONIZED')));
 const connectionId=capability?.connectionId??(availableEntry?selectedGoogle?.connectionId:undefined);
 const pickerEnabled=canRead&&Boolean(connectionId&&registry?.some(e=>e.key==='google.sheets'&&e.enabled&&e.authorized&&e.connectionId===connectionId&&e.sheetsPicker===true));
 const needsRange=Boolean(selectedGoogle&&!availableEntry && registry?.some(item=>item.kind==='CONNECTED' && item.key==='google.sheets' && item.enabled && item.authorized &&
   item.connectionId===selectedGoogle.connectionId && item.readiness==='PARTIAL' && item.missingWorkflows.includes('SHEETS_RANGE_NOT_CONFIGURED')));
 const [record,setRecord]=useState<IntegrationSourceRecord|null>(null);
 const [phase,setPhase]=useState<'loading'|'ready'|'error'>('loading');
 const [attempt,setAttempt]=useState(0),[syncing,setSyncing]=useState(false);
 const [syncNotice,setSyncNotice]=useState(''),[syncError,setSyncError]=useState('');
 const [filter,setFilter]=useState('');
 const org=scope.organizationId;
 useEffect(()=>{
  if(!canRead||!connectionId||needsRange||pickerEnabled||getActiveOrganizationId()!==org)return;
  let current=true;
  setPhase('loading');setRecord(null);
  const fail=(error?:unknown)=>{if(current&&getActiveOrganizationId()===org)setPhase(error instanceof ApiRequestError && error.code==='GOOGLE_SHEETS_RANGE_NOT_SYNCHRONIZED'?'ready':'error');};
  void listIntegrationSourceRecords(connectionId,['google_sheets']).then(result=>{
   if(!current||getActiveOrganizationId()!==org)return;
   if(result.organizationId!==org||result.providerKey!=='GOOGLE_WORKSPACE'){fail();return;}
   setRecord(result.records.find(row=>row.resource_key==='google_sheets')??null);
   setPhase('ready');
  }).catch(fail);
  return()=>{current=false;};
 },[attempt,canRead,connectionId,needsRange,org,pickerEnabled]);
 async function sync() {
  if(!canRead||!canManage||!connectionId||syncing||getActiveOrganizationId()!==org)return;
  setSyncing(true);setSyncError('');setSyncNotice('');
  try {
    const result=await apiPost<{status:string}>('/integrations/connections/'+encodeURIComponent(connectionId)+'/sync?resource=google_sheets',{},scope);
    if(getActiveOrganizationId()!==org)return;
    if(result.status!=='SUCCEEDED'){
      setSyncError('Sync did not finish. The saved snapshot, if shown, may be out of date.');
      return;
    }
    await onSyncComplete?.();
    if(getActiveOrganizationId()!==org)return;
    setAttempt(x=>x+1);
    setSyncNotice('Sync completed. The saved rows are reloading.');
  } catch {
    if(getActiveOrganizationId()===org)setSyncError('Could not complete sync. Check the selected range and Google access, then try again.');
  } finally {setSyncing(false);}
 }
 if(pickerEnabled&&connectionId)return <GoogleSheetPickerWorkspace key={org+':'+connectionId} scope={scope} connectionId={connectionId} canManage={canManage} onUpdated={()=>void onSyncComplete?.()}/>;
 if(canRead&&needsRange)return <section className="cp-native-surface"><header className="page-title"><div><h1>Google Sheets</h1><p>Spreadsheet editing is not yet enabled for this workspace.</p></div></header><p>Once the connection is ready, you can choose a file and tab here without entering a link or cell range.</p></section>;
 if(!canRead||!connectionId)return <section className="cp-native-surface"><header className="page-title"><div><h1>Google Sheets</h1><p>No spreadsheet is open yet.</p></div></header><div className="panel"><p>{canManage?'Connect your Google account first. If spreadsheet editing is enabled, you can choose a file and tab inside Enerlectra.':'Ask the business owner to connect a spreadsheet.'}</p>{canManage&&<ConnectTool label="Connect Google" provider="GOOGLE_WORKSPACE" className="button button-dark"/>}</div></section>;
 const snapshot=record?readGoogleSheetSnapshot(record.current_normalized):null;
 const query=filter.trim().toLowerCase();
 const rows=snapshot?.rows.filter(row=>!query||row.values.some(cell=>String(cell??'').toLowerCase().includes(query)))??[];
 const observed=record?.last_seen_at?new Date(record.last_seen_at):null;
 return <section className="form-stack" aria-label="Google Sheets">
  <header><h1>Google Sheets</h1><p>Saved spreadsheet (read-only). Sheet values are reported information, not verified payments.</p></header>
  {canManage&&<div><button className="button button-light" type="button" disabled={syncing} onClick={()=>void sync()}>{syncing?'Syncing spreadsheet…':'Sync selected spreadsheet'}</button></div>}
  {syncNotice&&<p role="status">{syncNotice}</p>}{syncError&&<p role="alert">{syncError}</p>}
  {phase==='loading'?<p role="status">Loading saved rows…</p>:phase==='error'?<p role="alert">Couldn’t load the saved spreadsheet. <button className="text-link" type="button" onClick={()=>setAttempt(x=>x+1)}>Try again</button></p>:
   !snapshot?<p>{record?'This snapshot could not be read.':'No saved rows for this range yet.'} {canManage?'This is an existing saved spreadsheet connection. Ask the owner to enable the in-app editor.':'Ask an administrator to sync the selected range.'}</p>:
   <>
    <p>{[snapshot.sheetTitle,snapshot.range].filter(Boolean).join(' · ')}{observed&&!Number.isNaN(observed.getTime())&&<> · Last read <time dateTime={observed.toISOString()}>{observed.toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</time></>}</p>
    <label className="field-wrap"><span className="field-label">Find a row</span><input className="field" value={filter} onChange={e=>setFilter(e.target.value)} /></label>
    {rows.length===0?<p>{query?'No rows match. Try another value.':'No data rows were saved.'}</p>:
     <div style={{overflowX:'auto',maxWidth:'100%'}} role="region" aria-label="Synced spreadsheet rows" tabIndex={0}>
      <table><thead><tr>{snapshot.headers.map((header,index)=><th scope="col" key={index}>{header}</th>)}</tr></thead><tbody>
      {rows.map(row=><tr key={row.rowKey}>{snapshot.headers.map((_,index)=><td key={index}>{String(row.values[index]??'')}</td>)}</tr>)}
      </tbody></table>
     </div>}
   </>}
  {canManage&&<ConnectTool label="Manage spreadsheet connection" provider="GOOGLE_WORKSPACE"/>}
 </section>;
}
