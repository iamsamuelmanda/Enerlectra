import {plainDay} from '@/lib/calendar-days';
import {AgreementExpectedPayer} from './AgreementOperatingRelationships';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {Link,useLocation} from 'react-router-dom';
import {changeContractPaymentTerm,listContractPaymentTerms,type ContractPaymentSchedule as Schedule} from '@/lib/operational-api';
const shown=(value:number)=>value.toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2});
const paymentStatusLabels:Record<string,string>={OPEN:'Unpaid',PARTIALLY_PAID:'Partly paid',PAID:'Paid',DISPUTED:'In review',WRITTEN_OFF:'Written off',CANCELLED:'Cancelled'};
export default function ContractPaymentSchedule({contractId,focusedTermId}:{contractId:string;focusedTermId?:string}){
 const location=useLocation();
 const setupLink='/workspace/settings/capabilities?returnTo='+encodeURIComponent(location.pathname+location.search);
 const [schedule,setSchedule]=useState<Schedule>();const [loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [title,setTitle]=useState(''),[amount,setAmount]=useState(''),[currency,setCurrency]=useState('ZMW'),[dueDate,setDueDate]=useState(''),[reference,setReference]=useState('');
 const [cancelId,setCancelId]=useState(''),[cancelNote,setCancelNote]=useState(''),[showAll,setShowAll]=useState(false);
 const submission=useRef<{draft:string;id:string}>();
 const load=useCallback(async()=>{setLoading(true);setError('');try{setSchedule(await listContractPaymentTerms(contractId));}catch(e){setError(e instanceof Error?e.message:'Payment schedule could not be loaded.');}finally{setLoading(false);}},[contractId]);
 useEffect(()=>{void load();},[load]);
 const save=async(event:FormEvent)=>{event.preventDefault();const draft={title:title.trim(),amountDue:Number(amount),currency,dueDate,agreementReference:reference.trim()},key=JSON.stringify(draft);
  if(!submission.current||submission.current.draft!==key)submission.current={draft:key,id:crypto.randomUUID()};
  setBusy('new');setError('');setNotice('');try{await changeContractPaymentTerm(contractId,'create',{id:submission.current.id,...draft});submission.current=undefined;setTitle('');setAmount('');setDueDate('');setReference('');await load();setNotice('Payment term saved.');}catch(e){setError(e instanceof Error?e.message:'Payment term could not be saved.');}finally{setBusy('');}};
 const change=async(id:string,action:'cancel'|'issue')=>{setBusy(id);setError('');setNotice('');try{await changeContractPaymentTerm(contractId,action,{id,...(action==='cancel'?{note:cancelNote.trim()}:{})});setCancelId('');setCancelNote('');await load();setNotice(action==='issue'?'Payment added to Payment follow-ups.':'Payment removed from this agreement.');}catch(e){setError(e instanceof Error?e.message:'Payment could not be updated.');}finally{setBusy('');}};
 const ended=schedule&&['EXPIRED','TERMINATED'].includes(schedule.contract.status),terms=schedule?.terms.filter(t=>!focusedTermId||showAll||t.id===focusedTermId)||[];
 return <section className="panel form-stack" aria-label="Contract payment schedule">
  <div><div className="eyebrow">PAYMENT SCHEDULE</div><h4>Agreed payments</h4><p className="muted">Record each amount and due date from the agreement. Add a payment to Payment follow-ups when the contract is active, then track receipts and its outstanding balance there.</p></div>
  {schedule&&<AgreementExpectedPayer key={contractId} id={contractId}/>}
  {error&&<div className="notice" role="alert">{error}<button className="button button-light" type="button" onClick={()=>void load()}>Try again</button></div>}{notice&&<p role="status">{notice}</p>}
  {loading?<p role="status">Loading payment schedule…</p>:schedule&&<>
   {!schedule.collectionsEnabled&&<p className="notice">Turn on Payment follow-ups in <Link to={setupLink}>Work areas</Link> to track these payments. You will come back to this agreement when you save.</p>}
   {!schedule.contract.customer_id&&<p className="notice">This agreement has no customer. A customer is required before a payment can be added to Payment follow-ups.</p>}
   {terms.length===0&&<p className="muted">{focusedTermId?'This payment is not in this agreement.':'No payments recorded yet.'}</p>}
   <div className="native-work-list">{terms.map(term=>{const obligation=schedule.obligations.find(o=>o.id===term.collection_obligation_id);return <article key={term.id}>
    <div className="native-work-main"><b>{term.title}</b><small>{term.currency} {shown(Number(term.amount_due))} · Due {plainDay(term.due_at)}</small><small>Agreement reference: {term.agreement_reference}</small>{term.status==='CANCELLED'?<p>Cancelled: {term.cancellation_note}</p>:obligation?<p>{obligation.currency} {shown(Number(obligation.amount_allocated))} received · {obligation.currency} {shown(Number(obligation.amount_due)-Number(obligation.amount_allocated))} outstanding · {paymentStatusLabels[obligation.status]||'Review payment'}</p>:<small>{term.collection_obligation_id?'Added to Payment follow-ups':'Not yet added to Payment follow-ups'}</small>}</div>
    {term.collection_obligation_id&&schedule.collectionsEnabled?<Link className="button button-light" to={'/workspace/capabilities/COLLECTIONS?recordId='+term.collection_obligation_id+'&contractId='+contractId+'&paymentTermId='+term.id}>View payment</Link>:!ended&&term.status==='AGREED'&&<>
     <button className="button button-dark" type="button" disabled={!!busy||!schedule.collectionsEnabled||schedule.contract.status!=='ACTIVE'||!schedule.contract.customer_id} onClick={()=>void change(term.id,'issue')}>{busy===term.id?'Saving…':'Add to Payment follow-ups'}</button>
     {cancelId===term.id?<div className="form-stack"><label className="field-wrap"><span className="field-label">Why is this term being cancelled?</span><input className="field" value={cancelNote} maxLength={500} onChange={e=>setCancelNote(e.target.value)}/></label><div className="button-row"><button className="button button-light" type="button" disabled={!!busy||!cancelNote.trim()} onClick={()=>void change(term.id,'cancel')}>Confirm cancellation</button><button className="button button-light" type="button" onClick={()=>setCancelId('')}>Keep term</button></div></div>:<button className="button button-light" type="button" disabled={!!busy} onClick={()=>setCancelId(term.id)}>Remove this payment</button>}
    </>}
   </article>;})}</div>
   {schedule.contract.status!=='ACTIVE'&&!ended&&<p className="muted">Payments can be added to Payment follow-ups after the contract is active.</p>}
   {focusedTermId&&!showAll&&<button className="button button-light" type="button" onClick={()=>setShowAll(true)}>View all payments</button>}
   {!ended&&(!focusedTermId||showAll)&&<form className="form-stack" onSubmit={event=>void save(event)}><h4>Add an agreed payment</h4><label className="field-wrap"><span className="field-label">Payment description *</span><input className="field" required maxLength={250} value={title} onChange={e=>setTitle(e.target.value)}/></label>
    <div className="two-fields"><label className="field-wrap"><span className="field-label">Amount *</span><input className="field" type="number" min="0.01" max="999999999999.99" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/></label><label className="field-wrap"><span className="field-label">Currency *</span><input className="field" required pattern="[A-Z]{3}" maxLength={3} value={currency} onChange={e=>setCurrency(e.target.value.toUpperCase())}/></label></div>
    <div className="two-fields"><label className="field-wrap"><span className="field-label">Due date *</span><input className="field" type="date" required value={dueDate} onChange={e=>setDueDate(e.target.value)}/></label><label className="field-wrap"><span className="field-label">Agreement reference *</span><input className="field" required maxLength={300} placeholder="Clause, signed document or amendment" value={reference} onChange={e=>setReference(e.target.value)}/></label></div>
    <button className="button button-dark" disabled={!!busy}>{busy==='new'?'Saving…':'Save payment'}</button></form>}
  </>}
 </section>;
}
