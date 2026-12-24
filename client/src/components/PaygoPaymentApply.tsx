import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getPaygoPaymentForCheck, listPaygoAccountsForCustomer, recordPaygoPayment, type PaygoAccount } from '@/lib/operational-api';

// A payment check (mobile money, PaygOps, bank) credits the customer's pay-as-you-go account once.
export default function PaygoPaymentApply({ checkId, customerId, amount, currency, reference, canWrite, onChanged }: {
  checkId: string; customerId: string; amount: number; currency: string; reference: string; canWrite: boolean; onChanged: () => void;
}) {
  const [applied, setApplied] = useState<{ accountNumber: string | null; days_bought: number | string; paid_until_after: string | null; status_after: string } | null | undefined>(undefined);
  const [accounts, setAccounts] = useState<PaygoAccount[]>([]);
  const [accountId, setAccountId] = useState('');
  const [value, setValue] = useState(String(amount || ''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    let current = true;
    setError('');
    getPaygoPaymentForCheck(checkId).then(result => { if (current) setApplied(result.payment); }).catch(() => { if (current) setApplied(null); });
    if (customerId) listPaygoAccountsForCustomer(customerId).then(result => {
      if (!current) return;
      const open = (result.accounts || []).filter(account => ['AWAITING_DEPOSIT', 'ACTIVE'].includes(account.status) && account.currency === currency);
      setAccounts(open); setAccountId(open.length === 1 ? open[0].id : '');
    }).catch(loadError => { if (current) setError(loadError instanceof Error ? loadError.message : 'Could not load pay-as-you-go accounts'); });
    return () => { current = false; };
  }, [checkId, customerId, currency]);
  if (applied === undefined) return null;
  if (applied) return <p className="muted">Applied to pay-as-you-go account {applied.accountNumber}: {Number(applied.days_bought)} days{applied.paid_until_after ? ', paid up to ' + new Date(applied.paid_until_after).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''}{applied.status_after === 'PAID_OFF' ? ' · the account is now paid off' : ''}.</p>;
  if (!customerId) return <p className="muted">Link the customer first to apply this payment to their pay-as-you-go account.</p>;
  if (error) return <p className="muted" role="alert">{error}</p>;
  if (!accounts.length) return <p className="muted">This customer has no open pay-as-you-go account in {currency}.</p>;
  if (!canWrite) return null;
  const apply = async () => {
    setBusy(true);
    try {
      const result = await recordPaygoPayment(accountId, { id: requestId, amount: Number(value), paymentCheckId: checkId, ...(reference ? { reference } : {}) });
      toast.success('Applied: ' + Number(result.payment.days_bought) + ' days added.');
      setRequestId(crypto.randomUUID());
      onChanged();
    } catch (applyError) { toast.error(applyError instanceof Error ? applyError.message : 'Could not apply this payment'); }
    finally { setBusy(false); }
  };
  return <div className="form-stack">
    <h3>Apply to a pay-as-you-go account</h3>
    <div className="two-fields">
      <label className="field-wrap"><span className="field-label">Account</span><select className="field" value={accountId} onChange={event => setAccountId(event.target.value)}><option value="">Choose an account</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.account_number}{account.paid_until ? ' · paid up to ' + new Date(account.paid_until).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''}</option>)}</select></label>
      <label className="field-wrap"><span className="field-label">Amount ({currency})</span><input className="field" type="number" min="0" step="0.01" value={value} onChange={event => setValue(event.target.value)}/></label>
    </div>
    <button className="button button-dark" type="button" disabled={busy || !accountId || !(Number(value) > 0) || Number(value) > amount} onClick={() => void apply()}>{busy ? 'Applying…' : 'Apply payment'}</button>
    {Number(value) > amount && <small className="muted">The amount can't be more than the payment ({currency} {amount.toFixed(2)}).</small>}
  </div>;
}
