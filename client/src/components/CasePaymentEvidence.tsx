import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiGet, apiPost } from '@/lib/api';

type Balance = { id:string; title:string; currency:string; paid:number; remaining:number };
type Payment = {
  id: string; amount: number; currency: string; paidAt: string | null; reference: string | null;
  recordedByStaff: boolean; paymentStatus: string | null; reconciliationStatus: string; tokenStatus: string; applied: boolean; corrected:boolean; balance: Balance | null;
};
type Evidence = { enabled: boolean; businessName: string | null; records: Payment[]; canRecord: boolean; canMarkTokenPending?:boolean; obligations: Balance[]; currency?:string|null };
const states: Record<string, string> = { NOT_TRACKED:'Not recorded', PENDING:'Pending', DELIVERED:'Delivered', FAILED:'Not delivered' };
const paymentState = (payment: Payment) => payment.paymentStatus === 'REVERSED' ? 'Reversal reported' :
  payment.paymentStatus === 'CONFIRMED' && ['MATCHED','PARTIALLY_MATCHED','RESOLVED'].includes(payment.reconciliationStatus) ?
    'Verified against an imported merchant statement' : payment.recordedByStaff ? 'Recorded by staff' : 'Payment check';
const money = (payment: Payment) => payment.currency + ' ' + Number(payment.amount).toFixed(2);
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString('en-GB') : '';

export default function CasePaymentEvidence({ caseId, source='support' }: { caseId: string; source?:'support'|'customer'|'invoice' }) {
  const paths={support:'customer-support/records',customer:'customers',invoice:'invoices'};
  const path='/capability-operations/'+paths[source]+'/'+encodeURIComponent(caseId)+'/payments';
  const [evidence,setEvidence] = useState<Evidence | null>(null);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const [open,setOpen] = useState(false);
  const [ack,setAck] = useState('');
  const pending = useRef<{key:string; payload:string} | null>(null);
  const pendingTokens = useRef(new Map<string,string>());
  const load = useCallback(async () => {
    try { setEvidence(await apiGet<Evidence>(path)); }
    catch { setError('Could not load payment evidence.'); }
  },[path]);
  useEffect(() => {void load();},[load]);
  if (!evidence) return error ? <p role="alert">{error}</p> : null;
  if (!evidence.enabled) return null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !evidence.canRecord) return;
    const form=new FormData(event.currentTarget);
    const entry=(key:string)=>String(form.get(key)??'').trim();
    const date=new Date(entry('date'));
    if(!Number.isFinite(date.getTime())){setError('Enter the date and time of the payment.');return;}
    const body={obligationId:entry('obligation')||null,amount:Number(entry('amount')),currency:entry('currency').toUpperCase(),paidAt:date.toISOString(),
      method:entry('method'),providerKey:entry('provider')||null,merchantReference:entry('merchant')||null,paymentReference:entry('reference')||null};
    const payload=JSON.stringify(body);
    const key=pending.current?.payload===payload?pending.current.key:crypto.randomUUID();
    pending.current={key,payload};setBusy(true);setError('');setNotice('');
    try {
      await apiPost(path,{requestId:key,...body});
      pending.current=null;setOpen(false);setNotice('Payment recorded. It is not verified yet.');await load();
    } catch(e) {setError(e instanceof Error?e.message:'Could not record payment.');}
    finally {setBusy(false);}
  };

  const markTokenPending=async(payment:Payment)=>{
    if(busy || !evidence.canMarkTokenPending || payment.tokenStatus!=='NOT_TRACKED')return;
    const requestId=pendingTokens.current.get(payment.id)??crypto.randomUUID();
    pendingTokens.current.set(payment.id,requestId);setBusy(true);setError('');setNotice('');
    try{
      await apiPost(path+'/'+encodeURIComponent(payment.id)+'/token-pending',{requestId,expectedStatus:payment.tokenStatus});
      pendingTokens.current.delete(payment.id);setNotice('Waiting for the customer to confirm their token or credit.');await load();
    }catch(e){setError(e instanceof Error?e.message:'Could not save token status.');await load();}
    finally{setBusy(false);}
  };

  const acknowledgement=(payment:Payment)=>{
    const content=[evidence.businessName,'Payment acknowledgement',money(payment),when(payment.paidAt),
      payment.reference ? 'Reference: '+payment.reference : null,payment.balance ? 'Remaining balance: '+payment.balance.currency+' '+payment.balance.remaining.toFixed(2) : null,paymentState(payment),'Not a tax invoice.']
      .filter(Boolean).join('\n');
    setAck(content);
  };
  const share=async()=>{
    if(navigator.share){try{await navigator.share({text:ack});}catch(e){if(!(e instanceof DOMException&&e.name==='AbortError'))setError('Could not open sharing. Copy the message below.');}}
    else try{await navigator.clipboard.writeText(ack);setNotice('Copied. Choose the customer’s WhatsApp chat to share it.');}catch{setError('Select and copy the message below.');}
  };
  return <section className="panel form-stack" aria-label="Payment and token evidence">
    <h4>Payments and tokens</h4>
    {evidence.records.length===0 ? <p className="muted">No payment is linked here yet.</p> :
      <ul>{evidence.records.map(payment=><li key={payment.id}>
        <p><strong>{money(payment)}</strong> · {paymentState(payment)}</p>
        {payment.reference && <p>Reference: {payment.reference}</p>}
        {payment.balance && <p>{payment.balance.title}: {payment.balance.currency} {payment.balance.paid.toFixed(2)} applied · {payment.balance.remaining.toFixed(2)} still owed</p>}
        <p>Token or credit: {states[payment.tokenStatus]??'Not recorded'}</p>
        <p>{payment.paymentStatus==='REVERSED' ? payment.corrected?'Finance corrected the balance. The original record is retained.':'Ask finance to review any amount already applied.' :
          !payment.applied ? 'Not yet applied to the customer’s balance from this payment check.' :
            payment.tokenStatus==='DELIVERED'?'Payment applied to the balance.':'Payment applied. Check token delivery separately.'}</p>
        {evidence.canMarkTokenPending && payment.tokenStatus==='NOT_TRACKED' && payment.paymentStatus!=='REVERSED' &&
          <button type="button" className="button button-light" disabled={busy} onClick={()=>void markTokenPending(payment)}>Mark token as pending</button>}
        {payment.recordedByStaff && payment.paymentStatus!=='REVERSED' && evidence.businessName &&
          <button type="button" className="button button-light" onClick={()=>acknowledgement(payment)}>Prepare payment acknowledgement</button>}
      </li>)}</ul>}
    {ack && <div className="form-stack">
      <label>Payment acknowledgement<textarea className="field" readOnly rows={7} value={ack}/></label>
      <button type="button" className="button button-light" onClick={()=>void share()}>Share or copy acknowledgement</button>
    </div>}
    {evidence.canRecord && !open && <button type="button" className="button button-light" onClick={()=>setOpen(true)}>Record a payment</button>}
    {open && <form className="form-stack" onSubmit={event=>void submit(event)}>
      {evidence.obligations.length>0 && <label>Pays towards<select className="field" name="obligation">
        <option value="">Leave for Finance to link</option>{evidence.obligations.map(row=><option key={row.id} value={row.id}>{row.title} · {row.currency} {row.remaining.toFixed(2)} still owed</option>)}
      </select></label>}
      <label>Amount<input className="field" name="amount" inputMode="decimal" type="number" min="0.01" step="0.01" required/></label>
      <label>Currency<input className="field" name="currency" maxLength={3} defaultValue={evidence.currency??"ZMW"} readOnly={Boolean(evidence.currency)} required/></label>
      <label>Date and time paid<input className="field" name="date" type="datetime-local" required/></label>
      <label>Payment method<select className="field" name="method"><option value="MOBILE_MONEY">Mobile money</option><option value="CASH">Cash</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CARD">Card</option><option value="OTHER">Other</option></select></label>
      <label>Provider<input className="field" name="provider" maxLength={100} placeholder="For example, MTN"/></label>
      <label>Merchant account reference<input className="field" name="merchant" maxLength={160}/></label>
      <label>Payment reference<input className="field" name="reference" maxLength={160}/></label>
      <p className="muted">Enter the provider, merchant account and payment reference to match against a statement later. Do not enter a PIN.</p>
      <button className="button button-dark" disabled={busy}>{busy?'Recording…':'Save payment record'}</button>
    </form>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
