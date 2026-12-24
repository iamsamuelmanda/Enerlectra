import {useEffect,useRef,useState,type KeyboardEvent} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Plus,X,Search,FileSpreadsheet} from 'lucide-react';
import {apiGet,apiPost,ApiRequestError,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';
import type {PickerConfig} from '@/lib/google-sheet-picker-core';
import {chooseGoogleSpreadsheetFile,prepareSheetPicker} from '@/lib/google-sheet-picker';
import {subscribeToVisibleRecordReads} from '@/lib/visible-record-revalidation';
import './google-sheet-app.css';

type Tab={id:number;title:string};
type SavedFile={id:string;title:string;addedAt:string;openedAt:string|null};
type Library={organizationId:string;connectionId:string;files?:SavedFile[]};
type Sheet={id:string;title:string;tabs:Tab[];tab:Tab&{rowCount:number;columnCount:number};values:string[][];rowEnd:number;columnEnd:number;more:boolean};
type Live={organizationId:string;connectionId:string;canEdit:boolean;sheet:Sheet;readAt:string};
type Saved={organizationId:string;connectionId:string;saved:{id:string;tab:Tab;row:number;column:number;values:string[]}};
type Status={organizationId:string;connectionId:string;authorized:boolean;configuration:PickerConfig;accountHint:string};
type Busy='status'|'authorize'|'picker'|'open'|'save'|'remove'|'create'|null;
const attemptShape=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const columnName=(index:number)=>{let name='',n=index+1;while(n>0){const r=(n-1)%26;name=String.fromCharCode(65+r)+name;n=Math.floor((n-1)/26);}return name;};

export default function GoogleSheetPickerWorkspace({scope,connectionId,canManage,onUpdated}:{
 scope:ApiWriteScope;connectionId:string;canManage:boolean;onUpdated?:()=>void
}) {
 const url='/integrations/connections/'+encodeURIComponent(connectionId)+'/google/sheets-picker';
 const [params,setParams]=useSearchParams();
 const attempt=params.get('pickerAttempt'), returnResult=params.get('pickerResult');
 const [status,setStatus]=useState<Status|null>(null);
 const [files,setFiles]=useState<SavedFile[]>([]);
 const [sheet,setSheet]=useState<Sheet|null>(null),[canEdit,setCanEdit]=useState(false),[readAt,setReadAt]=useState('');
 const [busy,setBusy]=useState<Busy>('status');
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[ready,setReady]=useState(false);
 const [editing,setEditing]=useState<{row:number;column:number;value:string}|null>(null);
 const [newRow,setNewRow]=useState<string[]|null>(null);
 const [newFile,setNewFile]=useState<{title:string;columns:string[];requestId:string;uncertain?:boolean}|null>(null);
 const [search,setSearch]=useState('');
 const [newColumn,setNewColumn]=useState<string|null>(null);
 const [newTab,setNewTab]=useState<{title:string;requestId:string}|null>(null);

 const savingCell=useRef(false);
 const readEpoch=useRef(0), checking=useRef(false);
 const backgroundRead=useRef<()=>Promise<void>>(async()=>{});
 const editLocked=useRef(false);
 editLocked.current=Boolean(busy||editing||newRow||newColumn!==null||newTab||newFile||savingCell.current);
 const active=useRef(true),completed=useRef<string|null>(null),picker=useRef<AbortController|null>(null);
 const current=()=>active.current&&getActiveOrganizationId()===scope.organizationId;
 const belongs=(result:{organizationId:string;connectionId:string})=>result.organizationId===scope.organizationId&&result.connectionId===connectionId;
 function providerError(err:unknown) {
  const code=err instanceof ApiRequestError?err.code:'';
  return code==='SHEETS_PICKER_CREATE_UNCONFIRMED'?
   'Google did not confirm creation. Do not create it again. Choose spreadsheets to look for the new file.':
   code==='SHEETS_PICKER_CREATE_REQUEST_CONFLICT'?'This creation request changed. Check your spreadsheet list first.':
   code==='SHEETS_PICKER_TAB_NAME_EXISTS'?'A tab with that name already exists. Choose another name.':
   code==='SHEETS_PICKER_FILE_NOT_AUTHORIZED'?
   'This spreadsheet is not available to the Google account connected here. Add it again using that account.':
   code==='SHEETS_PICKER_IDENTITY_REJECTED'?
   'Google returned a different account. Connect the same Google account already linked to this workspace.':
   code==='SHEETS_PICKER_CELL_CHANGED'?
   'Someone changed this in Google Sheets a moment ago. The latest values are shown; try your change again.':
   code==='SHEETS_PICKER_GRANT_REQUIRED'?
   'Google Sheets needs to be connected again before spreadsheets can open.':
   'Google Sheets could not finish. Try again.';
 }
 async function load(open?:string) {
  const result=await apiGet<Library>(url,scope);
  if(!current()||!belongs(result))return;
  const list=result.files??[];
  setFiles(list);
  const target=open??sheet?.id??list[0]?.id??null;
  if(target&&list.some(f=>f.id===target))await openFile(target,undefined,undefined,true);
  else if(!list.length)setSheet(null);
 }
 async function refreshStatus(){
  const result=await apiGet<Status>(url+'/status',scope);
  if(current()&&belongs(result))setStatus(result);
 }
 useEffect(()=>{
  active.current=true;
  return ()=>{active.current=false;picker.current?.abort();picker.current=null;};
 },[]);
 useEffect(()=>{
  let pending=true;
  async function initial(){
   setBusy('status');setError('');
   try {
    if(canManage&&attempt&&attemptShape.test(attempt)&&!completed.current){
     completed.current=attempt;
     if(returnResult==='returned'){
      const result=await apiPost<Status>(url+'/complete',{attempt},scope);
      if(!belongs(result)||result.authorized!==true)throw new Error('Unconfirmed Google authorization');
     }
     if(current()&&pending){
      const next=new URLSearchParams(params);next.delete('pickerAttempt');next.delete('pickerResult');setParams(next,{replace:true});
      if(returnResult==='cancelled')setNotice('Google authorization was cancelled.');
     }
    }
    await Promise.all([canManage?refreshStatus():Promise.resolve(),load()]);
   } catch(err){
    if(current()&&pending){
     setError(providerError(err));
     if(canManage)await refreshStatus().catch(()=>undefined);
    }
   } finally { if(current()&&pending)setBusy(null); }
  }
  void initial();
  return()=>{pending=false;};
 // The connected account/tenant wrapper is keyed, and the return query is consumed once.
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[url,canManage]);
 useEffect(()=>{
  if(!status?.authorized)return;
  let pending=true;
  void prepareSheetPicker().then(()=>{if(pending)setReady(true);}).catch(()=>{if(pending)setError('Google Picker could not load.');});
  return()=>{pending=false;};
 },[status?.authorized]);

 async function openFile(fileId:string,sheetId?:number,rows?:number,quiet=false) {
  if(!current())return;
  ++readEpoch.current;
  if(!quiet){setBusy('open');setError('');setNotice('');}
  setEditing(null);setNewRow(null);setNewColumn(null);setNewTab(null);setSearch('');
  try{
   const result=await apiPost<Live>(url+'/live',{fileId,...(sheetId==null?{}:{sheetId}),...(rows?{rows}:{})},scope);
   if(current()&&belongs(result)){setSheet(result.sheet);setCanEdit(result.canEdit&&canManage);setReadAt(result.readAt);return result.sheet;}
  }catch(err){if(current())setError(providerError(err));}
  finally{if(current()&&!quiet)setBusy(null);}
 }
 // Locate the real end before offering the row form. Google returns sparse
 // values even when its grid has hundreds of unused rows; the ordinary read
 // remains bounded, and the user should not have to page through empty space.
 async function beginRow(){
  if(!sheet||!canEdit||busy||!current())return;
  const target=sheet.more?await openFile(sheet.id,sheet.tab.id,sheet.tab.rowCount):sheet;
  if(!target||!current())return;
  if(target.rowEnd<target.tab.rowCount){
   setError('This tab is too large to safely find the next free row. Choose a smaller tab.');return;
  }
  if(target.values.length>=target.tab.rowCount){setError('This tab has no empty rows left.');return;}
  const columns=Math.max(1,Math.min(target.columnEnd,target.values.reduce((max,row)=>Math.max(max,row.length),0)));
  setNewRow(Array.from({length:columns},()=>''));
 }
 async function authorize(){
  if(!canManage||busy||!current())return;
  setBusy('authorize');setNotice('');setError('');
  try{
   const result=await apiPost<{authorizationUrl:string}>(url+'/authorize',{},scope);
   const address=new URL(result.authorizationUrl);
   if(address.origin!=='https://accounts.google.com'||address.pathname!=='/o/oauth2/v2/auth')throw new Error();
   if(current())window.location.assign(address.href);
  }catch(err){ if(current()){setError(providerError(err));setBusy(null);} }
 }
 function pick(){
  if(!canManage||busy||!ready||!status?.authorized||!current())return;
  const controller=new AbortController();picker.current=controller;
  setBusy('picker');setNotice('');setError('');
  void chooseGoogleSpreadsheetFile(status.configuration,controller.signal,status.accountHint).then(async ids=>{
   if(!ids?.length||!current()||controller.signal.aborted)return;
   let added=0,failed=0,last='';
   for(const id of ids){
    try{const r=await apiPost<{organizationId:string;connectionId:string}>(url+'/files',{fileId:id},scope);if(belongs(r)){added++;last=id;}}
    catch{failed++;}
   }
   if(!current()||controller.signal.aborted)return;
   if(added){
    setNotice(added===1?'Spreadsheet added.':added+' spreadsheets added.');
    onUpdated?.();
    await load(last);
   }
   if(failed)setError(failed===1?'One spreadsheet could not be added. Choose it again with the Google account connected here.':failed+' spreadsheets could not be added.');
  }).catch(e=>{if(current()&&!controller.signal.aborted)setError(providerError(e));}).finally(()=>{
   if(current()&&!controller.signal.aborted)setBusy(null);
   if(picker.current===controller)picker.current=null;
  });
 }
 async function createWorkbook(){
  if(!canManage||busy||!status?.authorized||!newFile||newFile.uncertain||!current())return;
  const input={title:newFile.title.trim(),columns:newFile.columns.map(c=>c.trim()),requestId:newFile.requestId};
  if(!input.title||input.columns.some(c=>!c)||new Set(input.columns.map(c=>c.toLowerCase())).size!==input.columns.length){
   setError('Give the spreadsheet a name and each column a different name.');return;
  }
  setBusy('create');setError('');setNotice('');
  try{
   const result=await apiPost<{organizationId:string;connectionId:string;fileId:string}>(url+'/new',input,scope);
   if(!current()||!belongs(result)||typeof result.fileId!=='string')throw new Error('Unconfirmed spreadsheet');
   setNewFile(null);await load(result.fileId);
   if(current()){setNotice('Spreadsheet created in Google Sheets.');onUpdated?.();}
  }catch(err){
   if(current()){
    const known=err instanceof ApiRequestError?err.code:'';
    setError(known==='SHEETS_PICKER_INVALID_SELECTION'?'Check the spreadsheet and column names.':providerError(err));
    if(known!=='SHEETS_PICKER_INVALID_SELECTION')setNewFile(f=>f?{...f,uncertain:true}:f);
   }
  }finally{if(current())setBusy(null);}
 }
 async function createTab(){
  if(!sheet||!canEdit||!current()||busy||!newTab?.title.trim())return;
  const file=sheet.id;setBusy('create');setError('');setNotice('');
  try{
   const result=await apiPost<{organizationId:string;connectionId:string;tab:Tab}>(url+'/tabs',{fileId:file,title:newTab.title.trim(),requestId:newTab.requestId},scope);
   if(!current()||!belongs(result)||!Number.isInteger(result.tab?.id))throw new Error('Unconfirmed tab');
   setNewTab(null);await openFile(file,result.tab.id,undefined,true);if(current())setNotice('Tab added to the spreadsheet.');
  }catch(err){if(current())setError(providerError(err));}
  finally{if(current())setBusy(null);}
 }
 async function remove(fileId:string){
  if(!canManage||busy||!current())return;
  setBusy('remove');setError('');setNotice('');
  try{
   const result=await apiPost<Library>(url+'/files/remove',{fileId},scope);
   if(current()&&belongs(result)){
    const list=result.files??[];setFiles(list);setNotice('Removed from this list. The spreadsheet itself is unchanged in Google Drive.');
    if(sheet?.id===fileId){setSheet(null);if(list[0])await openFile(list[0].id,undefined,undefined,true);}
    onUpdated?.();
   }
  }catch(err){if(current())setError(providerError(err));}
  finally{if(current())setBusy(null);}
 }
 async function write(row:number,column:number,values:string[],expected:string[]){
  if(!sheet||!canEdit||!current()||savingCell.current)return false;
  savingCell.current=true;++readEpoch.current;
  setBusy('save');setError('');setNotice('');
  try{
   const result=await apiPost<Saved>(url+'/cells',{fileId:sheet.id,sheetId:sheet.tab.id,row,column,values,expected},scope);
   if(!current()||!belongs(result))return false;
   setSheet(prior=>{
    if(!prior||prior.id!==result.saved.id||prior.tab.id!==result.saved.tab.id)return prior;
    const next=prior.values.map(r=>[...r]);
    while(next.length<=row)next.push([]);
    result.saved.values.forEach((v,i)=>{next[row][column+i]=v;});
    return {...prior,values:next};
   });
   setNotice('Saved to Google Sheets.');
   return true;
  }catch(err){
   if(current()){setError(providerError(err));if(err instanceof ApiRequestError&&err.code==='SHEETS_PICKER_CELL_CHANGED')await openFile(sheet.id,sheet.tab.id,sheet.rowEnd,true);}
   return false;
  }finally{savingCell.current=false;if(current())setBusy(null);}
 }
 async function commitEdit(){
  if(!editing||!sheet)return;
  const before=sheet.values[editing.row]?.[editing.column]??'';
  const edit=editing;setEditing(null);
  if(edit.value!==before)await write(edit.row,edit.column,[edit.value],[before]);
 }
 function editKeys(event:KeyboardEvent<HTMLInputElement>){
  if(event.key==='Enter'){event.preventDefault();void commitEdit();}
  if(event.key==='Escape'){event.preventDefault();setEditing(null);}
 }

 // Revalidate the displayed sheet in the background without clearing search,
 // focus or unsaved inputs. A foreground edit/open invalidates older reads.
 backgroundRead.current=async()=>{
  if(!sheet||!current()||checking.current||editLocked.current)return;
  if(Date.now()-Date.parse(readAt)<30_000)return;
  const epoch=readEpoch.current, fileId=sheet.id, sheetId=sheet.tab.id;
  checking.current=true;
  try{
   const result=await apiPost<Live>(url+'/live',{fileId,sheetId,rows:sheet.rowEnd},scope);
   if(!current()||!belongs(result)||editLocked.current||readEpoch.current!==epoch)return;
   setSheet(prior=>prior?.id===fileId&&prior.tab.id===sheetId?result.sheet:prior);
   setReadAt(result.readAt);setCanEdit(result.canEdit&&canManage);
   setError(prior=>prior==='Could not check new changes. Your last loaded spreadsheet is still shown.'?'':prior);
  }catch(err){
   if(current()&&!editLocked.current&&readEpoch.current===epoch)setError(err instanceof ApiRequestError&&['SHEETS_PICKER_GRANT_REQUIRED','SHEETS_PICKER_FILE_NOT_AUTHORIZED'].includes(err.code??'')?providerError(err):'Could not check new changes. Your last loaded spreadsheet is still shown.');
  }finally{checking.current=false;}
 };
 useEffect(()=>{
  if(!sheet?.id)return;
  const tick=()=>{if(document.visibilityState==='visible')void backgroundRead.current();};
  const stop=subscribeToVisibleRecordReads({document,window,isSafe:()=>!editLocked.current,read:()=>backgroundRead.current()});
  const interval=window.setInterval(tick,60_000);
  return()=>{stop();window.clearInterval(interval);};
 },[sheet?.id,sheet?.tab.id,scope.organizationId]);
 const values=sheet?.values??[];
 const width=sheet?Math.max(1,Math.min(sheet.columnEnd,values.reduce((max,row)=>Math.max(max,row.length),0))):0;
 const matchingRows=values.slice(1).map((row,index)=>({row,rowIndex:index+1})).filter(({row})=>!search.trim()||row.some(cell=>cell.toLowerCase().includes(search.trim().toLowerCase())));
 const headers=Array.from({length:width},(_,i)=>(values[0]?.[i]??'').trim()||'Column '+columnName(i));
 const nextRow=values.length;
 const tabFull=sheet?nextRow>=sheet.tab.rowCount:true;
 const currentFile=files.find(f=>f.id===sheet?.id);
 return <section aria-label="Google Sheets" className="form-stack sheets-app">
  <header className="sheets-app-head">
   <h1>Google Sheets</h1>
   {canManage&&busy!=='status'&&(!status?.authorized?
    <button type="button" className="button" disabled={Boolean(busy)} onClick={()=>void authorize()}>Connect Google Sheets</button>:
    <div className="sheets-app-actions"><button type="button" className="button" disabled={!ready||Boolean(busy)} onClick={pick}><Plus size={16} aria-hidden="true"/>{busy==='picker'?'Opening Google Picker…':files.length?'Add spreadsheets':'Choose spreadsheets'}</button>
     <button type="button" className="button button-light" disabled={Boolean(busy)||Boolean(newFile)} onClick={()=>setNewFile({title:'',columns:['',''],requestId:crypto.randomUUID()})}><FileSpreadsheet size={16} aria-hidden="true"/>New spreadsheet</button></div>)}
  </header>
  {newFile&&<form className="sheets-app-create" aria-label="New spreadsheet" onSubmit={e=>{e.preventDefault();void createWorkbook();}}>
   <h2>New spreadsheet</h2>
   <label>Spreadsheet name<input required maxLength={150} value={newFile.title} disabled={Boolean(busy)||newFile.uncertain} onChange={e=>setNewFile({...newFile,title:e.target.value})}/></label>
   <p>What should each column be called? For example, Customer, Amount or Status.</p>
   <div className="sheets-column-form">{newFile.columns.map((label,index)=><label key={index}>Column name {index+1}<input required maxLength={100} value={label} disabled={Boolean(busy)||newFile.uncertain}
    onChange={e=>setNewFile({...newFile,columns:newFile.columns.map((c,i)=>i===index?e.target.value:c)})}/></label>)}</div>
   <div className="sheets-app-actions">
    <button type="button" className="button button-light" disabled={Boolean(busy)||newFile.uncertain||newFile.columns.length===26} onClick={()=>setNewFile({...newFile,columns:[...newFile.columns,'']})}>Add a column</button>
    <button type="button" className="button button-light" disabled={Boolean(busy)||newFile.uncertain||newFile.columns.length===1} onClick={()=>setNewFile({...newFile,columns:newFile.columns.slice(0,-1)})}>Remove last column</button></div>
   {newFile.uncertain?<p role="alert">Creation could not be confirmed. Close this form and choose spreadsheets to check whether it already exists.</p>:<button className="button" disabled={Boolean(busy)} type="submit">{busy==='create'?'Creating…':'Create spreadsheet'}</button>}
   <button type="button" className="button button-light" disabled={Boolean(busy)} onClick={()=>setNewFile(null)}>{newFile.uncertain?'Close':'Cancel'}</button>
  </form>}
  {busy==='status'&&<p role="status">Opening Google Sheets…</p>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  {busy!=='status'&&!files.length&&<p>{canManage?'Choose the spreadsheets this workspace should open. You can pick several at once.':'No spreadsheet has been shared to this workspace yet.'}</p>}
  {files.length>0&&<nav aria-label="Your spreadsheets" className="sheets-app-files">
   {files.map(f=><button key={f.id} type="button" className={'sheets-app-file'+(f.id===sheet?.id?' active':'')} aria-pressed={f.id===sheet?.id}
     disabled={busy==='open'} onClick={()=>void openFile(f.id)}>{f.title}</button>)}
  </nav>}
  {busy==='open'&&<p role="status">Reading the latest from Google Sheets…</p>}
  {sheet&&<section aria-label="Open spreadsheet" className="sheets-app-sheet">
   <div className="sheets-app-toolbar">
    <h2>{sheet.title}</h2>
    {canManage&&currentFile&&<button type="button" className="text-link" disabled={Boolean(busy)} onClick={()=>void remove(sheet.id)}>Remove from list</button>}
   </div>
   <div role="tablist" aria-label="Tabs" className="sheets-app-tabs">
    {sheet.tabs.map(tab=><button key={tab.id} type="button" role="tab" aria-selected={tab.id===sheet.tab.id} disabled={busy==='open'}
      onClick={()=>{if(tab.id!==sheet.tab.id)void openFile(sheet.id,tab.id);}}>{tab.title}</button>)}
   </div>
   {canEdit&&(newTab?<form className="sheets-app-newrow" aria-label="New tab" onSubmit={e=>{e.preventDefault();void createTab();}}>
    <label>Tab name<input required maxLength={100} value={newTab.title} disabled={Boolean(busy)} onChange={e=>setNewTab({...newTab,title:e.target.value})}/></label>
    <div className="sheets-app-newrow-actions"><button type="submit" className="button" disabled={Boolean(busy)}>Create tab</button><button type="button" className="button button-light" disabled={Boolean(busy)} onClick={()=>setNewTab(null)}>Cancel</button></div>
   </form>:<button type="button" className="button button-light" disabled={Boolean(busy)} onClick={()=>setNewTab({title:'',requestId:crypto.randomUUID()})}><Plus size={15} aria-hidden="true"/>New tab</button>)}
   <p className="sheets-app-meta">{canEdit?'Live from Google Sheets. Select a cell to change it.':'Live from Google Sheets.'}
    {readAt&&<> Updated {new Date(readAt).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}.</>}</p>
   <label className="sheets-app-search"><Search size={16} aria-hidden="true"/><input aria-label="Find in this spreadsheet" placeholder="Find a name, amount or record" value={search} onChange={e=>setSearch(e.target.value)}/></label>
   {!values.length?<p>This tab is empty. {canEdit?'Add your first column name to begin.':''}</p>:<div className="sheets-app-grid" role="region" tabIndex={0} aria-label="Spreadsheet rows">
    <table><thead><tr><th scope="col" className="sheets-app-rownum">#</th>{headers.map((h,i)=><th key={i} scope="col">{canEdit?
       (editing?.row===0&&editing.column===i?<input autoFocus aria-label={'Edit column '+h} value={editing.value} onChange={e=>setEditing({...editing,value:e.target.value})} onKeyDown={editKeys} onBlur={()=>void commitEdit()}/>:
        <button type="button" className="sheets-app-cell" aria-label={'Rename column '+h} disabled={Boolean(busy)} onClick={()=>setEditing({row:0,column:i,value:values[0]?.[i]??''})}>{h}</button>):h}</th>)}</tr></thead>
     <tbody>{matchingRows.map(({row,rowIndex})=>{return <tr key={rowIndex}><th scope="row" className="sheets-app-rownum">{rowIndex+1}</th>
      {Array.from({length:width},(_,c)=>{
       const value=row[c]??'';
       const isEditing=editing?.row===rowIndex&&editing.column===c;
       return <td key={c} className={canEdit?'editable':undefined}>
        {isEditing?<input autoFocus aria-label={'Edit '+headers[c]+', row '+(rowIndex+1)} value={editing.value}
          onChange={e=>setEditing({...editing,value:e.target.value})} onKeyDown={editKeys} onBlur={()=>void commitEdit()}/>:
         canEdit?<button type="button" className="sheets-app-cell" aria-label={headers[c]+', row '+(rowIndex+1)+': '+(value||'empty')}
          disabled={Boolean(busy)} onClick={()=>setEditing({row:rowIndex,column:c,value})}>{value}</button>:value}
       </td>;})}
     </tr>;})}</tbody></table>
   </div>}
   {!!values.length&&!matchingRows.length&&search.trim()&&<p role="status">No matching records in the loaded rows.</p>}
   {canEdit&&(newColumn!==null?<form className="sheets-app-newrow" aria-label="Add column" onSubmit={async e=>{
     e.preventDefault();if(!newColumn.trim())return;const column=values.length?width:0;
     if(await write(0,column,[newColumn.trim()],['']))setNewColumn(null);
    }}><label>Column name<input required maxLength={100} value={newColumn} onChange={e=>setNewColumn(e.target.value)}/></label>
    <div className="sheets-app-newrow-actions"><button className="button" type="submit" disabled={Boolean(busy)}>Save column</button><button type="button" className="button button-light" onClick={()=>setNewColumn(null)}>Cancel</button></div></form>:
    <button type="button" className="button button-light" disabled={Boolean(busy)||(values.length>0&&width>=sheet.columnEnd)} onClick={()=>setNewColumn('')}><Plus size={15} aria-hidden="true"/>Add a column</button>)}
   {sheet.more&&<button type="button" className="button button-light" disabled={Boolean(busy)} onClick={()=>void openFile(sheet.id,sheet.tab.id,sheet.rowEnd+200)}>Show more rows</button>}
   {canEdit&&values.length>0&&width>0&&(newRow?<form className="sheets-app-newrow" aria-label="New row" onSubmit={async e=>{
     e.preventDefault();
     if(await write(nextRow,0,newRow,newRow.map(()=>'')))setNewRow(null);
    }}>
     {headers.map((h,i)=><label key={i}><span>{h}</span><input value={newRow[i]??''} onChange={e=>{const next=[...newRow];next[i]=e.target.value;setNewRow(next);}}/></label>)}
     <div className="sheets-app-newrow-actions">
      <button type="submit" className="button" disabled={Boolean(busy)||newRow.every(v=>!v.trim())}>{busy==='save'?'Saving…':'Save row'}</button>
      <button type="button" className="button button-light" onClick={()=>setNewRow(null)}><X size={15} aria-hidden="true"/>Cancel</button>
     </div>
    </form>:
    <button type="button" className="button button-light" disabled={Boolean(busy)||tabFull||(!sheet.more&&sheet.rowEnd<sheet.tab.rowCount)}
     title={tabFull?'This tab has no empty rows left.':!sheet.more&&sheet.rowEnd<sheet.tab.rowCount?'This tab is too large to safely find the next free row.':undefined}
     onClick={()=>void beginRow()}><Plus size={15} aria-hidden="true"/>Add a row</button>)}
  </section>}
  {canManage&&status?.authorized&&error.includes('connected again')&&<button type="button" className="text-link" disabled={Boolean(busy)} onClick={()=>void authorize()}>Reconnect Google Sheets</button>}
 </section>;
}
