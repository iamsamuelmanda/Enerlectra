import { plainTime, plainMoney } from '@/lib/calendar-days';
import {useEffect,useState,type FormEvent} from 'react';
import { privateLinkToken } from '@/lib/private-link';

type Decision='APPROVED'|'DECLINED';
type Review={businessName:string;quoteNumber:string;currency:string;subtotal:number;tax:number;total:number;expiresAt:string;
 lines:{description:string;quantity:number;unitPrice:number;lineTotal:number}[]};
type Receipt={decision:Decision;decidedAt:string};
const readToken=()=>privateLinkToken('quote-review');
const unavailable='This quote link is no longer available. Ask the business for a new link.';
async function call<T>(action:'resolve'|'decide',body:object):Promise<T>{
 const response=await fetch('/api/public/quote-review/'+action,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},
  credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',body:JSON.stringify(body)});
 const data=await response.json();
 if(!response.ok)throw new Error(typeof data?.error==='string'?data.error:unavailable);
 return data as T;
}
export default function QuoteReview(){
 const [token]=useState(readToken);
 const [review,setReview]=useState<Review|null>(null);
 const [receipt,setReceipt]=useState<Receipt|null>(null);
 const [error,setError]=useState('');
 const [decision,setDecision]=useState<Decision|null>(null);
 const [name,setName]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  document.title='Review your quote | Enerlectra';
  if(window.location.hash)window.history.replaceState(window.history.state,'',window.location.pathname);
  let active=true;
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)){setError(unavailable);return;}
  call<Review|Receipt>('resolve',{token}).then(data=>{
   if(!active)return;
   if('decision' in data)setReceipt(data);else setReview(data);
  }).catch(e=>{if(active)setError(e instanceof Error?e.message:unavailable);});
  return ()=>{active=false;};
 },[token]);
 const submit=async(event:FormEvent)=>{
  event.preventDefault();if(busy||!decision||name.trim().length<2)return;
  setBusy(true);setError('');
  try{setReceipt(await call<Receipt>('decide',{token,decision,name:name.trim()}));}
  catch(e){setError(e instanceof Error?e.message:'Could not confirm your response.');}
  finally{setBusy(false);}
 };
 const money=(amount:number)=>review?.currency+' '+plainMoney(Number(amount));
 return <div className="mx-auto my-10 max-w-2xl px-5">
  <p className="mb-3 text-sm font-medium">Enerlectra · Quote review</p>
  {receipt?<section className="panel form-stack">
   <h1>{receipt.decision==='APPROVED'?'Approval recorded':'Decline recorded'}</h1>
   <p>{receipt.decision==='APPROVED'?'The business can see your approval. No payment was taken.':'The business can see that you declined. No payment was taken.'}</p>
  </section>:review?<section className="panel form-stack">
   <h1>{review.businessName||'Your quote'}</h1><p>Quote {review.quoteNumber}</p>
   <ul className="divide-y">{review.lines.map((line,index)=><li className="py-2" key={index}>
    <b>{line.description}</b><p>{line.quantity} × {money(line.unitPrice)} · {money(line.lineTotal)}</p>
   </li>)}</ul>
   <p>Subtotal {money(review.subtotal)} · VAT {money(review.tax)}<br/><strong>Total {money(review.total)}</strong></p>
   <p>Reply before {plainTime(review.expiresAt)}.</p>
   {!decision?<div className="button-row">
    <button type="button" className="button button-dark" onClick={()=>setDecision('APPROVED')}>Approve this quote</button>
    <button type="button" className="button button-light" onClick={()=>setDecision('DECLINED')}>Decline this quote</button>
   </div>:<form className="form-stack" onSubmit={event=>void submit(event)}>
    <p>{decision==='APPROVED'?'Confirm approval of the quote shown above.':'Confirm that you do not want to go ahead with this quote.'}</p>
    <label>Your name<input className="field" required minLength={2} maxLength={100} value={name} onChange={event=>setName(event.target.value)}/></label>
    <p className="muted">Your name and response will be shared with the business. This link does not verify identity or take payment.</p>
    <div className="button-row">
     <button className="button button-dark" disabled={busy||name.trim().length<2}>{busy?'Submitting…':decision==='APPROVED'?'Confirm approval':'Confirm decline'}</button>
     <button type="button" className="button button-light" disabled={busy} onClick={()=>setDecision(null)}>Back</button>
    </div>
   </form>}
  </section>:!error?<p role="status">Loading your quote…</p>:null}
  {error&&<p role="alert">{error}</p>}
 </div>;
}
