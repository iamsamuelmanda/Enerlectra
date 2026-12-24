import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {apiGet,apiPost,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';

const isId=(id:unknown):id is string=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
type Binding={bindingId:string;caseId:string};
type Cue={bindingId:string;messageId:string;caseId:string;title:string;occurredAt:string;connectionId?:string};
const pathFor=(id:string)=>'/workspace/capabilities/CUSTOMER_SUPPORT?recordId='+encodeURIComponent(id);
const routeFor=(id:string)=>'/communications/messages/'+encodeURIComponent(id)+'/support-routing';

export function GmailMessageRouting({scope,messageId,caseId}:{scope:ApiWriteScope;messageId:string;caseId:string}) {
 const [binding,setBinding]=useState<Binding|null>(null),[canConfirm,setCanConfirm]=useState(false);
 const [checking,setChecking]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const [readError,setReadError]=useState(false),[attempt,setAttempt]=useState(0);
 const active=useRef(0),pending=useRef(false);
 useEffect(()=>{
  if(!isId(messageId)||!isId(caseId)||!scope.organizationId)return;
  const request=++active.current;
  const check=()=>request===active.current&&getActiveOrganizationId()===scope.organizationId;
  setChecking(true);setReadError(false);
  void apiGet<{organizationId:string;messageId:string;binding:Binding|null;canConfirm?:boolean}>(routeFor(messageId)).then(result=>{
    if(!check())return;
    if(result.organizationId!==scope.organizationId||result.messageId!==messageId){setReadError(true);return;}
    setCanConfirm(result.canConfirm===true);
    if(result.binding && isId(result.binding.bindingId) && result.binding.caseId===caseId)setBinding(result.binding);
  }).catch(()=>{if(check())setReadError(true);}).finally(()=>{if(check())setChecking(false);});
  return()=>{active.current++;};
 },[caseId,messageId,scope.organizationId,attempt]);
 async function change(enable:boolean) {
  if(pending.current||getActiveOrganizationId()!==scope.organizationId||!isId(caseId)||!isId(messageId))return;
  if(enable&&!canConfirm||!enable&&!binding)return;
  pending.current=true;setSaving(true);setError('');
  const request=active.current;
  const check=()=>request===active.current&&getActiveOrganizationId()===scope.organizationId;
  try {
   await apiPost(routeFor(messageId)+(enable?'':'/revoke'),enable?{caseId,confirm:true}:{bindingId:binding!.bindingId},scope);
   if(!check())return;
   const result=await apiGet<{organizationId:string;messageId:string;binding:Binding|null;canConfirm?:boolean}>(routeFor(messageId));
   if(!check())return;
   if(result.organizationId!==scope.organizationId||result.messageId!==messageId||
     (enable&&(!result.binding||!isId(result.binding.bindingId)||result.binding.caseId!==caseId))||(!enable&&result.binding!==null))
     throw new Error('Routing change unconfirmed');
   setBinding(result.binding);setCanConfirm(result.canConfirm===true);
  } catch {if(check())setError('Could not confirm the routing change. Only the authorised case owner can turn it on. Check again before retrying.');}
  finally {pending.current=false;if(check())setSaving(false);}
 }
 if(checking)return <p role="status">Checking email routing…</p>;
 if(readError)return <p role="alert">Couldn’t check email routing. <button className="text-link" type="button" onClick={()=>setAttempt(a=>a+1)}>Try routing check again</button></p>;
 if(!binding&&!canConfirm)return null;
 return <div aria-label="Future replies on this email thread">
   <p>{binding?'New replies on this email thread can be routed to the current case owner.':'Allow future replies on this email thread to be routed to this case while it remains open.'} Routing pauses if the case closes or changes owner. It doesn’t attach messages or reply to the customer.</p>
   <button className="button button-light" type="button" disabled={saving} onClick={()=>void change(!binding)}>
    {saving?'Checking routing…':binding?'Stop routing future replies':'Route future replies to this case'}
   </button>
   {error&&<p role="alert">{error}</p>}
 </div>;
}

export function GmailOwnerRoutingCues({organizationId,connectionId,lastSyncAt}:{organizationId:string;connectionId:string;lastSyncAt?:string|null}) {
 const [cues,setCues]=useState<Cue[]>([]);
 useEffect(()=>{
  if(!isId(connectionId)||getActiveOrganizationId()!==organizationId)return;
  let current=true,sequence=0;
  const read=()=>{
   const request=++sequence;
   void apiGet<{organizationId:string;cues:Cue[]}>('/communications/support-routing/cues?connectionId='+encodeURIComponent(connectionId)).then(result=>{
    if(!current||request!==sequence||getActiveOrganizationId()!==organizationId)return;
    setCues(result.organizationId===organizationId&&Array.isArray(result.cues)?result.cues.filter(item=>isId(item.caseId)&&isId(item.messageId)&&typeof item.title==='string'&&(!item.connectionId||item.connectionId===connectionId)):[]);
   }).catch(()=>{if(current&&request===sequence)setCues([]);});
  };
  read();
  window.addEventListener('focus',read);
  window.addEventListener('online',read);
  return()=>{current=false;window.removeEventListener('focus',read);window.removeEventListener('online',read);};
 },[organizationId,connectionId,lastSyncAt]);
 if(!cues.length)return null;
 return <section aria-label="New replies for your cases">
   <h3>New replies for your cases</h3>
   <ul>{cues.map(cue=><li key={cue.messageId+':'+cue.caseId}>
    <Link to={pathFor(cue.caseId)}>{cue.title||'Open Support case'}</Link>
    {' '}<small>Routed from Gmail · review before attaching</small>
   </li>)}</ul>
 </section>;
}
