import { plainMoney, plainTime } from '@/lib/calendar-days';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiRequestError, apiGet, apiPost } from '@/lib/api';

type Balance = { id:string; title:string; currency:string; paid:number; remaining:number };
type Payment = {
  id: string; amount: number; currency: string; paidAt: string | null; reference: string | null;
  recordedByStaff: boolean; paymentStatus: string | null; reconciliationStatus: string; tokenStatus: string; applied: boolean; corrected:boolean; balance: Balance | null;
  receipts?: Receipt[]; confirmedByProvider?: boolean; testMoney?: boolean;
};
type Receipt = { channel: 'WHATSAPP_BUSINESS' | 'STAFF_SHARE'; at: string; status: string | null };
type ReceiptContact = { id: string; name: string | null; windowEndsAt: string | null };
type Evidence = { enabled: boolean; businessName: string | null; records: Payment[]; canRecord: boolean; canMarkTokenPending?:boolean; obligations: Balance[]; currency?:string|null; receiptContact?: ReceiptContact | null };
// A WhatsApp receipt shows what WhatsApp reported for the message itself.
const SENT: Record<string, string> = { QUEUED:'Sending', UNKNOWN:'Not confirmed yet', SENT:'Sent', DELIVERED:'Delivered', READ:'Read', FAILED:'Not sent' };
const receiptLine = (receipt: Receipt) => receipt.channel === 'WHATSAPP_BUSINESS'
  ? 'Receipt sent from your business WhatsApp · ' + (SENT[receipt.status ?? 'UNKNOWN'] ?? receipt.status ?? 'Not confirmed yet')
  : 'Receipt shared from a staff phone · Enerlectra can’t confirm it arrived';
const states: Record<string, string> = { NOT_TRACKED:'Not recorded', PENDING:'Pending', DELIVERED:'Delivered', FAILED:'Not delivered' };
const paymentState = (payment: Payment) => payment.testMoney && payment.paymentStatus !== 'REVERSED' ? 'Test payment, no real money' : payment.paymentStatus === 'REVERSED' ? 'Reversal reported' :
  payment.paymentStatus === 'CONFIRMED' && ['MATCHED','PARTIALLY_MATCHED','RESOLVED'].includes(payment.reconciliationStatus) ?
    'Verified against an imported merchant statement' : payment.confirmedByProvider ? 'Confirmed by your payment provider' : payment.recordedByStaff ? 'Recorded by staff' : 'Payment check';
const money = (payment: Payment) => payment.currency + ' ' + plainMoney(Number(payment.amount));
const when = (iso: string | null) => iso ? plainTime(iso) : '';

export type NotedPayment = { amount:string; reference:string; provider:string };

export default function CasePaymentEvidence({ caseId, source='support', receivePath, start }: { caseId: string; source?:'support'|'customer'|'invoice'; receivePath?:string; start?:NotedPayment }) {
  const paths={support:'customer-support/records',customer:'customers',invoice:'invoices'};
  const path='/capability-operations/'+paths[source]+'/'+encodeURIComponent(caseId)+'/payments';
  const [evidence,setEvidence] = useState<Evidence | null>(null);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const [open,setOpen] = useState(Boolean(start));
  const [ack,setAck] = useState('');
  const [ackPayment,setAckPayment] = useState<Payment | null>(null);
  // An unconfirmed WhatsApp send is retried with the same key, so the receipt can never go out twice.
  const pendingReceipt = useRef<{key:string; text:string} | null>(null);
  const pending = useRef<{key:string; payload:string} | null>(null);
  const pendingTokens = useRef(new Map<string,string>());
  const load = useCallback(async () => {
    try { setEvidence(await apiGet<Evidence>(path)); }
    catch { setError('Could not load payment evidence.'); }
  },[path]);
  useEffect(() => {void load();},[load]);
  if (!evidence) return error ? <p role="alert">{error}</p> : null;
  if (!evidence.enabled) return receivePath ? <section className="panel form-stack" aria-label="Payments">
    <h4>Payments</h4>
    <Link className="button button-light" to={receivePath}>Record a payment</Link>
    <p className="muted">For mobile money sent to your own number or till, the owner first turns on Payment reconciliation in Settings, under Work areas.</p>
  </section> : null;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || !evidence.canRecord) return;
    const form=new FormData(event.currentTarget);
    const entry=(key:string)=>String(form.get(key)??'').trim();
    const date=new Date(entry('date'));
    if(!Number.isFinite(date.getTime())){setError('Enter the date and time of the payment.');return;}
    if(date.getTime()>Date.now()){setError('That date and time are in the future. Enter when the money arrived.');return;}
    const body={obligationId:entry('obligation')||null,amount:Number(entry('amount')),currency:entry('currency').toUpperCase(),paidAt:date.toISOString(),
      method:entry('method'),providerKey:entry('provider')||null,merchantReference:entry('merchant')||null,paymentReference:entry('reference')||null};
    const payload=JSON.stringify(body);
    const key=pending.current?.payload===payload?pending.current.key:crypto.randomUUID();
    pending.current={key,payload};setBusy(true);setError('');setNotice('');
    try {
      await apiPost(path,{requestId:key,...body});
      pending.current=null;setOpen(false);setNotice(receivePath?'Payment noted. Match it to your statement in Payment reconciliation, then apply it to the balance.':'Payment noted. The balance changes once finance confirms it.');await load();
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
      payment.reference ? 'Reference: '+payment.reference : null,payment.balance ? 'Remaining balance: '+payment.balance.currency+' '+plainMoney(payment.balance.remaining) : null,paymentState(payment),'Not a tax invoice.']
      .filter(Boolean).join('\n');
    setAck(content);setAckPayment(payment);
  };
  const linkReceipt=async(payment:Payment,body:Record<string,string>)=>apiPost(path+'/'+encodeURIComponent(payment.id)+'/receipts',body);
  const contact=evidence.receiptContact??null;
  const windowOpen=Boolean(contact?.windowEndsAt&&Date.parse(contact.windowEndsAt)>Date.now());
  const sendReceipt=async()=>{
    if(busy||!ack||!ackPayment||!contact||!windowOpen)return;
    const key=pendingReceipt.current?.text===ack?pendingReceipt.current.key:crypto.randomUUID();
    pendingReceipt.current={key,text:ack};setBusy(true);setError('');setNotice('');
    try{
      const sent=await apiPost<{message:{id:string}}>('/communications/whatsapp/send',{contactId:contact.id,textBody:ack,idempotencyKey:'receipt:'+ackPayment.id+':'+key});
      pendingReceipt.current=null;
      try{await linkReceipt(ackPayment,{messageId:sent.message.id});setNotice('Sent from your business WhatsApp. Its delivery shows on the payment.');}
      catch{setNotice('Sent from your business WhatsApp, but it couldn’t be linked to this payment. It shows in the customer’s chat.');}
      if(source==='support')await apiPost('/communications/support-cases/'+encodeURIComponent(caseId)+'/whatsapp-replies',{messageId:sent.message.id}).catch(()=>undefined);
      setAck('');setAckPayment(null);
    }catch(e){
      const notSent=e instanceof ApiRequestError&&e.confirmedNotSent;
      if(notSent)pendingReceipt.current=null;
      const reason=e instanceof Error?e.message:'The receipt was not sent.';
      setError(notSent||!(e instanceof ApiRequestError)||e.status<500?'Not sent. '+reason:reason+' Sending again uses the same message, so it can’t go out twice.');
    }finally{setBusy(false);await load();}
  };
  // Fallback only: Enerlectra can't see whether a share from a staff phone arrived, so it's kept as unconfirmed.
  const share=async()=>{
    let shared=false;
    if(navigator.share){try{await navigator.share({text:ack});shared=true;}catch(e){if(!(e instanceof DOMException&&e.name==='AbortError'))setError('Could not open sharing. Copy the message below.');}}
    else try{await navigator.clipboard.writeText(ack);shared=true;setNotice('Copied. Paste it into the customer’s chat. Enerlectra can’t confirm it arrived.');}catch{setError('Select and copy the message below.');}
    if(shared&&ackPayment){try{await linkReceipt(ackPayment,{channel:'STAFF_SHARE',requestId:crypto.randomUUID()});}catch{/* the share itself already happened */}await load();}
  };
  return <section className="panel form-stack" aria-label="Payment and token evidence">
    <h4>Payments and tokens</h4>
    {evidence.records.length===0 ? <p className="muted">No payment is linked here yet.</p> :
      <ul>{evidence.records.map(payment=><li key={payment.id}>
        <p><strong>{money(payment)}</strong> · {paymentState(payment)}</p>
        {payment.reference && <p>Reference: {payment.reference}</p>}
        {payment.balance && <p>{payment.balance.title}: {payment.balance.currency} {plainMoney(payment.balance.paid)} applied · {plainMoney(payment.balance.remaining)} still owed</p>}
        <p>Token or credit: {states[payment.tokenStatus]??'Not recorded'}</p>
        {(payment.receipts??[]).map((receipt,index)=><p key={index} className="muted">{receiptLine(receipt)} · {when(receipt.at)}</p>)}
        <p>{payment.paymentStatus==='REVERSED' ? payment.corrected?'Finance corrected the balance. The original record is retained.':'Ask finance to review any amount already applied.' :
          !payment.applied ? 'Not yet applied to the customer’s balance from this payment check.' :
            payment.tokenStatus==='DELIVERED'?'Payment applied to the balance.':'Payment applied. Check token delivery separately.'}</p>
        {evidence.canMarkTokenPending && payment.tokenStatus==='NOT_TRACKED' && payment.paymentStatus!=='REVERSED' &&
          <button type="button" className="button button-light" disabled={busy} onClick={()=>void markTokenPending(payment)}>Mark token as pending</button>}
        {(payment.recordedByStaff || payment.confirmedByProvider) && !payment.testMoney && payment.paymentStatus!=='REVERSED' && evidence.businessName &&
          <button type="button" className="button button-light" onClick={()=>acknowledgement(payment)}>Prepare payment acknowledgement</button>}
      </li>)}</ul>}
    {ack && <div className="form-stack">
      <label>Payment acknowledgement<textarea className="field" readOnly rows={7} value={ack}/></label>
      {contact ? windowOpen
        ? <button type="button" className="button button-dark" disabled={busy} onClick={()=>void sendReceipt()}>{busy?'Sending…':'Send from business WhatsApp'+(contact.name?' to '+contact.name:'')}</button>
        : <p className="muted">WhatsApp lets your business number write for 24 hours after the customer’s last message, and that time has passed. When they write again, you can send it from here.</p>
        : <p className="muted">No single WhatsApp chat is linked to this customer, so the receipt can’t go from your business number. Link their chat in Messages first.</p>}
      <button type="button" className="button button-light" onClick={()=>void share()}>Share from this phone instead (not tracked)</button>
    </div>}
    {/* Finance records cash, bank and card money against the balance itself. Mobile money that reached the business’s own number
        or till is noted first, then checked against the statement. Everyone else leaves a note for finance to check. */}
    {receivePath && !open && <Link className="button button-light" to={receivePath}>Record a payment</Link>}
    {evidence.canRecord && !open && <button type="button" className="button button-light" onClick={()=>setOpen(true)}>{receivePath?'Record mobile money received':'Tell finance about a payment'}</button>}
    {open && evidence.canRecord && <form className="form-stack" onSubmit={event=>void submit(event)}>
      {evidence.obligations.length>0 && <label>Pays towards<select className="field" name="obligation">
        <option value="">Leave for Finance to link</option>{evidence.obligations.map(row=><option key={row.id} value={row.id}>{row.title} · {row.currency} {plainMoney(row.remaining)} still owed</option>)}
      </select></label>}
      <label>Amount<input className="field" name="amount" inputMode="decimal" type="number" min="0.01" step="0.01" defaultValue={start?.amount} required/></label>
      <label>Currency<input className="field" name="currency" maxLength={3} defaultValue={evidence.currency??"ZMW"} readOnly={Boolean(evidence.currency)} required/></label>
      <label>Date and time paid<input className="field" name="date" type="datetime-local" required/></label>
      <label>Payment method<select className="field" name="method"><option value="MOBILE_MONEY">Mobile money</option><option value="CASH">Cash</option><option value="BANK_TRANSFER">Bank transfer</option><option value="CARD">Card</option><option value="OTHER">Other</option></select></label>
      <label>Provider<input className="field" name="provider" maxLength={100} defaultValue={start?.provider} placeholder="For example, MTN"/></label>
      <label>Merchant account reference<input className="field" name="merchant" maxLength={160}/></label>
      <label>Payment reference<input className="field" name="reference" maxLength={160} defaultValue={start?.reference}/></label>
      <p className="muted">Enter the provider, merchant account and payment reference to match against a statement later. Do not enter a PIN.</p>
      <button className="button button-dark" disabled={busy}>{busy?'Saving…':'Save for finance to check'}</button>
    </form>}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
