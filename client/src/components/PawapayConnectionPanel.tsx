import { useState } from 'react';
import { Link } from 'react-router-dom';
import { createPawapayConnection, savePawapayToken, updateIntegrationAccessScopes, verifyPawapayConnection, type IntegrationConnection, type PawapayEnvironment } from '@/lib/operational-api';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

/**
 * Connects the organisation's own pawaPay account. Customers pay into that
 * account. Asking a customer to pay is done in Payments, not here.
 */
export default function PawapayConnectionPanel({ items, onChanged }: { items: IntegrationConnection[]; onChanged: () => Promise<unknown> | void }) {
  const connection = items.find(item => item.provider_key === 'PAWAPAY_MOBILE_MONEY' && item.status === 'ACTIVE');
  const configuration = (connection?.configuration ?? {}) as { environment?: PawapayEnvironment; account_verified?: boolean };
  const verified = configuration.account_verified === true;
  const [name, setName] = useState('pawaPay');
  const [allowCollections, setAllowCollections] = useState(true);
  const [token, setToken] = useState('');
  const [environment, setEnvironment] = useState<PawapayEnvironment>('sandbox');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const callbackUrl = connection ? `${window.location.origin}/api/integrations/mobile-money/pawapay/${connection.id}` : '';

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

    {verified && connection.access_scopes?.proposed_write === true && <p className="muted">Ask customers to pay from their invoice or in <Link to="/workspace/capabilities/COLLECTIONS">Payment follow-ups</Link>.</p>}

    {verified && connection.access_scopes?.proposed_write !== true && <section className="settings-grid">
      <h3>Request payments</h3>
      <p className="muted">This workspace can’t ask customers to pay through pawaPay yet.</p>
      <div className="connection-actions"><button type="button" className="button button-dark" disabled={Boolean(busy)} onClick={() => void run('allow', async () => {
        await updateIntegrationAccessScopes(connection.id, { read: true, proposed_write: true }); await onChanged();
      })}>{busy === 'allow' ? 'Turning on…' : 'Turn on payment requests'}</button></div>
    </section>}

    {message && <p role="status">{message}</p>}
  </div>;
}
