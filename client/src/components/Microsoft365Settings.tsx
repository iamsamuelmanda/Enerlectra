import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiGet, apiPost, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { CONNECTIONS_CHANGED } from '@/lib/connection-return';
import './microsoft365.css';

const ATTEMPT='enerlectra:microsoft-connection-attempt';
const OPTIONS=[
  {key:'outlook',scope:'Mail.Read',label:'Outlook: read business email'},
  {key:'send',scope:'Mail.Send',label:'Outlook: send and reply'},
  {key:'drive',scope:'Files.Read',label:'OneDrive: choose business files'},
  {key:'excel',scope:'Files.ReadWrite',label:'Excel: read and edit selected workbooks'},
  {key:'calendar',scope:'Calendars.ReadWrite',label:'Microsoft Calendar: read and manage appointments'},
] as const;
type Capability=typeof OPTIONS[number]['key'];
type Connection={connectionId:string;status:string;syncStatus:string;account:string|null;scopes:string[];connected:boolean};
type Status={organizationId:string;enabled:boolean;connection:Connection|null};
const grants=(connection:Connection|null,key:Capability)=>Boolean(connection?.scopes.includes(OPTIONS.find(x=>x.key===key)!.scope)||(key==='drive'&&connection?.scopes.includes('Files.ReadWrite')));
const changed=()=>window.dispatchEvent(new Event(CONNECTIONS_CHANGED));
export default function Microsoft365Settings({scope,onChanged}:{scope:ApiWriteScope;onChanged:()=>unknown}){
  const [status,setStatus]=useState<Status|null>(null),[chosen,setChosen]=useState<Capability[]>([]),[consent,setConsent]=useState(false),
    [busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[confirmDisconnect,setConfirmDisconnect]=useState(false);
  const started=useRef(false),lock=useRef(false),live=useRef(false);
  const active=()=>live.current&&getActiveOrganizationId()===scope.organizationId;
  const load=async()=>{const result=await apiGet<Status>('/microsoft/status',scope);if(active()&&result.organizationId===scope.organizationId){setStatus(result);setChosen(OPTIONS.filter(x=>grants(result.connection,x.key)).map(x=>x.key));}};
  useEffect(()=>{
    live.current=true;
    if(!started.current){
      started.current=true;
      const url=new URL(window.location.href), outcome=url.searchParams.get('microsoft'),attemptId=url.searchParams.get('microsoft_attempt');
      const finish=async()=>{
        setBusy(true);
        try{
          if(outcome==='pending'){
            let saved:{attemptId?:string;userId?:string;organizationId?:string;expiresAt?:number}={};
            try{saved=JSON.parse(sessionStorage.getItem(ATTEMPT)??'{}');}catch{}
            if(!attemptId||saved.attemptId!==attemptId||saved.userId!==scope.userId||saved.organizationId!==scope.organizationId||Number(saved.expiresAt)<Date.now())
              throw new Error('Open the same workspace and browser tab where you connected Microsoft, or start again.');
            await apiPost('/microsoft/oauth/complete',{attemptId},scope);
            if(active()){sessionStorage.removeItem(ATTEMPT);changed();void onChanged();}
          }else if(outcome==='cancelled'||outcome==='retry')setProblem('Microsoft sign-in wasn’t completed. Choose the tools and continue again.');
        }catch(e){if(active())setProblem(e instanceof Error?e.message:'Could not finish Microsoft sign-in.');}
        finally{
          if(active()){
            if(outcome){url.searchParams.delete('microsoft');url.searchParams.delete('microsoft_attempt');url.searchParams.set('microsoft','settings');window.history.replaceState(window.history.state,'',url);}
            await load().catch(e=>{if(active())setProblem(e instanceof Error?e.message:'Could not check Microsoft access.');});setBusy(false);
          }
        }
      };
      void finish();
    }
    return()=>{live.current=false;};
    // The parent keys this panel by the signed-in user and organisation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[scope.organizationId,scope.userId]);
  const connect=async()=>{
    if(lock.current||!consent||!chosen.length)return;
    lock.current=true;setBusy(true);setProblem('');
    try{
      const attemptId=crypto.randomUUID(), result=await apiPost<{organizationId:string;authorizationUrl:string;expiresInSeconds:number}>('/microsoft/oauth/start',
        {attemptId,notice:'microsoft-365-business-data-v1',capabilities:chosen},scope);
      const target=new URL(result.authorizationUrl);
      if(!active()||result.organizationId!==scope.organizationId||target.origin!=='https://login.microsoftonline.com'||target.pathname!=='/organizations/oauth2/v2.0/authorize')throw new Error('Could not verify the Microsoft sign-in destination.');
      sessionStorage.setItem(ATTEMPT,JSON.stringify({attemptId,userId:scope.userId,organizationId:scope.organizationId,expiresAt:Date.now()+result.expiresInSeconds*1000}));
      window.location.assign(target.toString());
    }catch(e){if(active()){setProblem(e instanceof Error?e.message:'Could not start Microsoft sign-in.');setBusy(false);}lock.current=false;}
  };
  const disconnect=async()=>{
    if(lock.current)return;lock.current=true;setBusy(true);setProblem('');
    try{await apiPost('/microsoft/disconnect',{},scope);if(active()){setConfirmDisconnect(false);setConsent(false);changed();void onChanged();await load();}}
    catch(e){if(active())setProblem(e instanceof Error?e.message:'Could not disconnect Microsoft.');}
    finally{lock.current=false;if(active())setBusy(false);}
  };
  const connection=status?.connection??null;
  const toggle=(key:Capability,on:boolean)=>{
    setChosen(current=>{const next=new Set(current);if(on){next.add(key);if(key==='send')next.add('outlook');if(key==='excel')next.add('drive');}
      else{next.delete(key);if(key==='outlook')next.delete('send');if(key==='drive')next.delete('excel');}return [...next];});
  };
  const ready=OPTIONS.filter(x=>grants(connection,x.key));
  const links=[['outlook','microsoft.outlook','Outlook'],['excel','microsoft.excel','Excel'],['drive','microsoft.onedrive','OneDrive'],['calendar','microsoft.calendar','Microsoft Calendar']] as const;
  return <section className="panel ms-tool" aria-label="Microsoft 365 account">
    <h2>Microsoft 365</h2>
    {problem&&<p role="alert">{problem}</p>}
    {!status&&busy&&<p role="status">Checking Microsoft access…</p>}
    {!status&&!busy&&problem&&<button type="button" className="button button-light" onClick={()=>void load().catch(()=>setProblem('Could not check Microsoft access.'))}>Try again</button>}
    {status&&!status.enabled&&<p>Microsoft 365 is not enabled for this workspace.</p>}
    {connection?.connected&&<><p><b>{connection.account}</b> is connected.</p><p className="muted">One business account. Open each tool independently on Home.</p>
      <ul className="ms-links">{links.filter(([key])=>grants(connection,key)).map(([,key,label])=><li key={key}><Link to={'/workspace/tools/'+key+'?connection='+encodeURIComponent(connection.connectionId)}>{label}</Link></li>)}</ul></>}
    {status?.enabled&&<><p>Use the Microsoft work account your business already owns, not a personal mailbox. A company administrator may need to approve access.</p>
      <fieldset className="ms-choices" disabled={busy}><legend>{connection?.connected?'Review or add tools':'Choose Microsoft tools'}</legend>
        {OPTIONS.map(option=><label key={option.key}><input type="checkbox" checked={chosen.includes(option.key)}
          disabled={grants(connection,option.key)||option.key==='outlook'&&chosen.includes('send')||option.key==='drive'&&chosen.includes('excel')}
          onChange={e=>toggle(option.key,e.target.checked)}/><span>{option.label}{grants(connection,option.key)&&<small>Allowed on your connected account</small>}</span></label>)}
      </fieldset>
      <label className="ms-consent"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/><span>I authorize Enerlectra to make the selected business tools available to staff with the appropriate workspace roles. Only the connected account is used. Excel requires permission to read and write files in its OneDrive, but Enerlectra only opens and edits files explicitly chosen by the owner. Outlook sends only when a staff member presses Send. Calendar does not invite guests. Ellie does not get access to this Microsoft account.</span></label>
      <button type="button" className="button button-dark" disabled={busy||!consent||!chosen.length} onClick={()=>void connect()}>{busy?'Connecting…':connection?.connected?'Sign in again or add access':'Connect Microsoft 365'}</button>
      {ready.length>0&&<p className="muted">Access is granted for {ready.length} choices. A connected account still needs each service to be available through Microsoft.</p>}
    </>}
    {connection&&connection.status!=='REVOKED'&&<details className="connection-diagnostics"><summary>Manage connection</summary><p>Disconnecting removes Enerlectra’s saved authorization and selected file list. Nothing is deleted from Microsoft. You may also remove Enerlectra’s permissions in Microsoft My Apps.</p>
      {confirmDisconnect?<div><p>Disconnect this account from this business?</p><div className="button-row"><button className="button button-light" disabled={busy} onClick={()=>setConfirmDisconnect(false)}>Keep connected</button><button className="button button-dark" disabled={busy} onClick={()=>void disconnect()}>Confirm disconnect</button></div></div>:<button type="button" className="button button-light" disabled={busy} onClick={()=>setConfirmDisconnect(true)}>Disconnect</button>}
    </details>}
  </section>;
}
