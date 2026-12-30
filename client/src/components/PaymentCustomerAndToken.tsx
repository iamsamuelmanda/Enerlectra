import { plainMoney } from '@/lib/calendar-days';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import PaygoPaymentApply from './PaygoPaymentApply';
import {
  applyPaymentCheck, correctPostedPaymentReversal, getOrganizationContext, linkPaymentCheck, listCollectionObligations, recordPaymentDelivery,
  type CollectionObligation, type Customer, type PaymentDeliveryStatus,
} from '@/lib/operational-api';

type Props = {
  id: string;
  status: string;
  currency?: unknown;
  customerId?: unknown;
  obligationId?: unknown;
  allocationId?: unknown;
  supportCaseId?: unknown;
  deliveryStatus?: unknown;
  deliveryReference?: unknown;
  amount?: unknown;
  providerReference?: unknown;
  evidenceDetails?: unknown;
  customers: Customer[];
  canWrite: boolean;
  onChanged: () => void;
};

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const clean = (message: string) => message.replace(/\s+\([A-Z][A-Z0-9_]+\)$/, '');
const deliveryLabel: Record<PaymentDeliveryStatus, string> = {
  NOT_TRACKED: 'Not tracked',
  PENDING: 'Waiting for the customer to confirm',
  DELIVERED: 'Delivered',
  FAILED: 'Did not arrive',
};
const money = (currency: string, amount: number) => currency + ' ' + plainMoney(amount);

/** Who paid, what the payment settles, and whether the customer received their token or credit. */
export default function PaymentCustomerAndToken({
  id, status, currency, customerId, obligationId, allocationId, supportCaseId, deliveryStatus, deliveryReference, amount, providerReference, evidenceDetails,
  customers, canWrite, onChanged,
}: Props) {
  const [areas, setAreas] = useState({ collections: false, support: false, paygo: false, paygoWrite: false });
  useEffect(() => {
    let current = true;
    getOrganizationContext().then(result => {
      if (current) setAreas({ collections: result.operatingContext.capabilities.includes('COLLECTIONS'), support: result.operatingContext.capabilities.includes('CUSTOMER_SUPPORT'), paygo: result.operatingContext.capabilities.includes('PAYGO') && result.permissions.includes('paygo.read'), paygoWrite: result.permissions.includes('paygo.write') });
    }).catch(() => {});
    return () => { current = false; };
  }, []);
  const collectionsEnabled = areas.collections, supportEnabled = areas.support;
  const savedCustomer = text(customerId), savedObligation = text(obligationId), applied = Boolean(text(allocationId));
  const delivery = (['PENDING', 'DELIVERED', 'FAILED'].includes(String(deliveryStatus)) ? deliveryStatus : 'NOT_TRACKED') as PaymentDeliveryStatus;
  const [customer, setCustomer] = useState(savedCustomer);
  const [obligation, setObligation] = useState(savedObligation);
  const [obligations, setObligations] = useState<CollectionObligation[]>([]);
  const [obligationError, setObligationError] = useState('');
  const [busy, setBusy] = useState(false);
  const [correctionNote,setCorrectionNote] = useState('');
  const details = evidenceDetails as {statementEvidence?: {status?: string};balanceCorrection?: {at?:string}} | undefined;
  const reversed = details?.statementEvidence?.status === 'REVERSED';
  const corrected = Boolean(details?.balanceCorrection?.at);
  const [deliveryForm, setDeliveryForm] = useState<'' | 'DELIVERED' | 'FAILED'>('');
  const [deliveryText, setDeliveryText] = useState('');

  useEffect(() => { setCustomer(savedCustomer); setObligation(savedObligation); }, [savedCustomer, savedObligation]);
  useEffect(() => {
    if (!collectionsEnabled) return;
    let current = true;
    listCollectionObligations()
      .then(result => { if (current) setObligations(Array.isArray(result?.obligations) ? result.obligations : []); })
      .catch(error => { if (current) setObligationError(error instanceof Error ? clean(error.message) : 'Could not load amounts owed.'); });
    return () => { current = false; };
  }, [collectionsEnabled, applied]);

  const paymentCurrency = text(currency).toUpperCase();
  const choices = useMemo(() => obligations.filter(item => item.customer_id === customer && item.currency === paymentCurrency
    && (item.id === savedObligation || ['OPEN', 'PARTIALLY_PAID'].includes(item.status))), [obligations, customer, paymentCurrency, savedObligation]);
  const linked = obligations.find(item => item.id === savedObligation);
  // Someone may already have recorded this money straight on the balance.
  const alreadyTaken = Number(linked?.amount_allocated) || 0;
  const customerName = customers.find(item => item.id === savedCustomer)?.name;
  const settled = ['MATCHED', 'PARTIALLY_MATCHED'].includes(status);
  const dirty = customer !== savedCustomer || obligation !== savedObligation;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try { toast.success(await work()); onChanged(); }
    catch (error) { toast.error(error instanceof Error ? clean(error.message) : 'Could not save'); }
    finally { setBusy(false); }
  };
  const saveLinks = (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || busy) return;
    void run(async () => { await linkPaymentCheck(id, { customerId: customer || null, obligationId: obligation || null }); return 'Payment linked to the customer.'; });
  };
  const apply = () => void run(async () => {
    const { allocation } = await applyPaymentCheck(id);
    return allocation.idempotent ? 'This payment was already applied.' : money(paymentCurrency, allocation.amountApplied) + ' applied. ' + money(paymentCurrency, allocation.outstanding) + ' still owed.';
  });
  const markPending = () => void run(async () => { await recordPaymentDelivery(id, { status: 'PENDING' }); return 'Waiting for the customer to confirm their token or credit.'; });
  const saveDelivery = (event: FormEvent) => {
    event.preventDefault();
    if (!deliveryForm || !deliveryText.trim() || busy) return;
    void run(async () => {
      const result = await recordPaymentDelivery(id, deliveryForm === 'DELIVERED'
        ? { status: 'DELIVERED', reference: deliveryText.trim() } : { status: 'FAILED', note: deliveryText.trim() });
      setDeliveryForm(''); setDeliveryText('');
      return deliveryForm === 'DELIVERED' ? 'Token or credit recorded as delivered.'
        : result.supportCase ? 'Recorded. A high-priority support case is open for this customer.' : 'Recorded on the existing support case.';
    });
  };

  return <section className="panel form-stack" aria-label="Customer, amount owed and token">
    <h4>Customer and token</h4>
    <dl>
      <div><dt>Customer</dt><dd>{customerName || (savedCustomer ? 'Linked customer' : 'Not linked yet')}</dd></div>
      {collectionsEnabled && <div><dt>Pays towards</dt><dd>{linked ? linked.description + ' · ' + money(linked.currency, Number(linked.amount_due) - Number(linked.amount_allocated)) + ' still owed' : savedObligation ? 'Linked amount owed' : 'Nothing linked'}{corrected ? ' · Reversal applied' : applied ? ' · Applied' : ''}</dd></div>}
      <div><dt>Token or credit</dt><dd>{deliveryLabel[delivery]}{delivery === 'DELIVERED' && text(deliveryReference) ? ' · ' + text(deliveryReference) : ''}{text(supportCaseId) ? ' · Support case open' : ''}</dd></div>
    </dl>
    {reversed && <div className="notice" role="status">{corrected ? 'Balance corrected. The original payment remains in the history.' : 'The statement reports a reversal. No token status has changed.'}</div>}
    {reversed && applied && !corrected && canWrite && collectionsEnabled && <form className="form-stack" onSubmit={event=>{
      event.preventDefault();
      if(!correctionNote.trim()||busy)return;
      void run(async()=>{const {correction}=await correctPostedPaymentReversal(id,correctionNote);setCorrectionNote('');return correction.idempotent?'Balance correction already recorded.':'Balance corrected. '+money(paymentCurrency,correction.outstanding)+' still owed.';});
    }}>
      <label className="field-wrap"><span className="field-label">Reason for correcting the balance</span><textarea className="field" maxLength={1000} required value={correctionNote} onChange={event=>setCorrectionNote(event.target.value)}/></label>
      <button className="button button-light" disabled={busy||!correctionNote.trim()}>Apply reversal to balance</button>
    </form>}
    {obligationError && <p role="alert">{obligationError}</p>}
    {canWrite && !applied && <form className="form-stack" onSubmit={saveLinks}>
      <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Who paid?</span>
          <select className="field" value={customer} disabled={busy} onChange={event => { setCustomer(event.target.value); setObligation(''); }}>
            <option value="">Choose the customer</option>
            {customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
        {collectionsEnabled && <label className="field-wrap"><span className="field-label">What does it pay for?</span>
          <select className="field" value={obligation} disabled={busy || !customer} onChange={event => setObligation(event.target.value)}>
            <option value="">{customer ? (choices.length ? 'Choose an amount owed (optional)' : 'No open amount owed in ' + (paymentCurrency || 'this currency')) : 'Choose the customer first'}</option>
            {choices.map(item => <option key={item.id} value={item.id}>{item.description} · {money(item.currency, Number(item.amount_due) - Number(item.amount_allocated))} owed</option>)}
          </select></label>}
      </div>
      <div className="button-row"><button className="button button-light" type="submit" disabled={busy || !dirty}>Save who paid</button></div>
    </form>}
    {canWrite && collectionsEnabled && savedObligation && !applied && <div className="form-stack">
      {settled
        ? <>
          {alreadyTaken > 0 && <p className="notice">{money(paymentCurrency, alreadyTaken)} has already been taken off this amount. If that was this same payment, don’t apply it again.</p>}
          <div className="button-row"><button className="button button-dark" type="button" disabled={busy || dirty || !linked} onClick={apply}>{alreadyTaken > 0 ? 'Apply as another payment' : 'Apply payment to amount owed'}</button></div>
        </>
        : <p className="muted">Review the settlement above first. Only a matched or partly matched payment can reduce what the customer owes.</p>}
    </div>}
    {canWrite && delivery !== 'DELIVERED' && <div className="form-stack">
      <div className="button-row">
        {delivery === 'NOT_TRACKED' && <button className="button button-light" type="button" disabled={busy} onClick={markPending}>Track token or credit</button>}
        <button className="button button-light" type="button" disabled={busy} aria-expanded={deliveryForm === 'DELIVERED'} onClick={() => { setDeliveryForm(deliveryForm === 'DELIVERED' ? '' : 'DELIVERED'); setDeliveryText(''); }}>Customer received it</button>
        <button className="button button-light" type="button" disabled={busy || !savedCustomer || !supportEnabled} aria-expanded={deliveryForm === 'FAILED'} onClick={() => { setDeliveryForm(deliveryForm === 'FAILED' ? '' : 'FAILED'); setDeliveryText(''); }}>It did not arrive</button>
      </div>
      {(!savedCustomer || !supportEnabled) && delivery !== 'FAILED' && <small className="muted">{!savedCustomer ? 'Link the customer first, so a support case knows who paid.' : 'Turn on Customer support to open a case when a token does not arrive.'}</small>}
      {deliveryForm && <form className="form-stack" onSubmit={saveDelivery}>
        <label className="field-wrap"><span className="field-label">{deliveryForm === 'DELIVERED' ? 'Token or credit reference *' : 'What happened? *'}</span>
          {deliveryForm === 'DELIVERED'
            ? <input className="field" required maxLength={200} value={deliveryText} disabled={busy} placeholder="e.g. Token 4821 0093 7765" onChange={event => setDeliveryText(event.target.value)}/>
            : <textarea className="field" rows={3} required maxLength={2000} value={deliveryText} disabled={busy} placeholder="e.g. Customer paid on Monday and still has no token" onChange={event => setDeliveryText(event.target.value)}/>}
        </label>
        {deliveryForm === 'FAILED' && !text(supportCaseId) && <small className="muted">This opens a high-priority support case for the customer, linked to this payment.</small>}
        <div className="button-row"><button className="button button-dark" type="submit" disabled={busy || !deliveryText.trim()}>{deliveryForm === 'DELIVERED' ? 'Save token' : 'Record the problem'}</button></div>
      </form>}
    </div>}
    {areas.paygo && <PaygoPaymentApply checkId={id} customerId={savedCustomer} amount={Number(amount) || 0} currency={text(currency).toUpperCase()} reference={text(providerReference)} canWrite={areas.paygoWrite} onChanged={onChanged}/>}
  </section>;
}
