import PaygOpsCaseEvidence from './PaygOpsCaseEvidence';
import EllieInlineHelper from './EllieInlineHelper';
import { plainMoney } from '@/lib/calendar-days';
import { useMemo, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { savePaymentReconciliationReview, type PaymentReconciliationReview as Review } from '@/lib/operational-api';

type PaymentFinding={code:string;finding:string;recommendation:string};
type Props={id:string;status:string;transactionReference?:unknown;transactionAmount?:unknown;currency?:unknown;settlementReference?:unknown;settlementAmount?:unknown;feeAmount?:unknown;findings?:PaymentFinding[];details?:unknown;recordEvidence?:unknown;outcome?:string|null;providerReviewCue?:boolean;paygOpsEligible?:boolean;canWrite:boolean;onChanged:()=>void};
const resultLabels:Record<Review['decision'],string>={MATCHED:'Amount and currency match',PARTIALLY_MATCHED:'Part of the amount matched',UNMATCHED:'No settlement record found',DISPUTED:'Details do not agree'};
const text=(value:unknown)=>typeof value==='string'?value.trim():'';
function money(currency:unknown,amount:unknown){
 if(amount===null||amount===undefined||amount===''||!Number.isFinite(Number(amount)))return '';
 return [text(currency),plainMoney(Number(amount))].filter(Boolean).join(' ');
}
function references(evidence:unknown){return Array.isArray(evidence)?[...new Set(evidence.flatMap(item=>{
 const reference=item&&typeof item==='object'?text(item.reference):'';
 return reference?[reference]:[];
 }))]:[];}

export default function PaymentReconciliationReview({id,status,transactionReference,transactionAmount,currency,settlementReference,settlementAmount,feeAmount,findings=[],details,recordEvidence,outcome,providerReviewCue,paygOpsEligible,canWrite,onChanged}:Props){
 const saved=details&&typeof details==='object'?details as Record<string,unknown>:{};
 const history=useMemo(()=>Array.isArray(saved.reconciliationReviews)?saved.reconciliationReviews as Review[]:[],[saved.reconciliationReviews]);
 const latest=history[history.length-1];
 const older=[...history].reverse().slice(1);
 const extraEvidence=references(recordEvidence).filter(reference=>!history.some(item=>text(item.evidenceReference)===reference));
 const finalNote=text(outcome);
 const recordNote=text(saved.description);
 const csv=saved.csvImport&&typeof saved.csvImport==='object'?saved.csvImport as Record<string,unknown>:null;
 // A payment noted by staff without a reference carries an internal code, which nobody should see or send.
 const paymentReference=/^staff:/.test(text(transactionReference))?'':text(transactionReference);
 const transaction=money(currency,transactionAmount);
 const settlement=money(latest?.settlementCurrency??currency,settlementAmount);
 const reversed=(saved.statementEvidence as {status?:string}|undefined)?.status==='REVERSED';
 const result=status==='RESOLVED'?'Resolved':reversed?'Payment reversed':resultLabels[status as Review['decision']]||'Awaiting review';
 const [decision,setDecision]=useState<Review['decision'] | ''>(''),[reference,setReference]=useState(String(settlementReference||'')),[amount,setAmount]=useState(settlementAmount===null||settlementAmount===undefined?'':String(settlementAmount)),[settlementCurrency,setSettlementCurrency]=useState(String(currency||'')),[fee,setFee]=useState(Number(feeAmount)>0?String(feeAmount):''),[note,setNote]=useState(''),[evidence,setEvidence]=useState(''),[busy,setBusy]=useState(false);
 const decisions=Object.keys(resultLabels) as Review['decision'][];
 const locked=status==='RESOLVED',needsSettlement=decision!==''&&decision!=='UNMATCHED';
 // A match means the statement shows this same amount, so nobody types it again.
 const confirmation=saved.providerConfirmation&&typeof saved.providerConfirmation==='object'?saved.providerConfirmation as {testMoney?:boolean;confirmedAt?:string}:null;
 const savedFee=Number(feeAmount)>0?Number(feeAmount):0;
 const choose=(next:Review['decision'] | '')=>{setDecision(next);if(next==='MATCHED'&&!amount&&Number(transactionAmount)>0)setAmount(String(transactionAmount));};
 const submit=async(event:FormEvent)=>{event.preventDefault();if(!decision||!note.trim()||!evidence.trim()||(needsSettlement&&(!reference.trim()||!amount||!settlementCurrency.trim())))return;setBusy(true);try{await savePaymentReconciliationReview(id,{decision,...(needsSettlement?{settlementReference:reference.trim(),settlementAmount:Number(amount),...(fee||savedFee?{feeAmount:Number(fee||0)}:{}),currency:settlementCurrency.trim()}:{}),note:note.trim(),evidenceReference:evidence.trim()});toast.success('Payment review saved.');setNote('');setEvidence('');onChanged();}catch(error){toast.error(error instanceof Error?error.message:'Could not save the payment review.');}finally{setBusy(false);}};
 return <section className="panel form-stack" aria-label="Payment reconciliation">
  <div><h4>Payment check result: {result}</h4>
   <p className="muted">{latest?reversed?'The statement says this money went back.':'Your team recorded this review. It does not confirm settlement automatically.':reversed?'The statement says this money went back.':csv&&settlement?'Matched from your imported statement.':'This check has no team-recorded settlement review.'}</p>
  </div>
  {confirmation&&<p className="notice">{confirmation.testMoney?'Test payment. Your provider’s test account reported it as paid, and no real money moved.':'Your provider confirmed the customer paid'+(confirmation.confirmedAt?' on '+new Date(confirmation.confirmedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}):'')+'.'}{!confirmation.testMoney&&!settlement?' The settlement to your account is still to be matched.':''}</p>}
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
  <dl className="grid grid-cols-1 gap-3 rounded border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
   <div><dt className="text-xs font-medium text-slate-500">Transaction</dt><dd className="mt-0.5 font-semibold">{transaction||'Unavailable'}</dd><dd className="text-xs text-slate-600">{paymentReference||'No reference given'}</dd></div>
   <div><dt className="text-xs font-medium text-slate-500">Settlement on record</dt><dd className="mt-0.5 font-semibold">{settlement||(settlementAmount!==null&&settlementAmount!==undefined&&settlementAmount!==''?money(currency,settlementAmount):'Not recorded')}</dd><dd className="text-xs text-slate-600">{text(settlementReference)||'No reference given'}</dd></div>
   <div><dt className="text-xs font-medium text-slate-500">Difference</dt><dd className="mt-0.5 font-semibold">{(() => {
     const tx = Number(transactionAmount), st = Number(settlementAmount);
     if (reversed) return <span className="text-amber-700">Reversed</span>;
     if (!Number.isFinite(tx) || settlementAmount === null || settlementAmount === undefined || settlementAmount === '' || !Number.isFinite(st)) return 'Awaiting amount';
     const diff = Math.round((st + savedFee - tx) * 100) / 100;
     if (diff === 0 && savedFee > 0) return <span className="text-emerald-700">Matches after the {money(currency, savedFee)} fee</span>;
     if (diff === 0) return <span className="text-emerald-700">Exact match</span>;
     return <span className={diff < 0 ? 'text-amber-700' : 'text-slate-800'}>{money(currency, Math.abs(diff))} {diff < 0 ? 'short' : 'over'}</span>;
   })()}</dd><dd className="text-xs text-slate-600">{csv&&text(csv.fileName)?`${text(csv.fileName)}${typeof csv.rowNumber==='number'?' · Row '+csv.rowNumber:''}`:'Manual check'}</dd></div>
  </dl>
  {!locked&&findings.length>0&&<section className="form-stack" aria-label="What Ellie noticed"><h4>What Ellie noticed</h4>{findings.map(item=><div key={item.code}><p><b>{item.finding}</b></p><p>{item.recommendation}</p></div>)}<p className="muted">Nothing changes until someone on your team records it.</p></section>}
  {!locked && (() => {
    const tx = Number(transactionAmount), st = Number(settlementAmount);
    const hasSettlement = settlementAmount !== null && settlementAmount !== undefined && settlementAmount !== '' && Number.isFinite(st);
    const diff = Number.isFinite(tx) && hasSettlement ? Math.round((st + savedFee - tx) * 100) / 100 : null;
    // A provider confirmed it, so the customer has nothing to prove. The findings below say what to check.
    if (confirmation || reversed || findings.length > 0) return null;
    const suggestedDecision: Review['decision'] = diff === 0 ? 'MATCHED' : diff !== null && diff < 0 ? 'PARTIALLY_MATCHED' : diff !== null && diff > 0 ? 'DISPUTED' : 'UNMATCHED';
    const summary = diff === 0
      ? `The settlement${savedFee > 0 ? ' and the ' + money(currency, savedFee) + ' fee add up to' : ' equals'} the ${money(currency, tx)} payment. Verify reference ${text(settlementReference) || paymentReference || 'on your statement'}, then confirm as matched.`
      : diff !== null && diff < 0
        ? `Settlement is ${money(currency, Math.abs(diff))} short of ${money(currency, tx)}. This is often the provider’s fee. If your statement shows one, enter it below.`
        : diff !== null && diff > 0
          ? `Settlement is ${money(currency, Math.abs(diff))} higher than the transaction. Check whether the customer paid two invoices together.`
          : 'No settlement amount is recorded yet. Search your Airtel Money, MTN, or bank statement by reference before marking unmatched.';
    const draftText = diff !== null && diff < 0
      ? `Hi, we received ${money(currency, st)} ${paymentReference ? 'against reference ' + paymentReference : 'from you'}, leaving ${money(currency, Math.abs(diff))} short of ${money(currency, tx)}. Could you confirm if that was a transfer fee or a part payment?`
      : `Hi, could you share the transaction reference or screenshot for your payment of ${transaction || 'this balance'} so we can match it on our statement?`;
    return (
      <EllieInlineHelper
        title={diff === 0 ? 'Amounts match' : diff !== null && diff < 0 ? `${money(currency, Math.abs(diff))} short` : diff !== null && diff > 0 ? `${money(currency, Math.abs(diff))} over` : 'Check statement'}
        summary={summary}
        draftLabel="Customer check-in draft"
        draftText={draftText}
        actions={canWrite ? [{
          label: `Fill "${resultLabels[suggestedDecision]}"`,
          onApply: () => {
            setDecision(suggestedDecision);
            if (!note.trim()) setNote(summary);
          },
        }] : []}
      />
    );
  })()}
  {recordNote&&recordNote!==finalNote&&!history.some(item=>text(item.note)===recordNote)&&<p><b>Notes:</b> {recordNote}</p>}
  {older.length>0&&<details><summary>Earlier reviews ({older.length})</summary><ol>{older.map(item=><li key={item.id}><b>{resultLabels[item.decision]||'Review recorded'}</b><p>{new Date(item.recordedAt).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})} · {money(item.transactionCurrency,item.transactionAmount)}{item.settlementAmount!==null? ' compared with '+money(item.settlementCurrency,item.settlementAmount):''}</p>{text(item.settlementReference)&&<p>Settlement reference: {item.settlementReference}</p>}{text(item.evidenceReference)&&<p>Evidence: {item.evidenceReference}</p>}{text(item.note)&&<p>{item.note}</p>}</li>)}</ol></details>}
  {reversed&&!locked?null:canWrite&&!locked?<form className="form-stack" onSubmit={event=>void submit(event)}><label className="field-wrap"><span className="field-label">What does your statement show?</span><select className="field" value={decision} onChange={event=>choose(event.target.value as Review['decision'] | '')}><option value="">Choose what you found</option>{decisions.map(result=><option key={result} value={result}>{resultLabels[result]}</option>)}</select></label>{needsSettlement&&<><div className="two-fields"><label className="field-wrap"><span className="field-label">Bank or provider reference *</span><input className="field" maxLength={160} required value={reference} onChange={event=>setReference(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Amount received *</span><input className="field" type="number" min="0.01" step="0.01" required value={amount} onChange={event=>{setAmount(event.target.value);}}/></label></div><label className="field-wrap"><span className="field-label">Provider’s fee, if any</span><input className="field" type="number" min="0" step="0.01" value={fee} onChange={event=>setFee(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Currency received *</span><input className="field" maxLength={3} minLength={3} required value={settlementCurrency} onChange={event=>setSettlementCurrency(event.target.value.toUpperCase())}/></label></>}{decision&&<><label className="field-wrap"><span className="field-label">Review note *</span><textarea className="field" rows={2} maxLength={2000} required value={note} onChange={event=>setNote(event.target.value)}/></label><label className="field-wrap"><span className="field-label">Where did you check? *</span><input className="field" maxLength={300} required value={evidence} onChange={event=>setEvidence(event.target.value)} placeholder="For example, a bank statement line or a receipt"/></label></>}<button className="button button-dark" disabled={busy||!decision||!note.trim()||!evidence.trim()||(needsSettlement&&(!reference.trim()||!amount||!settlementCurrency.trim()))}>{busy?'Saving…':'Save payment review'}</button></form>:<p className="muted">{locked?'This payment check is resolved.':'You do not have access to update this payment check.'}</p>}
 </section>;
}
