import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { plainMoney, plainTime } from '@/lib/calendar-days';
import { askForPayment, checkPaymentRequest, getPaymentRequests, stopWaitingForPayment, type PaymentRequest, type PaymentRequestOptions } from '@/lib/operational-api';

const networks = { mtn: 'MTN MoMo', airtel: 'Airtel Money', zamtel: 'Zamtel Kwacha' } as const;
// The network the number belongs to, so nobody has to choose it. It can still be changed.
const networkOf = (phone: string): PaymentRequest['operator'] | '' => {
  const local = phone.replace(/\D/g, '').replace(/^260/, '').replace(/^0/, '');
  return /^[79]6/.test(local) ? 'mtn' : /^[79]7/.test(local) ? 'airtel' : /^[79]5/.test(local) ? 'zamtel' : '';
};
const reasons: Record<string, string> = {
  PAYMENT_NOT_APPROVED: 'The customer didn’t approve it.', INSUFFICIENT_BALANCE: 'The customer didn’t have enough money.',
  PAYER_NOT_FOUND: 'This number has no mobile money account.', PAYER_LIMIT_REACHED: 'The customer reached their limit.',
  PAYMENT_IN_PROGRESS: 'The customer already had another payment waiting.', PAYMENT_REQUEST_NOT_FOUND: 'Your provider has no record of this request.',
};
const waiting = (item: PaymentRequest) => ['CREATED', 'PENDING'].includes(item.status);
const result = (item: PaymentRequest) => item.reversed ? 'Paid, then reversed. This money is owed again.' : waiting(item) ? 'Waiting for the customer to approve it on their phone'
  : item.status === 'SUCCEEDED' ? (item.testMoney ? 'Test payment completed, no real money' : 'Paid')
    : item.status === 'REVIEW_REQUIRED' ? 'Paid, and needs a check in Payment reconciliation'
      : item.status === 'CANCELLED' ? 'You stopped waiting for this one' : 'Not paid. ' + (reasons[item.failureReason ?? ''] ?? 'The payment didn’t go through.');
const plain = (error: unknown) => error instanceof Error ? error.message.replace(/\s+\([A-Z][A-Z0-9_]+\)$/, '') : 'Something went wrong. Try again.';

/** Sends the customer a payment request on their phone. The same for every payment provider a business connects. */
export default function AskForPayment({ obligationId, onChanged }: { obligationId: string; onChanged: () => void }) {
  const [view, setView] = useState<PaymentRequestOptions | null>(null);
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [chosen, setChosen] = useState<PaymentRequest['operator'] | ''>('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [stoppable, setStoppable] = useState('');
  // The same request is retried with the same key, so a customer is never asked twice by accident.
  const sending = useRef<{ key: string; body: string } | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;

  const load = useCallback(async () => {
    const next = await getPaymentRequests(obligationId);
    setView(next);
    return next;
  }, [obligationId]);
  useEffect(() => { let current = true; getPaymentRequests(obligationId).then(next => { if (current) setView(next); }).catch(() => { /* Recording a payment by hand still works. */ }); return () => { current = false; }; }, [obligationId]);

  const active = view?.requests?.find(waiting);
  const check = useCallback(async (attemptId: string, asked: boolean) => {
    if (asked) { setBusy(true); setMessage(''); }
    try {
      const { request } = await checkPaymentRequest(attemptId);
      setStoppable(request.canStopWaiting ? attemptId : '');
      if (request.status !== 'pending') { await load(); changed.current(); }
      else if (asked) setMessage(request.canStopWaiting ? 'Your provider has no record of this request.' : 'Still waiting for the customer.');
    } catch (error) { if (asked) setMessage(plain(error)); }
    finally { if (asked) setBusy(false); }
  }, [load]);
  const activeId = active?.attemptId;
  useEffect(() => {
    if (!activeId) return;
    // Customers usually answer within a minute or two. After that the background check takes over.
    let left = 18;
    const timer = setInterval(() => { if (document.hidden) return; if (left-- <= 0) { clearInterval(timer); return; } void check(activeId, false); }, 10_000);
    return () => clearInterval(timer);
  }, [activeId, check]);

  if (!view || !Array.isArray(view.options) || !Array.isArray(view.requests) || (!view.options.length && !view.requests.length)) return null;
  const selected = view.options.find(item => item.connectionId === account) ?? view.options[0];
  const guess = networkOf(phone);
  const network = chosen || (guess && selected?.operators.includes(guess) ? guess : '');
  const start = () => { setAmount(String(view.amountLeft)); setPhone(view.phone ?? ''); setChosen(''); setAccount(selected?.connectionId ?? ''); setMessage(''); setOpen(true); };
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !selected || !network) return;
    const details = { connectionId: selected.connectionId, amount: Number(amount), phone: phone.trim(), operator: network };
    const body = JSON.stringify(details);
    if (sending.current?.body !== body) sending.current = { key: crypto.randomUUID(), body };
    setBusy(true); setMessage('');
    try {
      await askForPayment(obligationId, { requestKey: sending.current.key, ...details });
      sending.current = null; setOpen(false);
      await load();
    } catch (error) { setMessage(plain(error)); await load().catch(() => undefined); }
    finally { setBusy(false); }
  };
  const stop = async (attemptId: string) => {
    setBusy(true); setMessage('');
    try { await stopWaitingForPayment(attemptId); setStoppable(''); await load(); }
    catch (error) { setMessage(plain(error)); }
    finally { setBusy(false); }
  };
  const latest = view.requests[0];
  return <section className="form-stack" aria-label="Ask for payment">
    {latest && <div role="status"><p><b>{latest.currency} {plainMoney(latest.amount)}</b> asked on {networks[latest.operator] ?? 'mobile money'}, number ending {latest.phoneEnding}</p><p className="muted">{result(latest)} · {plainTime(latest.createdAt)}</p></div>}
    {active && <div className="button-row">
      <button className="button button-light" type="button" disabled={busy} onClick={() => void check(active.attemptId, true)}>{busy ? 'Checking…' : 'Check now'}</button>
      {stoppable === active.attemptId && <button className="button button-light" type="button" disabled={busy} onClick={() => void stop(active.attemptId)}>Stop waiting</button>}
    </div>}
    {!active && !open && selected && view.amountLeft > 0 && <button className="button button-dark" type="button" onClick={start}>{!latest ? 'Ask for payment' : latest.status === 'SUCCEEDED' && !latest.testMoney && !latest.reversed ? 'Ask for the rest' : 'Ask again'}</button>}
    {open && !active && selected && <form className="form-stack" onSubmit={event => void send(event)}>
      {selected.testMoney && <p className="notice">This is a test account. No real money will move and the balance won’t change.</p>}
      {view.options.length > 1 && <label className="field-wrap"><span className="field-label">Pay into</span><select className="field" value={selected.connectionId} onChange={event => { setAccount(event.target.value); setChosen(''); }}>{view.options.map(item => <option key={item.connectionId} value={item.connectionId}>{item.name}{item.testMoney ? ' (test)' : ''}</option>)}</select></label>}
      <label className="field-wrap"><span className="field-label">Customer’s mobile money number</span><input className="field" type="tel" inputMode="tel" autoComplete="off" required maxLength={30} value={phone} onChange={event => { setPhone(event.target.value); setChosen(''); }}/></label>
      <label className="field-wrap"><span className="field-label">Network</span><select className="field" required value={network} onChange={event => setChosen(event.target.value as PaymentRequest['operator'])}><option value="">Choose the network</option>{selected.operators.map(item => <option key={item} value={item}>{networks[item]}</option>)}</select></label>
      <label className="field-wrap"><span className="field-label">Amount ({view.currency})</span><input className="field" type="number" inputMode="decimal" min="1" max={view.amountLeft} step="0.01" required value={amount} onChange={event => setAmount(event.target.value)}/></label>
      <p className="muted">The customer gets a message on their phone and approves it with their PIN. The money goes straight to your {selected.name} account.</p>
      <div className="button-row"><button className="button button-dark" disabled={busy || !network || !(Number(amount) > 0)}>{busy ? 'Sending…' : 'Send request'}</button><button className="button button-light" type="button" disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>
    </form>}
    {message && <p role="alert">{message}</p>}
  </section>;
}
