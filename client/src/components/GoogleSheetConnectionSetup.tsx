import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {apiGet,apiPost,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';

type Status={organizationId:string;connectionId:string;authorized:boolean};

export default function GoogleSheetConnectionSetup({connection,scope,pickerOffered=false,canManage=false}:{
 connection:{id:string;status:string;configuration?:Record<string,unknown>|null};
 scope?:ApiWriteScope;pickerOffered?:boolean;canManage?:boolean;
}) {
 const hasSavedRange=Boolean(connection.configuration?.google_sheets_range);
 // The same per-file authorization the Sheets workspace uses. Google returns to that workspace,
 // which completes and saves the grant, so this button opens no other OAuth flow.
 const url='/integrations/connections/'+encodeURIComponent(connection.id)+'/google/sheets-picker';
 const [authorized,setAuthorized]=useState<boolean|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const active=useRef(true);
 const current=()=>active.current&&(!scope||getActiveOrganizationId()===scope.organizationId);
 useEffect(()=>{
  active.current=true;setAuthorized(null);setError('');
  if(pickerOffered&&canManage&&connection.status==='ACTIVE'){
   apiGet<Status>(url+'/status',scope).then(result=>{
    if(current()&&result.connectionId===connection.id)setAuthorized(result.authorized===true);
   }).catch(()=>{if(current())setError('Google Sheets status could not be checked. Open Sheets to try again.');});
  }
  return ()=>{active.current=false;};
 // eslint-disable-next-line react-hooks/exhaustive-deps
 },[url,pickerOffered,canManage,connection.status,scope?.organizationId]);
 async function allow(){
  if(busy||!current())return;
  setBusy(true);setError('');
  try{
   const result=await apiPost<{authorizationUrl:string}>(url+'/authorize',{},scope);
   const address=new URL(result.authorizationUrl);
   if(address.origin!=='https://accounts.google.com'||address.pathname!=='/o/oauth2/v2/auth')throw new Error();
   if(current())window.location.assign(address.href);
  }catch{ if(current()){setError('Google Sheets access could not start. Try again.');setBusy(false);} }
 }
 if(connection.status!=='ACTIVE'||(!pickerOffered&&!hasSavedRange))return null;
 return <section aria-label="Google Sheets" className="connection-provider-detail">
  <h3>Google Sheets</h3>
  <p>{pickerOffered?'Choose, create and edit spreadsheets in Enerlectra. Google asks you to approve only the individual files you select.':
   'Your previously saved spreadsheet remains available as a read-only snapshot. Spreadsheet editing is not enabled for this workspace yet.'}</p>
  <div className="connection-actions">
   {pickerOffered&&canManage&&authorized===false&&<button type="button" className="button button-dark" disabled={busy} onClick={()=>void allow()}>{busy?'Opening Google…':'Allow Google Sheets access'}</button>}
   {(!pickerOffered||!canManage||authorized===true||Boolean(error&&authorized===null))&&<Link className="button button-light" to={'/workspace/tools/google.sheets?connection='+encodeURIComponent(connection.id)}>{pickerOffered?'Open Google Sheets':'Open saved spreadsheet'}</Link>}
   {pickerOffered&&canManage&&authorized===null&&!error&&<span role="status">Checking access…</span>}
  </div>
  {error&&<p role="alert">{error}</p>}
 </section>;
}
