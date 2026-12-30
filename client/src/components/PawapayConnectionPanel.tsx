import { useCallback, useEffect, useState } from 'react';
import {
  checkPawapayPayment, createPawapayConnection, listPawapayPayments, requestPawapayPayment, savePawapayToken, updateIntegrationAccessScopes, verifyPawapayConnection,
  type IntegrationConnection, type PawapayCollection, type PawapayEnvironment,
} from '@/lib/operational-api';

type Operator = 'mtn' | 'airtel' | 'zamtel';
const operatorNames: Record<Operator, string> = { mtn: 'MTN MoMo', airtel: 'Airtel Money', zamtel: 'Zamtel Kwacha' };
const statusNames: Record<string, string> = { pending: 'Waiting for the customer', successful: 'Paid', failed: 'Not paid', 'pay-offline': 'Waiting for the customer' };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

/**
 * Connects the organisation's own pawaPay account. Customers pay into that
 * account; Enerlectra stores the token, requests payments and shows status.
 */
export default function PawapayConnectionPanel({ items, onChanged }: { items: IntegrationConnection[]; onChanged: () => Promise<unknown> | void }) {
  const connection = items.find(item => item.provider_key === 'PAWAPAY_MOBILE_MONEY' && item.status === 'ACTIVE');
  const configuration = (connection?.configuration ?? {}) as { environment?: PawapayEnvironment; account_verified?: boolean; enabled_operators?: Operator[] };
  const verified = configuration.account_verified === true;
  const enabled = configuration.enabled_operators ?? [];
  const [name, setName] = useState('pawaPay');
  const [allowCollections, setAllowCollections] = useState(true);
  const [token, setToken] = useState('');
  const [environment, setEnvironment] = useState<PawapayEnvironment>('sandbox');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [operator, setOperator] = useState<Operator>('airtel');
  const [payments, setPayments] = useState<PawapayCollection[]>([]);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const callbackUrl = connection ? `${window.location.origin}/api/integrations/mobile-money/pawapay/${connection.id}` : '';

  const loadPayments = useCallback(async () => {
    if (!connection || connection.access_scopes?.read !== true) return;
    try { setPayments((await listPawapayPayments(connection.id)).collections); } catch (error) { setMessage(errorMessage(error)); }
  }, [connection]);
  useEffect(() => { void loadPayments(); }, [loadPayments]);

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label); setMessage('');
    try { await work(); } catch (error) { setMessage(errorMessage(error)); } finally { setBusy(''); }
  }

  if (!connection) {
    return <form className="panel settings-grid" onSubmit={event => { event.preventDefault(); void run('create', async () => { await createPawapayConnection({ connectorKey: 'pawapay', displayName: name.trim() || 'pawaPay', allowCollections }); await onChanged(); }); }}>
      <div className="eyebrow">MOBILE MONEY</div>
      <h2>Connect your pawaPay account</h2>
      <p className="muted">Use the pawaPay account your organisation already has. Customers pay into that account and pawaPay pays you out. Enerlectra never holds the money.</p>
      <label className="field-wrap"><span>Name in Enerlectra</span><input className="field" value={name} maxLength={120} onChange={event => setName(event.target.value)} /></label>
      <label className="field-wrap"><span><input type="checkbox" checked={allowCollections} onChange={event => setAllowCollections(event.target.checked)} /> Let this workspace send payment requests to customers</span></label>
      <button className="button button-dark" disabled={Boolean(busy)}>{busy === 'create' ? 'Connecting…' : 'Continue'}</button>
      {message && <p role="alert">{message}</p>}
    </form>;
  }

  return <div className="panel settings-grid">
    <div className="eyebrow">MOBILE MONEY</div>
    <h2>{connection.display_name}</h2>
    <p><span className="status">{verified ? `Verified · ${configuration.environment === 'production' ? 'Live' : 'Sandbox'}` : connection.authorization_required ? 'Add your API token' : 'Token not checked yet'}</span></p>

    <form className="settings-grid" onSubmit={event => { event.preventDefault(); void run('token', async () => {
      await savePawapayToken(connection.id, token, environment); setToken('');
      await verifyPawapayConnection(connection.id); await onChanged(); setMessage('Token saved and verified with pawaPay.');
    }); }}>
      <label className="field-wrap"><span>pawaPay API token</span><input className="field" type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} placeholder={verified ? 'Saved. Paste a new token to replace it.' : ''} /></label>
      <label className="field-wrap"><span>Token type</span><select className="field" value={environment} onChange={event => setEnvironment(event.target.value as PawapayEnvironment)}><option value="sandbox">Sandbox (test money)</option><option value="production">Live</option></select></label>
      <div className="connection-actions">
        <button className="button button-dark" disabled={Boolean(busy) || token.trim().length < 20}>{busy === 'token' ? 'Checking with pawaPay…' : 'Save and verify'}</button>
        {!verified && !connection.authorization_required && <button type="button" className="button button-light" disabled={Boolean(busy)} onClick={() => void run('verify', async () => { await verifyPawapayConnection(connection.id); await onChanged(); })}>Verify saved token</button>}
      </div>
    </form>
    <p className="muted">In the pawaPay dashboard, set the deposit callback URL to <code style={{ overflowWrap: 'anywhere' }}>{callbackUrl}</code></p>

    {verified && connection.access_scopes?.proposed_write === true && <form className="settings-grid" onSubmit={event => { event.preventDefault(); void run('pay', async () => {
      const result = await requestPawapayPayment(connection.id, { requestKey: crypto.randomUUID(), amountZmw: Number(amount), phone: phone.replace(/[\s-]/g, '').replace(/^\+/, '').replace(/^0/, '260'), operator });
      setMessage(result.status === 'failed' ? `pawaPay did not accept the request (${result.failureReason ?? 'no reason given'}).` : 'Request sent. The customer approves it on their phone.');
      await loadPayments();
    }); }}>
      <h3>Request a payment</h3>
      <label className="field-wrap"><span>Amount (ZMW)</span><input className="field" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
      <label className="field-wrap"><span>Customer phone</span><input className="field" inputMode="tel" placeholder="097 345 6789" value={phone} onChange={event => setPhone(event.target.value)} /></label>
      <label className="field-wrap"><span>Network</span><select className="field" value={operator} onChange={event => setOperator(event.target.value as Operator)}>{enabled.map(key => <option key={key} value={key}>{operatorNames[key]}</option>)}</select></label>
      <button className="button button-dark" disabled={Boolean(busy) || !amount || !phone || !enabled.includes(operator)}>{busy === 'pay' ? 'Sending…' : 'Send payment request'}</button>
    </form>}

    {verified && connection.access_scopes?.proposed_write !== true && <section className="settings-grid">
      <h3>Request payments</h3>
      <p className="muted">This workspace can’t ask customers to pay through pawaPay yet.</p>
      <div className="connection-actions"><button type="button" className="button button-dark" disabled={Boolean(busy)} onClick={() => void run('allow', async () => {
        await updateIntegrationAccessScopes(connection.id, { read: true, proposed_write: true }); await onChanged();
      })}>{busy === 'allow' ? 'Turning on…' : 'Turn on payment requests'}</button></div>
    </section>}

    {message && <p role="status">{message}</p>}

    {connection.access_scopes?.read === true && <section>
      <h3>Recent payments</h3>
      {payments.length === 0 ? <p className="muted">No payment requests yet.</p> : <ul className="connections-catalogue-list">{payments.map(payment => <li className="connection-row" key={payment.reference}>
        <div><b>K{Number(payment.amount).toFixed(2)}</b> · {operatorNames[payment.operator]} · {payment.phone}
          <p><span className="status">{statusNames[payment.status] ?? payment.status}</span>{payment.failure_reason ? <span className="muted"> {payment.failure_reason}</span> : null}</p>
          <small className="muted">{new Date(payment.initiated_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div>
        {payment.status === 'pending' && <button type="button" className="button button-light" disabled={Boolean(busy)} onClick={() => void run(payment.reference, async () => { await checkPawapayPayment(connection.id, payment.reference); await loadPayments(); })}>{busy === payment.reference ? 'Checking…' : 'Check status'}</button>}
      </li>)}</ul>}
    </section>}
  </div>;
}
