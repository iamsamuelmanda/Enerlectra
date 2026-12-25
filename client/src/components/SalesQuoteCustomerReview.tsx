import {useCallback,useEffect,useState,type FormEvent} from 'react';
import {apiGet,apiPost} from '@/lib/api';
import type {Invoice,Quote} from '@/lib/operational-api';

type Review={id:string;quote_version:string;expires_at:string;revoked_at:string|null;decision:'APPROVED'|'DECLINED'|null;
 decided_at:string|null;decided_by_name:string|null;finalized_invoice_id:string|null};
const time=(value:string)=>new Date(value).toLocaleString('en-GB');

export default function SalesQuoteCustomerReview({quote,canWrite,onApproval,onInvoice}:{
 quote:Quote;canWrite:boolean;onApproval:(approved:boolean)=>void;onInvoice:(invoice:Invoice)=>void;
}){
 const path='/sales/quotes/'+encodeURIComponent(quote.id)+'/customer-review';
 const [reviews,setReviews]=useState<Review[]>([]);
 const [link,setLink]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [dueDate,setDueDate]=useState('');
 const [busy,setBusy]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const current=reviews.find(r=>r.quote_version===quote.updated_at&&!r.revoked_at);
 const hasCurrentResponse=quote.status==='SENT'&&Boolean(current?.decision);
 const approval=quote.status==='SENT'&&current?.decision==='APPROVED'?current:null;
 useEffect(()=>{onApproval(hasCurrentResponse);},[hasCurrentResponse,onApproval]);
 const load=useCallback(async()=>{
  try{const result=await apiGet<{reviews:Review[]}>(path);setReviews(Array.isArray(result.reviews)?result.reviews:[]);setLoaded(true);}
  catch{setError('Could not load customer responses.');}
 },[path]);
 useEffect(()=>{setLink('');void load();},[load,quote.updated_at]);
 const run=async(action:()=>Promise<void>)=>{
  setBusy(true);setError('');setNotice('');
  try{await action();}catch(e){setError(e instanceof Error?e.message:'Could not save the quote action.');}
  finally{setBusy(false);}
 };
 const issue=()=>void run(async()=>{
  const result=await apiPost<{token:string}>(path,{expectedVersion:quote.updated_at});
  const url=new URL('/quote-review',window.location.origin);url.hash=result.token;
  setLink(url.toString());setNotice(current?'New link created. The previous unused link was revoked.':'Link created. Share it with the intended customer.');await load();
 });
 const share=async()=>{
  if(!link)return;
  if(navigator.share){
   try{await navigator.share({title:'Review quote '+quote.quote_number,text:'Please review this quote:',url:link});}
   catch(e){if(!(e instanceof DOMException&&e.name==='AbortError'))setError('Select and copy the link below.');}
  }else{
   try{await navigator.clipboard.writeText(link);setNotice('Copied. Paste it into the right WhatsApp chat.');}
   catch{setError('Select and copy the link below.');}
  }
 };
 const finalize=(event:FormEvent)=>{
  event.preventDefault();if(!approval||busy)return;
  void run(async()=>{
   const result=await apiPost<{invoice:Invoice}>(path+'/'+encodeURIComponent(approval.id)+'/finalize',dueDate?{dueDate}:{});
   setNotice('Invoice raised from the customer’s recorded approval. No payment was taken.');onInvoice(result.invoice);
  });
 };
 const open=current&&!current.decision&&Date.parse(current.expires_at)>Date.now();
 return <section className="panel form-stack" aria-label="Customer quote approval">
  <h3>Customer quote approval</h3>
  <p className="muted">Share a private link to this exact quote. A response records what the link holder said. It does not verify their identity or take payment.</p>
  {current?.decision&&<p><strong>{current.decision==='APPROVED'?'Approval recorded':'Decline recorded'}</strong> · {current.decided_by_name} (name supplied) · {current.decided_at?time(current.decided_at):''}</p>}
  {open&&<p>Review link open until {time(current.expires_at)}.</p>}
  {quote.status==='ACCEPTED'&&reviews.some(r=>r.finalized_invoice_id)&&<p>Invoice raised from the customer’s recorded approval.</p>}
  {canWrite&&loaded&&quote.status==='SENT'&&!current?.decision&&<div className="button-row">
   <button type="button" className="button button-dark" disabled={busy} onClick={issue}>{open?'Replace review link':'Create review link'}</button>
   {open&&<button type="button" className="button button-light" disabled={busy} onClick={()=>void run(async()=>{
    await apiPost(path+'/'+encodeURIComponent(current.id)+'/revoke',{});setLink('');setNotice('Review link revoked.');await load();
   })}>Revoke link</button>}
  </div>}
  {link&&<div className="form-stack">
   <label>Private review link<input className="field" type="text" readOnly value={link}/></label>
   <button type="button" className="button button-light" onClick={()=>void share()}>Share on WhatsApp or copy link</button>
  </div>}
  {canWrite&&approval&&<form className="form-stack" onSubmit={finalize}>
   <p>The customer already approved. Raise an invoice when you’re ready to send it. This does not mark it paid.</p>
   <label>Invoice due date<input className="field" type="date" value={dueDate} onChange={event=>setDueDate(event.target.value)}/></label>
   <button className="button button-dark" disabled={busy}>Raise invoice from customer approval</button>
  </form>}
  <button type="button" className="button button-light" onClick={()=>void load()} disabled={busy}>Check for customer response</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
