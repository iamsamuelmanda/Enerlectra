import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiGet, apiPost, apiPatch, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { subscribeToVisibleRecordReads } from '@/lib/visible-record-revalidation';
import './microsoft365.css';

type ScopeResult={organizationId:string};
const enc=encodeURIComponent;
const msPath=(id:string)=>'/microsoft/'+enc(id);
const settings='/workspace/settings/connections?microsoft=settings';
const errorText=(e:unknown)=>e instanceof Error?e.message:'Microsoft did not complete this request.';
const localDateTime=(value:string)=>(new Date(new Date(value).getTime()-new Date(value).getTimezoneOffset()*60000)).toISOString().slice(0,16);
const dateOnly=(value:Date)=>localDateTime(value.toISOString()).slice(0,10);
function useRead<T extends ScopeResult>(path:string|null,scope:ApiWriteScope,liveInterval=0,allow=true){
  const [data,setData]=useState<T|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(Boolean(path));
  const active=useRef(false),request=useRef<AbortController|null>(null),allowed=useRef(allow);
  allowed.current=allow;
  const read=useCallback(async()=>{
    if(!active.current||!path||request.current||getActiveOrganizationId()!==scope.organizationId)return;
    const controller=new AbortController();request.current=controller;
    try{const next=await apiGet<T>(path,scope,controller.signal);
      if(active.current&&!controller.signal.aborted&&next.organizationId===scope.organizationId&&getActiveOrganizationId()===scope.organizationId){setData(next);setError('');}}
    catch(e){if(active.current&&!controller.signal.aborted)setError(errorText(e));}
    finally{if(request.current===controller){request.current=null;if(active.current)setLoading(false);}}
  },[path,scope.organizationId,scope.userId]);
  useEffect(()=>{
    active.current=true;setData(null);setError('');setLoading(Boolean(path));void read();
    const unsubscribe=subscribeToVisibleRecordReads({document,window,read,isSafe:()=>allowed.current&&!request.current});
    const timer=liveInterval?window.setInterval(()=>{if(document.visibilityState==='visible'&&allowed.current)void read();},liveInterval):0;
    return()=>{active.current=false;request.current?.abort();request.current=null;unsubscribe();if(timer)window.clearInterval(timer);};
  },[read,liveInterval]);
  return {data,error,loading,read};
}
function Problem({error,retry}:{error:string;retry?:()=>unknown}){
  return error?<div role="alert" className="ms-problem"><p>{error}</p>{retry&&<button className="button button-light" onClick={()=>void retry()}>Try again</button>} <Link to={settings}>Connection settings</Link></div>:null;
}
function useWrite(scope:ApiWriteScope){
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const ref=useRef(false),live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const run=async(fn:()=>Promise<void>)=>{
    if(ref.current||getActiveOrganizationId()!==scope.organizationId)return;
    ref.current=true;setBusy(true);setNotice('');setError('');
    try{await fn();}catch(e){if(live.current)setError(errorText(e));}finally{ref.current=false;if(live.current)setBusy(false);}
  };
  return {busy,error,notice,setNotice,run};
}
type Email={id:string;subject:string;from:string;fromName:string;to:string[];when:string;preview:string;body:string;replyTo:string;hasAttachments:boolean};
type MailList=ScopeResult&{messages:Email[];incomplete:boolean;canSend:boolean};
type MailInput={to:string;subject:string;body:string;replyToId?:string};
const blankMail=():MailInput=>({to:'',subject:'',body:''});
async function sendAttempt(scope:ApiWriteScope,id:string,input:MailInput){
  // Remember only a content fingerprint and request key, never message content.
  const buffer=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)));
  const digest=Array.from(new Uint8Array(buffer)).map(n=>n.toString(16).padStart(2,'0')).join('');
  const key='enerlectra:outlook-send:'+scope.userId+':'+scope.organizationId+':'+id+':'+digest;
  let attempt=sessionStorage.getItem(key);
  if(!attempt){attempt=crypto.randomUUID();sessionStorage.setItem(key,attempt);}
  return {key,attempt};
}
function Outlook({id,scope}:{id:string;scope:ApiWriteScope}){
  const [folder,setFolder]=useState<'inbox'|'sent'>('inbox'),[selected,setSelected]=useState(''),[filter,setFilter]=useState(''),
    [compose,setCompose]=useState<MailInput|null>(null),[outcome,setOutcome]=useState('');
  const list=useRead<MailList>(msPath(id)+'/mail?folder='+folder,scope,30000);
  const detail=useRead<ScopeResult&{message:Email}>(selected?msPath(id)+'/mail/'+enc(selected)+'?folder='+folder:null,scope,0,!compose);
  const write=useWrite(scope);
  const selectFolder=(f:'inbox'|'sent')=>{setFolder(f);setSelected('');setCompose(null);setFilter('');};
  const reply=(message:Email)=>{setOutcome('');setCompose({to:message.replyTo,subject:/^re:/i.test(message.subject)?message.subject:'Re: '+message.subject,body:'',replyToId:message.id});};
  const send=async()=>{
    if(!compose||!compose.to.trim()||!compose.subject.trim()||!compose.body.trim())return;
    const input={...compose,to:compose.to.trim().toLowerCase(),subject:compose.subject.trim(),body:compose.body.trim()};
    await write.run(async()=>{
      const attempt=await sendAttempt(scope,id,input);
      const result=await apiPost<ScopeResult&{outcome:'ACCEPTED'|'REJECTED'|'UNKNOWN'}>(msPath(id)+'/mail/send',{...input,attemptId:attempt.attempt},scope);
      if(result.organizationId!==scope.organizationId)return;
      if(result.outcome==='ACCEPTED'){sessionStorage.removeItem(attempt.key);setCompose(null);setOutcome('Accepted by Microsoft. Delivery is not yet confirmed. Check the Sent folder for the message.');void list.read();}
      else if(result.outcome==='REJECTED'){sessionStorage.removeItem(attempt.key);setOutcome('Microsoft did not accept the email. Check the recipient and access before sending again.');}
      else setOutcome('Sending could not be confirmed. Check Sent before trying again. Repeating this request will check the same attempt, not send a second email.');
    });
  };
  const shown=(list.data?.messages??[]).filter(m=>(m.subject+' '+m.from+' '+m.preview).toLowerCase().includes(filter.toLowerCase()));
  return <>
    <p className="muted">Recent messages from the connected Microsoft business mailbox. Incoming mail updates automatically while this tool is open.</p>
    <div className="button-row"><button type="button" aria-pressed={folder==='inbox'} className={'button '+(folder==='inbox'?'button-dark':'button-light')} disabled={write.busy} onClick={()=>selectFolder('inbox')}>Inbox</button>
      <button type="button" aria-pressed={folder==='sent'} className={'button '+(folder==='sent'?'button-dark':'button-light')} disabled={write.busy} onClick={()=>selectFolder('sent')}>Sent</button>
      {list.data?.canSend&&<button type="button" className="button button-light" disabled={write.busy} onClick={()=>{setCompose(blankMail());setOutcome('');}}>Write email</button>}</div>
    {outcome&&<p role="status">{outcome}</p>}
    {compose&&<form className="panel form-stack" onSubmit={e=>{e.preventDefault();void send();}}>
      <h2>{compose.replyToId?'Reply to email':'New email'}</h2>
      <label>To<input className="field" type="email" required maxLength={254} readOnly={Boolean(compose.replyToId)} value={compose.to} onChange={e=>setCompose({...compose,to:e.target.value})}/></label>
      <label>Subject<input className="field" required maxLength={250} readOnly={Boolean(compose.replyToId)} value={compose.subject} onChange={e=>setCompose({...compose,subject:e.target.value})}/></label>
      <label>Message<textarea className="field" rows={7} required maxLength={20000} value={compose.body} onChange={e=>setCompose({...compose,body:e.target.value})}/></label>
      <Problem error={write.error}/><div className="button-row"><button type="submit" className="button button-dark" disabled={write.busy}>{write.busy?'Sending…':'Send email'}</button><button type="button" className="button button-light" disabled={write.busy} onClick={()=>setCompose(null)}>Cancel</button></div>
    </form>}
    <label className="field-wrap">Search recent email<input className="field" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Subject or sender"/></label>
    <Problem error={list.error} retry={list.read}/>
    <div className="ms-mail-grid"><div className="panel"><h2>{folder==='inbox'?'Recent inbox':'Recent sent email'}</h2>
      {list.loading&&!list.data?<p role="status">Opening email…</p>:!shown.length&&!list.error?<p>{filter?'No matching recent messages.':'No recent email.'}</p>:null}
      <ul className="ms-rows">{shown.map(m=><li key={m.id}><button className="ms-row" type="button" disabled={write.busy} aria-pressed={selected===m.id}
        onClick={()=>{setSelected(m.id);setCompose(null);}}><b>{m.fromName||m.from||m.to.join(', ')||'No sender'}</b><span>{m.subject||'(No subject)'}</span><small>{m.preview}</small></button></li>)}</ul>
      {list.data?.incomplete&&<p className="muted">Showing the latest 30 items in this folder.</p>}</div>
      {selected&&<article className="panel"><Problem error={detail.error} retry={detail.read}/>{detail.loading&&<p role="status">Opening message…</p>}
        {detail.data&&detail.data.message.id===selected&&<><h2>{detail.data.message.subject||'(No subject)'}</h2><p>From: {detail.data.message.from}</p><p>To: {detail.data.message.to.join(', ')}</p>
          <p className="ms-message">{detail.data.message.body||'No text body available.'}</p>{detail.data.message.hasAttachments&&<p className="muted">Attachments are available in your original Outlook mailbox.</p>}
          {folder==='inbox'&&list.data?.canSend&&detail.data.message.replyTo&&<button className="button button-dark" disabled={write.busy} onClick={()=>reply(detail.data!.message)}>Reply</button>}</>}
      </article>}
    </div>
  </>;
}
type FileItem={id:string;name:string;folder?:boolean;excel:boolean;size:number;modified:string;webUrl:string};
type FileList=ScopeResult&{selected:FileItem[];canChoose:boolean;canOpenExcel:boolean;files?:FileItem[];incomplete?:boolean};
function Files({id,scope,excel=false,onWorkbook}:{id:string;scope:ApiWriteScope;excel?:boolean;onWorkbook?:(file:FileItem)=>void}){
  const [browse,setBrowse]=useState(false),[trail,setTrail]=useState<Array<{id:string;name:string}>>([]);
  const params=browse?'?browse=1'+(trail.length?'&parent='+enc(trail[trail.length-1].id):''):'';
  const result=useRead<FileList>(msPath(id)+'/files'+params,scope,0);
  const write=useWrite(scope);
  const change=async(file:FileItem,remove:boolean)=>{
    await write.run(async()=>{await apiPost(msPath(id)+'/files/'+(remove?'unselect':'select'),{id:file.id},scope);write.setNotice(remove?'File removed from this workspace, not deleted from OneDrive.':'File added to this workspace.');await result.read();});
  };
  const selected=(result.data?.selected??[]).filter(f=>!excel||f.excel);
  return <>
    <p className="muted">{excel?'Open an .xlsx workbook selected for this business.':'Files selected for this workspace stay in its Microsoft business OneDrive.'}</p>
    <Problem error={result.error} retry={result.read}/><Problem error={write.error}/>{write.notice&&<p role="status">{write.notice}</p>}
    <section className="panel"><h2>{excel?'Selected Excel workbooks':'Selected files'}</h2>
      {result.loading?<p role="status">Opening files…</p>:!selected.length&&!result.error?<p>{result.data?.canChoose?'Choose a file from the business OneDrive.':'Ask your workspace owner to add a file.'}</p>:null}
      <ul className="ms-rows">{selected.map(file=><li key={file.id} className="ms-file-row"><div><b>{file.name}</b>{file.modified&&<small>{new Date(file.modified).toLocaleDateString()}</small>}</div><div className="button-row">
        {file.excel&&result.data?.canOpenExcel&&(onWorkbook?<button type="button" className="button button-dark" onClick={()=>onWorkbook(file)}>Open workbook</button>:<Link className="button button-dark" to={'/workspace/tools/microsoft.excel?connection='+enc(id)+'&file='+enc(file.id)}>Open in Excel</Link>)}
        {(!file.excel||!result.data?.canOpenExcel)&&file.webUrl&&<a className="button button-light" href={file.webUrl} target="_blank" rel="noopener noreferrer">Open in OneDrive</a>}
        {result.data?.canChoose&&<button type="button" className="button button-light" disabled={write.busy} onClick={()=>void change(file,true)}>Remove from workspace</button>}</div></li>)}</ul>
      {result.data?.canChoose&&!browse&&<button className="button button-dark" onClick={()=>setBrowse(true)}>Choose {excel?'workbooks':'files'}</button>}</section>
    {browse&&<section className="panel"><h2>Choose business files</h2><p>Only selected files become visible to the workspace. Choosing does not copy or delete files.</p>
      <div className="button-row">{trail.length>0&&<button type="button" className="button button-light" onClick={()=>setTrail(trail.slice(0,-1))}>Up one folder</button>}<button type="button" className="button button-light" onClick={()=>{setBrowse(false);setTrail([]);}}>Done choosing</button></div>
      <p>{['OneDrive',...trail.map(v=>v.name)].join(' / ')}</p>{result.loading&&<p role="status">Opening folder…</p>}
      <ul className="ms-rows">{(result.data?.files??[]).filter(f=>f.folder||!excel||f.excel).map(file=><li className="ms-file-row" key={file.id}><b>{file.name}</b>{file.folder?<button className="button button-light" type="button" onClick={()=>setTrail([...trail,{id:file.id,name:file.name}])}>Open folder</button>:<button className="button button-dark" type="button" disabled={write.busy||selected.some(v=>v.id===file.id)} onClick={()=>void change(file,false)}>{selected.some(v=>v.id===file.id)?SelectedText:'Add to workspace'}</button>}</li>)}</ul>{result.data?.incomplete&&<p className="muted">The first 300 items are shown. Open a smaller folder to find other files.</p>}
    </section>}
  </>;
}
const SelectedText='Added';
type Cell=string|number|boolean;
type Grid=ScopeResult&{range:string;values:Cell[][];formulas:Cell[][]};
function colName(n:number){let s='';while(n>0){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26);}return s;}
function coordinates(range:string){const m=/^([A-Z]+)([1-9][0-9]*)/.exec(range);return m?{row:Number(m[2]),col:[...m[1]].reduce((a,b)=>a*26+b.charCodeAt(0)-64,0)}:{row:1,col:1};}
function Excel({id,scope,canEdit}:{id:string;scope:ApiWriteScope;canEdit:boolean}){
  const [file,setFile]=useState<FileItem|null>(null),[sheet,setSheet]=useState(''),[range,setRange]=useState('A1:D15'),[rangeDraft,setRangeDraft]=useState('A1:D15');
  const [cell,setCell]=useState<{address:string;previous:Cell;value:string;kind:'text'|'number'|'boolean'}|null>(null);
  const initialFileUsed=useRef(false);
  const fileParam=initialFileUsed.current?null:new URL(window.location.href).searchParams.get('file');
  const selected=useRead<FileList>(fileParam&&!file?msPath(id)+'/files':null,scope);
  useEffect(()=>{const match=selected.data?.selected.find(f=>f.id===fileParam&&f.excel);if(match&&!file){initialFileUsed.current=true;setFile(match);}},[selected.data,fileParam,file]);
  const sheets=useRead<ScopeResult&{worksheets:{id:string;name:string}[];incomplete:boolean}>(file?msPath(id)+'/excel/'+enc(file.id)+'/worksheets':null,scope);
  useEffect(()=>{if(sheets.data?.worksheets.length)setSheet(sheets.data.worksheets[0].id);},[sheets.data]);
  const path=file&&sheet?msPath(id)+'/excel/'+enc(file.id)+'/'+enc(sheet):null;
  const grid=useRead<Grid>(path?path+'/range?range='+enc(range):null,scope,0,!cell);
  const write=useWrite(scope);
  const save=async()=>{
    if(!path||!cell)return;
    let value:Cell=cell.value;
    if(cell.kind==='number'){value=Number(cell.value);if(!cell.value.trim()||!Number.isFinite(value))return;}
    if(cell.kind==='boolean')value=cell.value==='true';
    await write.run(async()=>{const saved=await apiPatch<ScopeResult&{value:Cell}>(path+'/cell',{address:cell.address,previous:cell.previous,value},scope);
      if(saved.organizationId===scope.organizationId){setCell(null);write.setNotice('Saved and confirmed in Excel.');await grid.read();}});
  };
  if(!file)return <Files id={id} scope={scope} excel onWorkbook={f=>{setFile(f);setSheet('');}}/>;
  const start=coordinates(grid.data?.range??range);
  return <><div className="button-row"><button type="button" className="button button-light" disabled={write.busy} onClick={()=>{setFile(null);setSheet('');setCell(null);}}>Choose another workbook</button></div>
    <h2>{file.name}</h2><Problem error={sheets.error} retry={sheets.read}/>{sheets.loading&&<p role="status">Opening workbook…</p>}
    <form className="ms-controls" onSubmit={e=>{e.preventDefault();setRange(rangeDraft.trim().toUpperCase());setCell(null);}}>
      <label>Worksheet<select className="field" value={sheet} disabled={write.busy} onChange={e=>{setSheet(e.target.value);setCell(null);}}>{(sheets.data?.worksheets??[]).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label>Cell range<input className="field" required maxLength={22} value={rangeDraft} onChange={e=>setRangeDraft(e.target.value)} placeholder="A1:D15"/></label><button type="submit" className="button button-light" disabled={write.busy||!sheet}>Open range</button>
    </form><p className="muted">Up to 26 columns by 50 rows at a time. Formula cells are protected from edits here. {canEdit?'Select a plain cell to change its value.':'Only workspace managers can change values.'}</p>
    <Problem error={grid.error} retry={grid.read}/><Problem error={write.error}/>{write.notice&&<p role="status">{write.notice}</p>}
    {grid.loading&&<p role="status">Opening cells…</p>}
    {grid.data&&<div className="ms-grid-scroll" tabIndex={0} role="region" aria-label="Excel cells">
      <table className="ms-grid"><thead><tr><th></th>{(grid.data.values[0]??[]).map((_,c)=><th key={c} scope="col">{colName(start.col+c)}</th>)}</tr></thead>
      <tbody>{grid.data.values.map((row,r)=><tr key={r}><th scope="row">{start.row+r}</th>{row.map((value,c)=>{const address=colName(start.col+c)+(start.row+r),formula=String(grid.data!.formulas[r]?.[c]??'').startsWith('=');
        const current=value??'';return <td key={c}>{canEdit&&!formula?<button type="button" disabled={write.busy} aria-label={'Edit cell '+address} onClick={()=>setCell({address,previous:current,value:String(current),kind:typeof current==='number'?'number':typeof current==='boolean'?'boolean':'text'})}>{String(current)||' '}</button>:String(current)}</td>;})}</tr>)}</tbody></table>
    </div>}
    {cell&&<form className="panel form-stack" onSubmit={e=>{e.preventDefault();void save();}}><h3>Edit {cell.address}</h3>
      <label>Value type<select className="field" value={cell.kind} onChange={e=>setCell({...cell,kind:e.target.value as typeof cell.kind,value:e.target.value==='boolean'?'true':cell.value})}><option value="text">Text</option><option value="number">Number</option><option value="boolean">True / false</option></select></label>
      <label>Value{cell.kind==='boolean'?<select className="field" value={cell.value} onChange={e=>setCell({...cell,value:e.target.value})}><option value="true">True</option><option value="false">False</option></select>:<input className="field" type={cell.kind==='number'?'number':'text'} step="any" maxLength={5000} value={cell.value} onChange={e=>setCell({...cell,value:e.target.value})}/>}</label>
      <div className="button-row"><button className="button button-dark" disabled={write.busy} type="submit">Save cell</button><button className="button button-light" disabled={write.busy} type="button" onClick={()=>setCell(null)}>Cancel</button></div></form>}
  </>;
}
type Appointment={id:string;title:string;start:string;end:string;allDay:boolean;location:string;notes:string;canEdit:boolean;etag:string};
type EventEdit={id?:string;etag?:string;title:string;start:string;end:string;location:string;notes:string;attemptId:string};
function Calendar({id,scope}:{id:string;scope:ApiWriteScope}){
  const today=dateOnly(new Date()),later=dateOnly(new Date(Date.now()+14*86400000));
  const [from,setFrom]=useState(today),[to,setTo]=useState(later),[draftFrom,setDraftFrom]=useState(today),[draftTo,setDraftTo]=useState(later),[edit,setEdit]=useState<EventEdit|null>(null),[remove,setRemove]=useState<Appointment|null>(null);
  const valid=from&&to&&to>from;
  const path=msPath(id)+'/calendar',query=valid?'?start='+enc(new Date(from+'T00:00').toISOString())+'&end='+enc(new Date(to+'T00:00').toISOString()):'';
  const list=useRead<ScopeResult&{events:Appointment[];incomplete:boolean}>(valid?path+query:null,scope,60000,!edit&&!remove);
  const write=useWrite(scope);
  const create=()=>setEdit({title:'',start:localDateTime(new Date(Date.now()+3600000).toISOString()),end:localDateTime(new Date(Date.now()+7200000).toISOString()),location:'',notes:'',attemptId:crypto.randomUUID()});
  const change=(event:Appointment)=>setEdit({id:event.id,etag:event.etag,title:event.title,start:localDateTime(event.start),end:localDateTime(event.end),location:event.location,notes:event.notes,attemptId:crypto.randomUUID()});
  const save=async()=>{
    if(!edit||!edit.start||!edit.end||edit.start>=edit.end)return;
    const body={...edit,start:new Date(edit.start).toISOString(),end:new Date(edit.end).toISOString()};
    await write.run(async()=>{const result=edit.id?await apiPatch<ScopeResult&{event:Appointment|null}>(path+'/events/'+enc(edit.id),body,scope):await apiPost<ScopeResult&{event:Appointment|null}>(path+'/events',body,scope);
      if(result.organizationId===scope.organizationId){if(!result.event)throw new Error('Microsoft did not confirm the event. Check the calendar before saving again.');setEdit(null);write.setNotice('Appointment saved in Microsoft Calendar.');await list.read();}});
  };
  const erase=async()=>{
    if(!remove)return;
    await write.run(async()=>{await apiPost(path+'/events/'+enc(remove.id)+'/delete',{etag:remove.etag},scope);setRemove(null);write.setNotice('Appointment removed.');await list.read();});
  };
  return <><p className="muted">The connected business account’s own calendar. Private events show only busy time. Guest invitations and recurring-event changes are not offered.</p>
    <form className="ms-controls" onSubmit={e=>{e.preventDefault();setFrom(draftFrom);setTo(draftTo);}}><label>From<input className="field" type="date" required value={draftFrom} onChange={e=>setDraftFrom(e.target.value)}/></label><label>Until<input className="field" type="date" required min={draftFrom} value={draftTo} onChange={e=>setDraftTo(e.target.value)}/></label><button type="submit" className="button button-light">Show dates</button></form>
    {!valid&&<p role="alert">Choose an end date after the start date.</p>}
    <button type="button" className="button button-dark" disabled={write.busy} onClick={create}>New appointment</button>
    <Problem error={list.error} retry={list.read}/><Problem error={write.error}/>{write.notice&&<p role="status">{write.notice}</p>}
    {edit&&<form className="panel form-stack" onSubmit={e=>{e.preventDefault();void save();}}><h2>{edit.id?'Edit appointment':'New appointment'}</h2>
      <label>Title<input className="field" required maxLength={250} value={edit.title} onChange={e=>setEdit({...edit,title:e.target.value})}/></label>
      <label>Start<input className="field" type="datetime-local" required value={edit.start} onChange={e=>setEdit({...edit,start:e.target.value})}/></label>
      <label>End<input className="field" type="datetime-local" required min={edit.start} value={edit.end} onChange={e=>setEdit({...edit,end:e.target.value})}/></label>
      <label>Location<input className="field" maxLength={250} value={edit.location} onChange={e=>setEdit({...edit,location:e.target.value})}/></label>
      <label>Notes<textarea className="field" maxLength={4000} value={edit.notes} onChange={e=>setEdit({...edit,notes:e.target.value})}/></label>
      <div className="button-row"><button className="button button-dark" disabled={write.busy} type="submit">Save appointment</button><button type="button" className="button button-light" disabled={write.busy} onClick={()=>setEdit(null)}>Cancel</button></div></form>}
    {remove&&<div className="panel" role="group" aria-label="Confirm appointment removal"><p>Remove <b>{remove.title}</b> from the business calendar?</p><button type="button" className="button button-dark" disabled={write.busy} onClick={()=>void erase()}>Confirm removal</button> <button className="button button-light" disabled={write.busy} onClick={()=>setRemove(null)}>Keep appointment</button></div>}
    <div className="panel"><h2>Appointments</h2>{list.loading?<p role="status">Opening calendar…</p>:!list.data?.events.length&&!list.error?<p>No appointments in these dates.</p>:null}
      <ul className="ms-rows">{(list.data?.events??[]).map(event=><li key={event.id} className="ms-file-row"><div><b>{event.title}</b><small>{new Date(event.start).toLocaleString()} – {new Date(event.end).toLocaleString()}{event.allDay?' · All day':''}</small>{event.location&&<small>{event.location}</small>}</div>
        {event.canEdit&&<div className="button-row"><button type="button" className="button button-light" disabled={write.busy} onClick={()=>change(event)}>Edit</button><button type="button" className="button button-light" disabled={write.busy} onClick={()=>setRemove(event)}>Remove</button></div>}</li>)}</ul>{list.data?.incomplete&&<p className="muted">Some appointments are outside this result. Use a shorter date range.</p>}</div></>;
}
const NAMES:Record<string,string>={'microsoft.outlook':'Outlook','microsoft.onedrive':'OneDrive','microsoft.excel':'Excel','microsoft.calendar':'Microsoft Calendar'};
export default function Microsoft365Tools({toolKey,connectionId,scope,permissions,authorized}:{toolKey:string;connectionId:string|null;scope:ApiWriteScope;permissions:string[];authorized:boolean}){
  return <section className="ms-tool cp-native-surface"><header className="page-title"><div><h1>{NAMES[toolKey]??'Microsoft 365'}</h1></div></header>
    {!authorized||!connectionId?<div className="panel"><p>This Microsoft tool is not connected for your workspace or role.</p>{permissions.includes('organization.manage')&&<Link to={settings}>Manage Microsoft connection</Link>}</div>:
      toolKey==='microsoft.outlook'?<Outlook id={connectionId} scope={scope}/>:toolKey==='microsoft.onedrive'?<Files id={connectionId} scope={scope}/>:toolKey==='microsoft.excel'?<Excel id={connectionId} scope={scope} canEdit={permissions.includes('organization.manage')}/>:toolKey==='microsoft.calendar'?<Calendar id={connectionId} scope={scope}/>:null}
  </section>;
}
