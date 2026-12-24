import PaygOpsCaseEvidence from './PaygOpsCaseEvidence';
import { useMemo, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { savePaymentReconciliationReview, type PaymentReconciliationReview as Review } from '@/lib/operational-api';

type Props={id:string;status:string;transactionReference?:unknown;transactionAmount?:unknown;currency?:unknown;settlementReference?:unknown;settlementAmount?:unknown;details?:unknown;recordEvidence?:unknown;outcome?:string|null;providerReviewCue?:boolean;paygOpsEligible?:boolean;canWrite:boolean;onChanged:()=>void};
const resultLabels:Record<Review['decision'],string>={MATCHED:'Amount and currency match',PARTIALLY_MATCHED:'Part of the amount matched',UNMATCHED:'No settlement record found',DISPUTED:'Details do not agree'};
const text=(value:unknown)=>typeof value==='string'?value.trim():'';
function money(currency:unknown,amount:unknown){
 if(amount===null||amount===undefined||amount===''||!Number.isFinite(Number(amount)))return '';
 return [text(currency),Number(amount).toFixed(2)].filter(Boolean).join(' ');
}
function references(evidence:unknown){return Array.isArray(evidence)?[...new Set(evidence.flatMap(item=>{
 const reference=item&&typeof item==='object'?text(item.reference):'';
 return reference?[reference]:[];
 }))]:[];}

export default function PaymentReconciliationReview({id,status,transactionReference,transactionAmount,currency,settlementReference,settlementAmount,details,recordEvidence,outcome,providerReviewCue,paygOpsEligible,canWrite,onChanged}:Props){
 const saved=details&&typeof details==='object'?details as Record<string,unknown>:{};
 const history=useMemo(()=>Array.isArray(saved.reconciliationReviews)?saved.reconciliationReviews as Review[]:[],[saved.reconciliationReviews]);
 const latest=history[history.length-1];
 const older=[...history].reverse().slice(1);
 const extraEvidence=references(recordEvidence).filter(reference=>!history.some(item=>text(item.evidenceReference)===reference));
 const finalNote=text(outcome);
 const recordNote=text(saved.description);
 const csv=saved.csvImport&&typeof saved.csvImport==='object'?saved.csvImport as Record<string,unknown>:null;
 const transaction=money(currency,transactionAmount);
 const settlement=money(latest?.settlementCurrency,settlementAmount);
 const result=status==='RESOLVED'?'Resolved':resultLabels[status as Review['decision']]||'Awaiting review';
 const [decision,setDecision]=useState<Review['decision'] | ''>(''),[reference,setReference]=useState(String(settlementReference||'')),[amount,setAmount]=useState(settlementAmount===null||settlementAmount===undefined?'':String(settlementAmount)),[settlementCurrency,setSettlementCurrency]=useState(String(currency||'')),[note,setNote]=useState(''),[evidence,setEvidence]=useState(''),[busy,setBusy]=useState(false);
 const decisions=Object.keys(resultLabels) as Review['decision'][];
 const locked=status==='RESOLVED',needsSettlement=decision!==''&&decision!=='UNMATCHED';
 const submit=async(event:FormEvent)=>{event.preventDefault();if(!decision||!note.trim()||!evidence.trim()||(needsSettlement&&(!reference.trim()||!amount||!settlementCurrency.trim())))return;setBusy(true);try{await savePaymentReconciliationReview(id,{decision,...(needsSettlement?{settlementReference:reference.trim(),settlementAmount:Number(amount),currency:settlementCurrency.trim()}:{}),note:note.trim(),evidenceReference:evidence.trim()});toast.success('Payment review saved.');setNote('');setEvidence('');onChanged();}catch(error){toast.error(error instanceof Error?error.message:'Could not save the payment review.');}finally{setBusy(false);}};
 return <section className="panel form-stack" aria-label="Payment reconciliation">
  <div><h4>Payment check result: {result}</h4>
   <p className="muted">{latest?'Your team recorded this review. It does not confirm settlement automatically.':'This check has no team-recorded settlement review.'}</p>
  </div>
  {latest&&<div><h4>Latest team review</h4>
   <p>{resultLabels[latest.decision]||'Review recorded'} · {new Date(latest.recordedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</p>
   {text(latest.evidenceReference)&&<p><b>Evidence:</b> {latest.evidenceReference}</p>}
   {text(latest.note)&&<p>{latest.note}</p>}
   {latest.settlementAmount!==null&&<p><b>Amounts compared:</b> {money(latest.transactionCurrency,latest.transactionAmount)} and {money(latest.settlementCurrency,latest.settlementAmount)}</p>}
   {text(latest.settlementReference)&&text(latest.settlementReference)!==text(settlementReference)&&<p><b>Reviewed settlement reference:</b> {latest.settlementReference}</p>}

  </div>}
  {finalNote&&!history.some(item=>text(item.note)===finalNote)&&<p><b>{locked?'Resolution note:':'Outcome:'}</b> {finalNote}</p>}
  {extraEvidence.length>0&&<div><h4>Other evidence</h4><ul>{extraEvidence.map(reference=><li key={reference}>{reference}</li>)}</ul></div>}
  {paygOpsEligible&&!locked&&<PaygOpsCaseEvidence key={id} id={id}/>}
  {providerReviewCue&&!locked&&<p className="notice">Ellie found a provider collection for this payment check. Compare it with the settlement record before saving a review. The provider status alone does not confirm settlement.</p>}
  <dl>
   <div><dt>Transaction</dt><dd>{[text(transactionReference),transaction].filter(Boolean).join(' · ')||'Unavailable'}</dd></div>
   {(text(settlementReference)||settlement)&&<div><dt>Settlement on record</dt><dd>{[text(settlementReference),settlement].filter(Boolean).join(' · ')}</dd></div>}
   {csv&&text(csv.fileName)&&<div><dt>Imported from</dt><dd>{text(csv.fileName)}{typeof csv.rowNumber==='number'&&' · Row '+csv.rowNumber}</dd></div>}
  </dl>
  {recordNote&&recordNote!==finalNote&&!history.some(item=>text(item.note)===recordNote)&&<p><b>Notes:</b> {recordNote}</p>}
  {older.length>0&&<details><summary>Earlier reviews ({older.length})</summary><ol>{older.map(item=><li key={item.id}><b>{resultLabels[item.decision]||'Review recorded'}</b><p>{new Date(item.recordedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {money(item.transactionCurrency,item.transactionAmount)}{item.settlementAmount!==null? ' compared with '+money(item.settlementCurrency,item.settlementAmount):''}</p>{text(item.settlementReference)&&<p>Settlement reference: {item.settlementReference}</p>}{text(item.evidenceReference)&&<p>Evidence: {item.evidenceReference}</p>}{text(item.note)&&<p>{item.note}</p>}</li>)}</ol></details>}
  {canWrite&&!locked?<form className="form-stack" onSubmit={event=>void submit(event)}><label className="field-wrap"><span className="field-label">What does your statement show?</span><select className="field" value={decision} onChange={event=>setDecision(event.target.value as Review['decision'] | '')}><option value="">Choose what you found</option>{decisions.map(result=><option key={result} value={result}>{resultLabels[result]}</option>)}</select></label>{needsSettlement&&<><div className="two-fields"><label className="field-wrap"><span className="field-label">Bank or provider reference *</span><input className="field" maxLength={160} required value={reference} onChange={event=>setReference(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Amount received *</span><input className="field" type="number" min="0.01" step="0.01" required value={amount} onChange={event=>setAmount(event.target.value)}/></label></div><label className="field-wrap"><span className="field-label">Currency received *</span><input className="field" maxLength={3} minLength={3} required value={settlementCurrency} onChange={event=>setSettlementCurrency(event.target.value.toUpperCase())}/></label></>}{decision&&<><label className="field-wrap"><span className="field-label">Review note *</span><textarea className="field" rows={2} maxLength={2000} required value={note} onChange={event=>setNote(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Where did you check? *</span><input className="field" maxLength={300} required value={evidence} onChange={event=>setEvidence(event.target.value)} placeholder="For example, a bank statement line or a receipt"/></label></>}<button className="button button-dark" disabled={busy||!decision||!note.trim()||!evidence.trim()||(needsSettlement&&(!reference.trim()||!amount||!settlementCurrency.trim()))}>{busy?'Saving…':'Save payment review'}</button></form>:<p className="muted">{locked?'This payment check is resolved.':'You do not have access to update this payment check.'}</p>}
 </section>;
}
