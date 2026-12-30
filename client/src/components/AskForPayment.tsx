import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { getActiveOrganizationId } from '@/lib/api';
import { plainMoney, plainTime } from '@/lib/calendar-days';
import { checkPawapayPayment, listIntegrationConnections, listPawapayPayments, requestPawapayPayment, type PawapayCollection } from '@/lib/operational-api';

type Network = PawapayCollection['operator'];
type Account = { id: string; name: string; networks: Network[]; testMoney: boolean };
const networkNames: Record<Network, string> = { mtn: 'MTN MoMo', airtel: 'Airtel Money', zamtel: 'Zamtel Kwacha' };
const isNetwork = (value: unknown): value is Network => value === 'mtn' || value === 'airtel' || value === 'zamtel';
const local = (phone: string) => phone.replace(/\D/g, '').replace(/^260/, '').replace(/^0/, '');
// The network the number belongs to, so nobody has to choose it. It can still be changed.
const networkOf = (phone: string): Network | '' => /^[79]6/.test(local(phone)) ? 'mtn' : /^[79]7/.test(local(phone)) ? 'airtel' : /^[79]5/.test(local(phone)) ? 'zamtel' : '';
const waiting = (item: PawapayCollection) => item.status === 'pending' || item.status === 'pay-offline';
const plain = (error: unknown) => error instanceof Error ? error.message.replace(/\s+\([A-Z][A-Z0-9_]+\)$/, '') : 'Something went wrong. Try again.';
const reasons: Record<string, string> = {
  PAYMENT_NOT_APPROVED: 'The customer didn’t approve it.', INSUFFICIENT_BALANCE: 'The customer didn’t have enough money.',
  PAYER_NOT_FOUND: 'This number has no mobile money account.', PAYER_LIMIT_REACHED: 'The customer reached their limit.',
  PAYMENT_IN_PROGRESS: 'The customer already had another payment waiting.',
};

/** The business's own mobile money account, when Settings allows it to ask customers to pay, and what was asked. */
export function usePaymentRequests(allowed: boolean) {
  const [account, setAccount] = useState<Account | null>(null);
  const [requests, setRequests] = useState<PawapayCollection[]>([]);
  const accountId = account?.id;
  const reload = useCallback(async () => { if (accountId) setRequests((await listPawapayPayments(accountId)).collections); }, [accountId]);
  useEffect(() => {
    if (!allowed) return;
    let current = true;
    const organization = getActiveOrganizationId();
    void (async () => {
      const { connections, organizationId } = await listIntegrationConnections();
      const found = organizationId === organization ? connections.find(item => item.provider_key === 'PAWAPAY_MOBILE_MONEY' && item.status === 'ACTIVE' && item.configuration?.account_verified === true &&
        item.access_scopes?.read === true && item.access_scopes?.proposed_write === true) : undefined;
      const networks = Array.isArray(found?.configuration?.enabled_operators) ? found.configuration.enabled_operators.filter(isNetwork) : [];
      if (!found || !networks.length) return;
      const { collections } = await listPawapayPayments(found.id);
      if (!current) return;
      setAccount({ id: found.id, name: found.display_name, networks, testMoney: found.configuration?.environment !== 'production' });
      setRequests(collections);
    })().catch(() => { /* Recording a payment by hand still works. */ });
    return () => { current = false; };
  }, [allowed]);
  return { account, requests, reload };
}
type PaymentRequests = ReturnType<typeof usePaymentRequests>;

/** Sends the customer a payment request on their phone. The money goes straight to the business's own account. */
export default function AskForPayment({ payments: { account, requests, reload }, amountLeft, phone: saved }: { payments: PaymentRequests; amountLeft: number; phone?: string | null }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [chosen, setChosen] = useState<Network | ''>('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  // The same request is retried with the same key, so a customer is never asked twice by accident.
  const sending = useRef<{ key: string; body: string } | null>(null);
  if (!account || !(amountLeft > 0)) return null;
  const guess = networkOf(phone), network = chosen || (guess && account.networks.includes(guess) ? guess : '');
  const alreadyAsked = local(phone).length > 0 && requests.some(item => waiting(item) && local(item.phone) === local(phone));
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !network || alreadyAsked) return;
    const details = { amountZmw: Number(amount), phone: '260' + local(phone), operator: network };
    const body = JSON.stringify(details);
    if (sending.current?.body !== body) sending.current = { key: crypto.randomUUID(), body };
    setBusy(true); setMessage('');
    try {
      const result = await requestPawapayPayment(account.id, { requestKey: sending.current.key, ...details });
      sending.current = null;
      setMessage(result.status === 'failed' ? 'Not sent. ' + (reasons[result.failureReason ?? ''] ?? 'Your payment provider didn’t accept it.') : 'Sent. The customer approves it on their phone.');
      if (result.status !== 'failed') setOpen(false);
      await reload().catch(() => undefined);
    } catch (error) { setMessage(plain(error)); }
    finally { setBusy(false); }
  };
  return <section className="form-stack" aria-label="Ask for payment">
    {!open && <button className="button button-dark" type="button" onClick={() => { setAmount(String(amountLeft)); setPhone(saved ?? ''); setChosen(''); setMessage(''); setOpen(true); }}>Ask for payment</button>}
    {open && <form className="form-stack" onSubmit={event => void send(event)}>
      {account.testMoney && <p className="notice">This is a test account. No real money will move.</p>}
      <label className="field-wrap"><span className="field-label">Customer’s mobile money number</span><input className="field" type="tel" inputMode="tel" autoComplete="off" required maxLength={30} value={phone} onChange={event => { setPhone(event.target.value); setChosen(''); }}/></label>
      <label className="field-wrap"><span className="field-label">Network</span><select className="field" required value={network} onChange={event => setChosen(event.target.value as Network | '')}><option value="">Choose the network</option>{account.networks.map(item => <option key={item} value={item}>{networkNames[item]}</option>)}</select></label>
      <label className="field-wrap"><span className="field-label">Amount (ZMW)</span><input className="field" type="number" inputMode="decimal" min="1" max={amountLeft} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)}/></label>
      {alreadyAsked ? <p role="status">A request is already waiting on this phone.</p> : <p className="muted">The customer gets a message on their phone and approves it with their PIN. The money goes straight to your {account.name} account.</p>}
      <div className="button-row"><button className="button button-dark" disabled={busy || !network || alreadyAsked || !(Number(amount) > 0)}>{busy ? 'Sending…' : 'Send request'}</button><button className="button button-light" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}

/** Payment requests already sent to customers, and what the provider says happened. */
export function PaymentRequestList({ payments: { account, requests, reload } }: { payments: PaymentRequests }) {
  const [checking, setChecking] = useState('');
  const [message, setMessage] = useState('');
  if (!account || !requests.length) return null;
  const check = async (reference: string) => {
    setChecking(reference); setMessage('');
    try { const { collection } = await checkPawapayPayment(account.id, reference); await reload(); if (waiting(collection)) setMessage('Still waiting for the customer.'); }
    catch (error) { setMessage(plain(error)); }
    finally { setChecking(''); }
  };
  const result = (item: PawapayCollection) => waiting(item) ? 'Waiting for the customer to approve it on their phone'
    : item.status === 'failed' ? 'Not paid. ' + (reasons[item.failure_reason ?? ''] ?? 'The payment didn’t go through.')
      : account.testMoney ? 'Test payment completed, no real money' : 'Paid. Record it on the amount owed' + (item.provider_reference ? ', reference ' + item.provider_reference : '');
  return <section className="panel form-stack" aria-label="Payment requests">
    <h3>Payment requests</h3>
    <div className="native-work-list">{requests.map(item => <article key={item.reference}>
      <div className="native-work-main"><b>{item.currency} {plainMoney(Number(item.amount))}</b><small>{networkNames[item.operator]}, number ending {item.phone.slice(-3)} · {plainTime(item.initiated_at)}</small><small style={{ overflowWrap: 'anywhere' }}>{result(item)}</small></div>
      {waiting(item) && <button className="button button-light" type="button" disabled={Boolean(checking)} onClick={() => void check(item.reference)}>{checking === item.reference ? 'Checking…' : 'Check now'}</button>}
    </article>)}</div>
    {message && <p role="status">{message}</p>}
  </section>;
}
