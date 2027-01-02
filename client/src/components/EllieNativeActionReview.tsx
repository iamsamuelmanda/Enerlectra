import {useCallback,useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import {CalendarCheck,ClipboardCheck,PackagePlus,RefreshCw,ShieldCheck,UserRoundPlus} from 'lucide-react';
import {apiGet,apiPost,getActiveOrganizationId} from '@/lib/api';
import {formatVisitTime} from '@/lib/visit-time';
import './EllieNativeActionReview.css';

type Customer={name:string;email:string;phone:string;externalRef:string};
type DraftOrder={supplierName:string;productName:string;quantity:number;unitCost:number;currency:string};
type Visit={sourceTitle:string;customerName:string|null;siteName:string;technicianName:string;scheduledStart:string;scheduledEnd:string};
type Review={organizationId:string;actionId:string;operationKey?:string;target:Customer|DraftOrder|Visit;errorCode?:string|null;
 actionStatus:string;runStatus:string|null;canStart:boolean;canResume:boolean;blockedReason:string|null;
 executionStatus:string;verificationStatus:'REQUIRED'|'VERIFIED'|'RESTRICTED';
 outcome?:{state:string;summary:string;href:string|null}|null};
type Props={organizationId:string;conversationId:string;actionId:string};

const isOrder=(review:Review|null)=>review?.operationKey==='draft_purchase_order';
const isVisit=(review:Review|null)=>review?.operationKey==='book_site_visit';
const amount=(value:number)=>value.toLocaleString('en-GB',{maximumFractionDigits:2});
function details(review:Review):Array<readonly [string,string]>{
 if(isOrder(review)){const order=review.target as DraftOrder;return [['Supplier',order.supplierName],['Product',order.productName],['Quantity',amount(order.quantity)],
  ['Cost',order.currency+' '+amount(order.unitCost)+' each, '+order.currency+' '+amount(order.unitCost*order.quantity)+' in all']];}
 if(isVisit(review)){const visit=review.target as Visit;return [['Job',visit.sourceTitle],['Customer',visit.customerName??''],['Place',visit.siteName],['Technician',visit.technicianName],['When',formatVisitTime(visit.scheduledStart,visit.scheduledEnd)]];}
 const customer=review.target as Customer;
 return [['Name',customer.name],['Email',customer.email],['Phone',customer.phone],['Reference',customer.externalRef]];
}
function orderDescription(review:Review){
 const checked=review.verificationStatus==='VERIFIED'?' A colleague checked the result.':'';
 if(review.executionStatus==='SUCCEEDED')return (review.outcome?.summary??'The draft order was saved.')+checked;
 if(review.executionStatus==='UNCONFIRMED'||review.executionStatus==='UNKNOWN')return 'The result is not confirmed. Check Stock before ordering this again.';
 if(review.executionStatus==='CANCELLED'||review.runStatus==='CANCELLED')return 'This request was cancelled.';
 if(review.executionStatus==='FAILED'||review.runStatus==='FAILED')return 'This request could not be completed. No order was saved.';
 if(review.canResume)return 'Your request was saved, but its approval steps were not ready. Continue the same request to recover it.';
 if(review.runStatus==='WAITING_APPROVAL')return 'Waiting for someone else with approval access to review this order.';
 if(review.runStatus)return 'Your request is in progress. Approval is required before Ellie saves the draft.';
 if(review.blockedReason==='CAPABILITY_NOT_ENABLED')return 'Stock is turned off. These details are kept here.';
 if(review.blockedReason==='BLOCKED_BY_POLICY')return 'Your organisation’s rules do not currently allow Ellie to save this order.';
 if(review.blockedReason)return 'Ellie can’t save this for you here. You can still save it yourself in Stock.';
 return 'Ask a colleague to approve this and Ellie saves the draft, or open the order and save it yourself. Nothing goes to the supplier.';
}
/** Why an approved visit was not booked. Nothing was saved and nobody was told in any of these cases. */
const visitFailures:Record<string,string>={
 NATIVE_VISIT_TIME_PASSED:'The time passed before it was approved.',NATIVE_VISIT_TECHNICIAN_BUSY:'The technician was given another visit at that time.',
 NATIVE_VISIT_TECHNICIAN_UNAVAILABLE:'The technician can no longer carry out visits here.',NATIVE_VISIT_ALREADY_BOOKED:'The job already has a visit.',
 NATIVE_VISIT_JOB_CLOSED:'The job has been closed.',NATIVE_VISIT_TARGET_CHANGED:'The job, place or name changed after you asked.',AGENT_APPROVAL_REJECTED:'Your colleague declined it.',AGENT_APPROVAL_EXPIRED:'Nobody decided on it in time.',
};
function visitDescription(review:Review){
 const checked=review.verificationStatus==='VERIFIED'?' A colleague checked the result.':'';
 if(review.executionStatus==='SUCCEEDED')return (review.outcome?.summary??'The visit was booked and sent to the technician.')+checked;
 if(review.executionStatus==='UNCONFIRMED'||review.executionStatus==='UNKNOWN')return 'The result is not confirmed. Check the job before booking this visit again.';
 if(review.executionStatus==='CANCELLED'||review.runStatus==='CANCELLED')return 'This request was cancelled.';
 if(review.executionStatus==='FAILED'||review.runStatus==='FAILED')return ['No visit was booked.',visitFailures[review.errorCode??'']??'The request could not be completed.','Ask me again if it is still needed.'].join(' ');
 if(review.canResume)return 'Your request was saved, but its approval steps were not ready. Continue the same request to recover it.';
 if(review.runStatus==='WAITING_APPROVAL')return 'Waiting for someone else with approval access to review this visit.';
 if(review.runStatus)return 'Your request is in progress. Approval is required before Ellie books the visit.';
 if(review.blockedReason==='CAPABILITY_NOT_ENABLED')return 'Service & repair jobs is turned off. These details are kept here.';
 if(review.blockedReason==='BLOCKED_BY_POLICY')return 'Your organisation’s rules do not currently allow Ellie to book this visit.';
 if(review.blockedReason)return 'Ellie can’t book this for you here. You can still book it yourself from the job.';
 return 'Ask a colleague to approve this. Ellie then books the visit and sends it to '+(review.target as Visit).technicianName+'. The customer is not messaged.';
}
function description(review:Review){
 if(isVisit(review))return visitDescription(review);
 if(isOrder(review))return orderDescription(review);
 if(review.verificationStatus==='VERIFIED')return 'The customer was created and the result was independently checked.';
 if(review.executionStatus==='SUCCEEDED')return review.verificationStatus==='RESTRICTED'
  ? 'The customer was created. Your role cannot see the independent check.'
  : 'The customer was created. An independent check is still needed.';
 if(review.executionStatus==='UNCONFIRMED'||review.executionStatus==='UNKNOWN')return 'The result is not confirmed. Check this request before trying to create the customer again.';
 if(review.executionStatus==='CANCELLED'||review.runStatus==='CANCELLED')return 'This request was cancelled.';
 if(review.executionStatus==='FAILED'||review.runStatus==='FAILED')return 'This request could not be completed. No successful result has been confirmed.';
 if(review.canResume)return 'Your request was saved, but its approval steps were not ready. Continue the same request to recover it.';
 if(review.runStatus==='WAITING_APPROVAL')return 'Waiting for someone else with approval access to review this request.';
 if(review.runStatus)return 'Your request is in progress. Approval is required before Ellie creates the customer.';
 if(review.blockedReason==='CAPABILITY_NOT_ENABLED')return 'Customer management is turned off. Your saved details are kept here.';
 if(review.blockedReason==='ELLIE_REQUEST_ROLLOUT_PAUSED')return 'Ellie can’t start new approval requests here yet. You can still add a customer directly in Customers.';
 if(review.blockedReason==='BLOCKED_BY_POLICY')return 'Your organisation’s rules do not currently allow Ellie to create this customer.';
 if(review.blockedReason)return 'Your current access lets you review these details. Requesting approval needs additional access.';
 return 'Check these details before requesting approval. The customer has not been created.';
}

/** One review inside the existing conversation, backed by the shared Action and
 * execution receipt. Chat text and cached metadata never establish completion. */
export default function EllieNativeActionReview({organizationId,conversationId,actionId}:Props){
 const [review,setReview]=useState<Review|null>(null),[loading,setLoading]=useState(true),[starting,setStarting]=useState(false),[error,setError]=useState('');
 const [visible,setVisible]=useState(false);
 const root=useRef<HTMLElement>(null),epoch=useRef(0),startLock=useRef(false);
 const path='/intelligence/ellie/execution-requests/'+encodeURIComponent(actionId);
 const refresh=useCallback(async()=>{
  const version=++epoch.current;
  if(getActiveOrganizationId()!==organizationId){setReview(null);setError('Choose this request’s organisation to review it.');setLoading(false);return;}
  try{
   const next=await apiGet<Review>(path);
   if(epoch.current!==version||getActiveOrganizationId()!==organizationId)return;
   if(next.organizationId!==organizationId||next.actionId!==actionId)throw new Error('Request context changed');
   setReview(next);setError('');return next;
  }catch{
   if(epoch.current===version){setReview(null);setError('Could not check this request. Refresh to try again.');}
  }finally{if(epoch.current===version)setLoading(false);}
 },[path,organizationId,actionId]);
 useEffect(()=>{
  if(typeof IntersectionObserver==='undefined'){setVisible(true);return;}
  const observer=new IntersectionObserver(entries=>setVisible(entries.some(entry=>entry.isIntersecting)));
  if(root.current)observer.observe(root.current);
  return()=>observer.disconnect();
 },[]);
 useEffect(()=>{
  if(!visible)return;
  setReview(null);setLoading(true);void refresh();return()=>{epoch.current++;};
 },[refresh,visible]);
 // Refresh only visible, unfinished requests. Keep a manual refresh for terminal
 // outcomes and independent verification, rather than polling old chat history.
 const pending=Boolean(review?.runStatus&&!['SUCCEEDED','FAILED','CANCELLED'].includes(review.runStatus));
 useEffect(()=>{
  if(!pending||!visible)return;
  const timer=window.setInterval(()=>{
   if(document.visibilityState==='visible')void refresh();
  },15000);
  return()=>window.clearInterval(timer);
 },[pending,refresh,visible]);
 const start=async()=>{
  if(startLock.current||getActiveOrganizationId()!==organizationId||!(review?.canStart||review?.canResume))return;
  startLock.current=true;setStarting(true);setError('');
  try{
   const result=await apiPost<{organizationId:string}>(path,{conversationId});
   if(getActiveOrganizationId()!==organizationId||result.organizationId!==organizationId)return;
   await refresh();
  }catch{
   const current=await refresh();
   if(!current?.runStatus&&getActiveOrganizationId()===organizationId)setError('The request could not be confirmed. Refresh its status before trying again.');
  }finally{startLock.current=false;setStarting(false);}
 };
 const heading=!review?'Request':isVisit(review)?'Visit request':isOrder(review)?'Order request':'Customer request';
 return <section ref={root} className="ellie-action-review" aria-label={heading} aria-busy={loading||starting}>
  <div className="ellie-action-review-heading">{isVisit(review)?<CalendarCheck size={19} aria-hidden="true"/>:isOrder(review)?<PackagePlus size={19} aria-hidden="true"/>:review?<UserRoundPlus size={19} aria-hidden="true"/>:<ClipboardCheck size={19} aria-hidden="true"/>}<h4>{heading}</h4></div>
  {loading?<p role="status">Checking saved details…</p>:review&&<>
   <dl className="ellie-action-review-fields">
    {details(review)
     .filter(([,value])=>Boolean(value)).map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
   </dl>
   <p className="ellie-action-review-status" role="status">{review.verificationStatus==='VERIFIED'?<ShieldCheck size={16} aria-hidden="true"/>:<ClipboardCheck size={16} aria-hidden="true"/>}{description(review)}</p>
  </>}
  {error&&<p className="ellie-action-review-error" role="alert">{error}</p>}
  <div className="ellie-action-review-controls">
   {(review?.canStart||review?.canResume)&&<button type="button" className="ellie-action-review-submit" onClick={()=>void start()} disabled={starting||loading}>{starting?'Checking request…':review.canResume?'Continue saved request':'Request approval'}</button>}
   {review?.outcome?.href&&<Link className="button button-light" to={review.outcome.href}>{isVisit(review)?review.outcome.href.includes('/FIELD_SERVICE')?'Open the visit':'Open the job':'Open the order'}</Link>}
   <button type="button" className="ellie-action-review-refresh" onClick={()=>void refresh()} disabled={starting||loading}><RefreshCw size={15} aria-hidden="true"/>Refresh status</button>
  </div>
 </section>;
}
