import {useEffect,useRef,useState} from 'react';
import {ApiRequestError,apiGet,getActiveOrganizationId} from '@/lib/api';
import {supabase} from '@/lib/supabase';
const next={
 CHECK_PAYMENT_RAIL:'Finance: verify the operator, reference, amount and currency against the payment rail. A missing PaygOps record does not mean the customer did not pay.',
 CHECK_CONTRACT_ALLOCATION:'Finance: verify allocation to the right contract before requesting activation.',
 CONFIRM_POWER_RESTORED:'Customer Support: confirm power on the exact device. A generated or sent token does not prove unlock.',
} as const;
type Result={caseId:string;evidence:{source:string;organizationId:string;payment:string;credit:string;settlement:string;deviceUnlock:string};nextStep:{code:keyof typeof next;resolution:string}};
type BoundScope={organizationId:string;userId:string};
function sameScope(a:BoundScope|null,b:BoundScope|null){
 return !!a&&!!b&&a.organizationId===b.organizationId&&a.userId===b.userId;
}
async function scope():Promise<BoundScope|null>{
 const organizationId=getActiveOrganizationId();
 const {data}=await supabase.auth.getSession();
 const userId=data.session?.user.id;
 return organizationId&&userId&&organizationId===getActiveOrganizationId()?{organizationId,userId}:null;
}
function canRetry(error:unknown){
 return !(error instanceof ApiRequestError)||error.status>=500||error.status===408||error.status===429;
}
export default function PaygOpsCaseEvidence({id}:{id:string}){
 const base='/capability-operations/payment-reconciliation/records/'+encodeURIComponent(id)+'/paygops-evidence';
 const seq=useRef(0), pinned=useRef<BoundScope|null>(null), invalidated=useRef(true);
 const [readiness,setReadiness]=useState<'hidden'|'ready'|'retry'>('hidden'),[busy,setBusy]=useState(false),[answer,setAnswer]=useState<Result|null>(null),[failure,setFailure]=useState(false);
 async function checkReadiness(origin:string|null){
  if(invalidated.current||!origin)return;
  const attempt=++seq.current;
  setReadiness('hidden');setAnswer(null);setBusy(false);setFailure(false);
  const before=await scope().catch(()=>null);
  if(seq.current!==attempt||before?.organizationId!==origin||(pinned.current&&!sameScope(pinned.current,before)))return;
  pinned.current=before;
  try {
   const result=await apiGet<{ready:boolean}>(base+'/readiness',before);
   const after=await scope().catch(()=>null);
   if(seq.current===attempt&&sameScope(before,after))setReadiness(result.ready===true?'ready':'hidden');
  } catch(error){
   const after=await scope().catch(()=>null);
   if(seq.current===attempt&&sameScope(before,after)&&canRetry(error))setReadiness('retry');
  }
 }
 useEffect(()=>{
  const origin=getActiveOrganizationId();
  pinned.current=null;invalidated.current=false;
  let retryAfterAuth:ReturnType<typeof setTimeout>|undefined;
  const clearTimer=()=>{if(retryAfterAuth!==undefined)clearTimeout(retryAfterAuth);};
  const hide=()=>{seq.current++;setReadiness('hidden');setAnswer(null);setBusy(false);setFailure(false);};
  const stop=()=>{invalidated.current=true;clearTimer();hide();};
  void checkReadiness(origin);
  const changeOrganization=()=>{if(getActiveOrganizationId()!==origin)stop();};
  window.addEventListener('enerlectra:organization-changed',changeOrganization);
  const {data:{subscription}}=supabase.auth.onAuthStateChange((event,session)=>{
   if(event==='SIGNED_OUT'){stop();return;}
   if(invalidated.current||!['USER_UPDATED','SIGNED_IN','TOKEN_REFRESHED'].includes(event))return;
   const expected=pinned.current;
   if(!expected)return;
   if(session?.user.id!==expected.userId||getActiveOrganizationId()!==expected.organizationId){stop();return;}
   // Supabase runs listeners under its auth lock. Start the scoped recheck
   // after returning, not by awaiting getSession inside the listener.
   hide();clearTimer();retryAfterAuth=setTimeout(()=>void checkReadiness(origin),0);
  });
  return()=>{invalidated.current=true;seq.current++;clearTimer();subscription.unsubscribe();window.removeEventListener('enerlectra:organization-changed',changeOrganization);};
 },[base]);
 async function read(){
  const before=pinned.current;
  if(!before||invalidated.current||readiness!=='ready'||busy||getActiveOrganizationId()!==before.organizationId)return;
  const attempt=++seq.current;setBusy(true);setFailure(false);setAnswer(null);
  try{
   const result=await apiGet<Result>(base,before);const after=await scope();
   if(seq.current!==attempt||!sameScope(before,after))return;
   if(result.caseId!==id||result.evidence.source!=='PAYGOPS'||result.evidence.organizationId!==before.organizationId||
      result.evidence.settlement!=='UNVERIFIED'||result.evidence.deviceUnlock!=='UNVERIFIED'||
      result.nextStep.resolution!=='OPEN'||!Object.prototype.hasOwnProperty.call(next,result.nextStep.code))throw new Error('Unexpected evidence');
   setAnswer(result);
  }catch(error){
   const after=await scope().catch(()=>null);
   if(seq.current===attempt&&sameScope(before,after)){
    if(error instanceof ApiRequestError&&[401,403,404].includes(error.status))setReadiness('hidden');
    else setFailure(true);
   }
  }finally{if(seq.current===attempt)setBusy(false);}
 }
 if(readiness==='hidden')return null;
 if(readiness==='retry')return <section className="form-stack" aria-label="PaygOps evidence">
  <p role="alert">Could not check whether PaygOps evidence is available for this case.</p>
  <button type="button" className="button button-light" onClick={()=>void checkReadiness(pinned.current?.organizationId??null)}>Retry evidence check</button>
 </section>;
 return <section className="form-stack" aria-label="PaygOps evidence">
  <h4>Check PaygOps evidence</h4><p className="muted">Read-only. This does not reconcile the payment or change a device.</p>
  <button type="button" className="button button-light" disabled={busy} onClick={()=>void read()}>{busy?'Checking…':'Check PaygOps evidence'}</button>
  {failure&&<p role="alert">Could not confirm PaygOps evidence for this case. Try again or check the original payment record.</p>}
  {answer&&<div role="status"><p>Payment: {answer.evidence.payment==='RECORDED'?'Recorded in PaygOps':'Not verified'}. Contract credit: {answer.evidence.credit==='POSTED_LINKED_REPAYMENT'?'Posted':'Not verified'}.</p>
   <p>Settlement and device unlock: Not verified.</p>{answer.evidence.credit==='POSTED_LINKED_REPAYMENT'&&<p>PaygOps can keep showing this credit after the mobile money network takes the money back, until someone there confirms the reversal. Check the money arrived.</p>}<p><strong>Next step</strong> · {next[answer.nextStep.code]}</p>
   <p className="muted">The case stays open. No work was assigned.</p></div>}
 </section>;
}
