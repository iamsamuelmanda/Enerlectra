import { plainTime } from '@/lib/calendar-days';
import {useCallback,useEffect,useState,type FormEvent} from 'react';
import {apiGet,apiPost,getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';
import {supabase} from '@/lib/supabase';
import {Link} from 'react-router-dom';
import type {Invoice,Quote} from '@/lib/operational-api';

type Review={id:string;quote_version:string;expires_at:string;revoked_at:string|null;decision:'APPROVED'|'DECLINED'|null;
 decided_at:string|null;decided_by_name:string|null;finalized_invoice_id:string|null};
const time=(value:string)=>plainTime(value);

export default function SalesQuoteCustomerReview({quote,canWrite,permissions,onReply,onInvoice}:{
 quote:Quote;canWrite:boolean;permissions:readonly string[];onReply:(reply:'APPROVED'|'DECLINED'|null)=>void;onInvoice:(invoice:Invoice)=>void;
}){
 const path='/sales/quotes/'+encodeURIComponent(quote.id)+'/customer-review';
 const [reviews,setReviews]=useState<Review[]>([]);
 const [link,setLink]=useState('');
 const [issued,setIssued]=useState<{id:string;scope:ApiWriteScope}|null>(null);
 const [recipient,setRecipient]=useState<{contactId:string;name:string;phone:string}|null>(null);
 const [delivery,setDelivery]=useState<{status:string;id:string}|null>(null);
 const canMessage=['communication.read','communication.send',quote.customer_id?'customer.read':'relationship.read'].every(permission=>permissions.includes(permission));
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [dueDate,setDueDate]=useState('');
 const [busy,setBusy]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const current=reviews.find(r=>r.quote_version===quote.updated_at&&!r.revoked_at);
 const hasCurrentResponse=quote.status==='SENT'&&Boolean(current?.decision);
 const approval=quote.status==='SENT'&&current?.decision==='APPROVED'?current:null;
 const reply=hasCurrentResponse?current?.decision??null:null;
 useEffect(()=>{onReply(reply);},[reply,onReply]);
 const load=useCallback(async()=>{
  try{const result=await apiGet<{reviews:Review[]}>(path);setReviews(Array.isArray(result.reviews)?result.reviews:[]);setLoaded(true);}
  catch{setError('Could not load customer responses.');}
 },[path]);
 useEffect(()=>{setLink('');setIssued(null);setRecipient(null);setDelivery(null);void load();},[load,quote.updated_at]);
 const run=async(action:()=>Promise<void>)=>{
  setBusy(true);setError('');setNotice('');
  try{await action();}catch(e){setError(e instanceof Error?e.message:'Could not save the quote action.');}
  finally{setBusy(false);}
 };
 const issue=()=>void run(async()=>{
  const organizationId=getActiveOrganizationId(),userId=(await supabase.auth.getSession()).data.session?.user.id;
  if(!organizationId||!userId||getActiveOrganizationId()!==organizationId)throw new Error('Choose your business and sign in before creating a review link.');
  const scope={organizationId,userId};
  const result=await apiPost<{token:string;review:{id:string}}>(path,{expectedVersion:quote.updated_at},scope);
  const url=new URL('/quote-review',window.location.origin);url.hash=result.token;
  setLink(url.toString());setIssued({id:result.review.id,scope});setRecipient(null);setDelivery(null);
  setNotice(current?'New link created. The previous unused link was revoked.':'Link created. Share it with the intended customer.');await load();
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
 const linkedWhatsApp=async(scope:ApiWriteScope)=>{
  const result=await apiGet<{conversations?:Array<{kind:string; customerId:string|null;prospectPartyId?:string|null;name:string;phone:string|null;channels:string[];replyContacts?:{WHATSAPP?:string}}>}>('/communications/conversations',scope);
  const matches=(result.conversations??[]).filter(c=>(quote.customer_id?c.kind==='CUSTOMER'&&c.customerId===quote.customer_id:c.kind==='PROSPECT'&&!!quote.prospect_party_id&&c.prospectPartyId===quote.prospect_party_id)&&c.channels?.includes('WHATSAPP')&&c.replyContacts?.WHATSAPP&&c.phone);
  const unique=new Map(matches.map(c=>[c.replyContacts!.WHATSAPP!,c]));
  if(unique.size!==1)throw new Error('There is not exactly one linked WhatsApp conversation for this customer. Use the share option below to choose the intended recipient.');
  const [contactId,contact]=[...unique.entries()][0];
  return {contactId,name:contact.name,phone:contact.phone!};
 };
 const prepareBusinessMessage=()=>void run(async()=>{
  if(!issued||!link||!canMessage||!open||current?.id!==issued.id||getActiveOrganizationId()!==issued.scope.organizationId)throw new Error('Create a current review link in this business first.');
  setRecipient(null);
  const contact=await linkedWhatsApp(issued.scope);
  const history=await apiGet<{messages?:Array<{direction:string;channel:string;occurred_at:string}>}>('/communications/messages?limit=100&channel=WHATSAPP&contactId='+encodeURIComponent(contact.contactId),issued.scope);
  const recent=(history.messages??[]).some(m=>m.direction==='INBOUND'&&m.channel==='WHATSAPP'&&Date.parse(m.occurred_at)<=Date.now()&&Date.now()-Date.parse(m.occurred_at)<24*60*60*1000);
  if(!recent)throw new Error('The WhatsApp reply window is closed. The customer must message the business again before you can send this review link here.');
  setRecipient(contact);
 });
 const messageText='Please review quote '+quote.quote_number+': '+link;
 const sendBusinessMessage=()=>void run(async()=>{
  if(!issued||!recipient||!link||!canMessage||!open||current?.id!==issued.id||getActiveOrganizationId()!==issued.scope.organizationId)throw new Error('The quote, workspace or linked customer changed. Check the recipient again.');
  const latest=await linkedWhatsApp(issued.scope);
  if(latest.contactId!==recipient.contactId||latest.phone!==recipient.phone){setRecipient(null);throw new Error('The linked WhatsApp contact changed. Check the recipient again.');}
  // A review link has a single provider send attempt. A network retry reuses the
  // same ID and the server checks both recipient and text; no duplicate send.
  const result=await apiPost<{message:{id:string;delivery_status:string}}>('/communications/whatsapp/send',{
   contactId:recipient.contactId,textBody:messageText,idempotencyKey:'quote-review:'+issued.id,
  },issued.scope);
  setDelivery({id:result.message.id,status:result.message.delivery_status});
 });
 const finalize=(event:FormEvent)=>{
  event.preventDefault();if(!approval||busy)return;
  void run(async()=>{
   const result=await apiPost<{invoice:Invoice}>(path+'/'+encodeURIComponent(approval.id)+'/finalize',dueDate?{dueDate}:{});
   setNotice('Invoice raised from the customer’s recorded approval. No payment was taken.');onInvoice(result.invoice);
  });
 };
 const open=current&&!current.decision&&Date.parse(current.expires_at)>Date.now();
 return <section className="panel form-stack" aria-label="Customer quote approval">
  <h3>Customer’s answer</h3>
  <p className="muted">Send the customer a private link to approve or decline this quote. It takes no payment and does not check who opened it.</p>
  {current?.decision&&<p><strong>{current.decision==='APPROVED'?'Approved':'Declined'}</strong> · {current.decided_by_name} (name supplied) · {current.decided_at?time(current.decided_at):''}</p>}
  {open&&<p>Review link open until {time(current.expires_at)}.</p>}
  {quote.status==='ACCEPTED'&&reviews.some(r=>r.finalized_invoice_id)&&<p>Invoice raised from the customer’s recorded approval.</p>}
  {canWrite&&loaded&&quote.status==='SENT'&&!current?.decision&&<div className="button-row">
   <button type="button" className="button button-dark" disabled={busy} onClick={issue}>{open?'Replace review link':'Create review link'}</button>
   {open&&<button type="button" className="button button-light" disabled={busy} onClick={()=>void run(async()=>{
    await apiPost(path+'/'+encodeURIComponent(current.id)+'/revoke',{});setLink('');setIssued(null);setRecipient(null);setDelivery(null);setNotice('Review link revoked.');await load();
   })}>Revoke link</button>}
  </div>}
  {link&&<div className="form-stack">
   <label>Private review link<input className="field" type="text" readOnly value={link}/></label>

   {canMessage&&issued&&open&&!delivery&&<button type="button" className="button button-light" disabled={busy} onClick={prepareBusinessMessage}>Find linked business WhatsApp chat</button>}
   {recipient&&!delivery&&open&&<div className="panel form-stack">
    <p><strong>To:</strong> {recipient.name} · {recipient.phone}</p>
    <p>{messageText}</p>
    <button type="button" className="button button-dark" disabled={busy} onClick={sendBusinessMessage}>Send review link from business WhatsApp</button>
   </div>}
   {delivery&&<p role="status">Business WhatsApp: {delivery.status==='DELIVERED'?'Delivered':delivery.status==='READ'?'Read':delivery.status==='SENT'?'Sent':delivery.status==='FAILED'?'Not delivered':'Not confirmed'} · <Link to={quote.customer_id?'/workspace/messages?customer='+encodeURIComponent(quote.customer_id):'/workspace/messages'}>View customer conversation</Link></p>}
   <button type="button" className="button button-light" onClick={()=>void share()}>Share on WhatsApp or copy link</button>
  </div>}
  {canWrite&&approval&&<form className="form-stack" onSubmit={finalize}>
   <p>The customer already approved. Raise an invoice when you’re ready to send it. This does not mark it paid.</p>
   {!quote.customer_id&&<p>This also makes the saved prospect a customer without creating a second contact.</p>}
   <label>Invoice due date<input className="field" type="date" value={dueDate} onChange={event=>setDueDate(event.target.value)}/></label>
   <button className="button button-dark" disabled={busy}>Raise invoice from customer approval</button>
  </form>}
  <button type="button" className="button button-light" onClick={()=>void load()} disabled={busy}>Check for customer response</button>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 </section>;
}
