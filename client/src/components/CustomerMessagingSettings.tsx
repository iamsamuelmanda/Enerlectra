import { useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import {
  createByocConnection, saveByocCredentials, type IntegrationConnection,
} from '@/lib/operational-api';
import { apiGet, apiPost, type ApiWriteScope } from '@/lib/api';

/**
 * Africa's Talking setup. The organisation opens its own account; Enerlectra
 * only stores the username and API key, encrypted, and never shows the key again.
 */
export function SmsConnectionSetup({ connections, scope, onChanged }: { connections: IntegrationConnection[]; scope: ApiWriteScope; onChanged: () => Promise<void> | void }) {
  const current = connections.find((item) => item.status === 'ACTIVE') ?? null;
  const [deliveryReportUrl, setDeliveryReportUrl] = useState('');
  const [environment, setEnvironment] = useState<'sandbox' | 'live'>(current?.configuration?.environment === 'live' ? 'live' : 'sandbox');
  const [username, setUsername] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [senderId, setSenderId] = useState(String(current?.configuration?.sender_id ?? ''));
  const [replyShortcode, setReplyShortcode] = useState(String(current?.configuration?.reply_shortcode ?? ''));
  const [incomingUrl, setIncomingUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const generateIncoming = async () => {
    if (!current) return;
    setBusy(true);
    setIncomingUrl('');
    try {
      const { path } = await apiPost<{ path: string }>('/customer-messages/sms/incoming-endpoint/' + current.id, {}, scope);
      setIncomingUrl(new URL(path, window.location.origin).toString());
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not generate the incoming SMS address');
    } finally { setBusy(false); }
  };

  const create = async () => {
    setBusy(true);
    try {
      const result = await createByocConnection({
        providerKey: 'AFRICAS_TALKING_SMS', connectorKey: 'africas-talking-sms', displayName: "Africa's Talking SMS",
        dataCategories: ['messages'], accessScopes: { read: false, proposed_write: false },
      }, scope);
      if (result.deliveryReportUrl) setDeliveryReportUrl(window.location.origin + '/api' + result.deliveryReportUrl.replace(/^\/api/, ''));
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create the SMS connection');
    } finally { setBusy(false); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!current || !apiKey.trim()) return;
    setBusy(true);
    try {
      await saveByocCredentials(current.id, {
        username: environment === 'sandbox' ? 'sandbox' : username.trim(),
        api_key: apiKey.trim(), environment,
        ...(environment === 'live' && senderId.trim() ? { sender_id: senderId.trim() } : {}),
        ...(replyShortcode.trim() ? { reply_shortcode: replyShortcode.trim() } : {}),
      }, scope);
      setApiKey('');
      setIncomingUrl('');
      toast.success('Saved. The API key is encrypted and will not be shown again.');
      await onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the API key');
    } finally { setBusy(false); }
  };

  return <section className="panel form-stack" aria-label="Connect Africa's Talking SMS">
    <div className="eyebrow">CONNECT A BUSINESS TOOL</div>
    <h2>Send SMS with Africa’s Talking</h2>
    <p className="muted">Connect your own Africa’s Talking account. Use a reply-enabled shortcode to exchange texts from customer records.</p>
    <div className="connection-permission-summary"><b>Before you start</b><ul>
      <li>Open an account at Africa’s Talking and note your username and API key.</li>
      <li>For replies, use a shortcode assigned to your business. A sender name alone is not a reply address.</li>
      <li>Start in the sandbox: messages there never reach a real phone.</li>
    </ul></div>
    {!current && <button className="button button-dark" type="button" disabled={busy} onClick={() => void create()}>Create the SMS connection</button>}
    {deliveryReportUrl && <div className="notice"><p><b>Delivery report address</b> (shown once). Paste it into your Africa’s Talking dashboard under SMS › SMS Callback URLs › Delivery Reports:</p><code>{deliveryReportUrl}</code></div>}
    {current && <form className="form-stack" onSubmit={(event) => void save(event)}>
      <label className="field-wrap"><span className="field-label">Where should messages go?</span>
        <select className="field" value={environment} onChange={(event) => setEnvironment(event.target.value as 'sandbox' | 'live')}>
          <option value="sandbox">Sandbox (testing, no real phones)</option>
          <option value="live">Live (real customers)</option>
        </select></label>
      {environment === 'live' && <label className="field-wrap"><span className="field-label">Africa’s Talking username</span><input className="field" autoComplete="off" maxLength={64} value={username} onChange={(event) => setUsername(event.target.value)} required /></label>}
      <label className="field-wrap"><span className="field-label">{environment === 'sandbox' ? 'Sandbox API key' : 'Live API key'}</span><input className="field" type="password" autoComplete="new-password" maxLength={200} value={apiKey} onChange={(event) => setApiKey(event.target.value)} required /></label>
      {environment === 'live' && <label className="field-wrap"><span className="field-label">Approved sender ID (optional, up to 11 letters or numbers)</span><input className="field" maxLength={11} value={senderId} onChange={(event) => setSenderId(event.target.value)} /></label>}
      <label className="field-wrap"><span className="field-label">Reply shortcode (optional for one-way notices)</span><input className="field" inputMode="numeric" pattern="[0-9]{3,6}" maxLength={6} value={replyShortcode} onChange={event => setReplyShortcode(event.target.value)} /></label>
      <button className="button button-dark" disabled={busy || !apiKey.trim() || (environment === 'live' && !username.trim())}>Save securely</button>
    </form>}
    {current && current.configuration?.environment === 'live' && <SmsGoLive connectionId={current.id} scope={scope}
      proof={current.configuration?.live_verification as { verified_at?: string; phone_last4?: string } | undefined} onChanged={onChanged}/>}
    {Boolean(current?.configuration?.reply_shortcode) && <div className="form-stack">
      <p className="muted">Generate an incoming SMS address and paste it in Africa’s Talking’s incoming message callback for this shortcode. Generating a new address invalidates the previous one.</p>
      <button className="button button-light" type="button" disabled={busy} onClick={() => void generateIncoming()}>Generate incoming SMS address</button>
      {incomingUrl && <label className="field-wrap"><span className="field-label">Private callback address (shown once)</span><input className="field" readOnly value={incomingUrl} onFocus={event => event.currentTarget.select()} /></label>}
    </div>}
  </section>;
}

const GATEWAY_APP_URL = 'https://github.com/capcom6/android-sms-gateway/releases/latest';

/**
 * Business phone: the company's own Android phone and SIM send its SMS and receive replies.
 * The phone runs the free, open-source SMS Gateway app; Enerlectra stores only its cloud
 * login, encrypted. Only texts from numbers saved on a customer are kept.
 */
export function BusinessPhoneSetup({ connections, scope, onChanged }: { connections: IntegrationConnection[]; scope: ApiWriteScope; onChanged: () => Promise<void> | void }) {
  const current = connections.find((item) => item.status === 'ACTIVE') ?? null;
  const connected = Boolean(current && current.sync_status === 'CONNECTED');
  const phone = current?.configuration?.phone as { name?: string; last_seen?: string | null } | undefined;
  const [editing, setEditing] = useState(!connected);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [signingKey, setSigningKey] = useState('');
  const [simNumber, setSimNumber] = useState('');
  const [agree, setAgree] = useState(false);
  const [keepUnknown, setKeepUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      let id = current?.id;
      if (!id) {
        const created = await createByocConnection({ providerKey: 'PHONE_SMS_GATEWAY', connectorKey: 'business-phone', displayName: 'Business phone',
          dataCategories: ['messages'], accessScopes: { read: false, proposed_write: false } }, scope);
        id = created.connection.id;
      }
      const result = await apiPost<{ phone: { name: string } }>('/integrations/connections/' + encodeURIComponent(id) + '/phone/connect', {
        username: username.trim(), password: password.trim(), matchCustomerReplies: agree, keepUnknownSenders: keepUnknown,
        ...(signingKey.trim() ? { signingKey: signingKey.trim() } : {}), ...(simNumber ? { simNumber: Number(simNumber) } : {}),
      }, scope);
      setPassword(''); setSigningKey(''); setEditing(false);
      toast.success('Connected to ' + result.phone.name);
      await onChanged();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not connect the phone.');
      await onChanged();
    } finally { setBusy(false); }
  };

  return <section className="panel form-stack" aria-label="Connect your business phone">
    <div className="eyebrow">CONNECT A BUSINESS TOOL</div>
    <h2>Send SMS from your business phone</h2>
    <p className="muted">Reminders go out from your own business SIM, and when customers reply, the text shows on their record. You don’t need a new account. Texts use your SIM’s normal airtime or SMS bundle.</p>
    {connected && !editing && <div className="notice" role="status">
      <p><b>Connected{phone?.name ? ' to ' + phone.name : ''}.</b>{phone?.last_seen ? ' Last online ' + new Date(phone.last_seen).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '.' : ''} Keep the phone switched on, charged and online.</p>
      <button className="button button-light" type="button" onClick={() => setEditing(true)}>Connect again or change phone</button>
    </div>}
    {editing && <>
      <div className="connection-permission-summary"><b>On the business phone (Android)</b><ol>
        <li>Download and install the free SMS Gateway app from <a href={GATEWAY_APP_URL} target="_blank" rel="noreferrer">its GitHub page</a> (choose the file ending in .apk). Allow it to send and read SMS.</li>
        <li>In the app, turn on <b>Cloud server</b>, then tap <b>Online</b>. Copy the username and password it shows.</li>
        <li>For extra safety, also copy the code under <b>Settings › Webhooks › Signing key</b>.</li>
      </ol></div>
      <form className="form-stack" onSubmit={(event) => void connect(event)}>
        <label className="field-wrap"><span className="field-label">Username (from the app)</span><input className="field" autoComplete="off" maxLength={100} value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
        <label className="field-wrap"><span className="field-label">Password (from the app)</span><input className="field" type="password" autoComplete="new-password" maxLength={200} value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
        <label className="field-wrap"><span className="field-label">Signing key (recommended)</span><input className="field" type="password" autoComplete="off" maxLength={200} value={signingKey} onChange={(event) => setSigningKey(event.target.value)} /></label>
        <label className="field-wrap"><span className="field-label">Which SIM sends?</span>
          <select className="field" value={simNumber} onChange={(event) => setSimNumber(event.target.value)}>
            <option value="">The phone’s default SIM</option><option value="1">SIM 1</option><option value="2">SIM 2</option>
          </select></label>
        <label className="connection-consent"><input type="checkbox" checked={agree} onChange={(event) => setAgree(event.target.checked)} /> <span>Show texts from my customers’ saved numbers on their records. Enerlectra ignores everything else this phone receives.</span></label>
        <label className="connection-consent"><input type="checkbox" checked={keepUnknown} onChange={(event) => setKeepUnknown(event.target.checked)} /> <span>Also keep texts from numbers that aren’t customers yet, under New contacts. Leave this off if the phone also gets personal texts.</span></label>
        <p className="muted">Messages pass through the SMS Gateway cloud service on their way to and from your phone.</p>
        <button className="button button-dark" disabled={busy || !username.trim() || !password.trim() || !agree}>{busy ? 'Checking your phone…' : 'Connect the phone'}</button>
      </form>
    </>}
    {message && <p role="alert">{message}</p>}
    {connected && current && <SmsGoLive connectionId={current.id} scope={scope}
      proof={current.configuration?.live_verification as { verified_at?: string; phone_last4?: string } | undefined} onChanged={onChanged}/>}
  </section>;
}

/**
 * Enerlectra's own WhatsApp test number, for testing and the Meta review. Shown only in
 * Enerlectra's own workspace; customers connect through Meta's sign-in instead.
 */
export function WhatsAppTestNumberConnect({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [available, setAvailable] = useState(false);
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    apiGet<{ available: boolean }>('/integrations/connections/whatsapp/developer-connect').then((r) => setAvailable(r?.available === true), () => setAvailable(false));
  }, []);
  if (!available) return null;
  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const result = await apiPost<{ number: string | null }>('/integrations/connections/whatsapp/developer-connect', { phoneNumberId: phoneNumberId.trim(), wabaId: wabaId.trim(), accessToken: accessToken.trim() });
      setAccessToken('');
      toast.success('Test number connected' + (result.number ? ': ' + result.number : ''));
      await onChanged();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not connect the test number.'); }
    finally { setBusy(false); }
  };
  return <form className="panel form-stack" onSubmit={(event) => void connect(event)} aria-label="Connect Enerlectra's WhatsApp test number">
    <div className="eyebrow">ENERLECTRA ONLY</div>
    <h3>Connect Enerlectra’s WhatsApp test number</h3>
    <p className="muted">For testing and the Meta review. Copy these from Meta › your app › WhatsApp › API Setup. Use a permanent system-user token. The token is encrypted and never shown again.</p>
    <label className="field-wrap"><span className="field-label">Phone number ID</span><input className="field" inputMode="numeric" value={phoneNumberId} onChange={(event) => setPhoneNumberId(event.target.value)} required /></label>
    <label className="field-wrap"><span className="field-label">WhatsApp Business Account ID</span><input className="field" inputMode="numeric" value={wabaId} onChange={(event) => setWabaId(event.target.value)} required /></label>
    <label className="field-wrap"><span className="field-label">Access token</span><input className="field" type="password" autoComplete="off" value={accessToken} onChange={(event) => setAccessToken(event.target.value)} required /></label>
    {message && <p role="alert">{message}</p>}
    <button className="button button-dark" disabled={busy || !phoneNumberId.trim() || !wabaId.trim() || !accessToken.trim()}>{busy ? 'Checking with Meta…' : 'Connect test number'}</button>
  </form>;
}

/** Go live: a code from the company's own SMS account to the owner's phone, typed back. */
function SmsGoLive({ connectionId, scope, proof, onChanged }: { connectionId: string; scope: ApiWriteScope; proof?: { verified_at?: string; phone_last4?: string }; onChanged: () => Promise<void> | void }) {
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const base = '/integrations/connections/' + encodeURIComponent(connectionId) + '/sms/live-test';
  if (proof?.verified_at) {
    return <div className="notice" role="status"><p><b>Live.</b> SMS to your customers is switched on. Tested on {new Date(proof.verified_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}{proof.phone_last4 ? ' with a phone ending ' + proof.phone_last4 : ''}.</p></div>;
  }
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      const result = await apiPost<{ sent: boolean; phone: string }>(base, { phone }, scope);
      setSentTo(result.phone);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'The test could not be sent.'); }
    finally { setBusy(false); }
  };
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true); setMessage('');
    try {
      await apiPost<{ live: boolean }>(base + '/confirm', { code }, scope);
      toast.success('SMS is live for your customers');
      await onChanged();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'That code did not work.'); }
    finally { setBusy(false); }
  };
  return <section className="form-stack" aria-label="Go live with SMS">
    <h3>Go live</h3>
    <p className="muted">Before messages reach real customers, send yourself a test from this account. When the code arrives, type it here.</p>
    {!sentTo ? <form className="form-stack" onSubmit={(event) => void send(event)}>
      <label className="field-wrap"><span className="field-label">Your mobile number</span>
        <input className="field" inputMode="tel" autoComplete="tel" placeholder="097 123 4567" value={phone} onChange={(event) => setPhone(event.target.value)} required /></label>
      <button className="button button-dark" disabled={busy || !phone.trim()}>{busy ? 'Sending…' : 'Send me a test code'}</button>
    </form> : <form className="form-stack" onSubmit={(event) => void confirm(event)}>
      <p role="status">A code was sent to {sentTo}. It works for 15 minutes.</p>
      <label className="field-wrap"><span className="field-label">The 6-digit code</span>
        <input className="field" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} required /></label>
      <div className="button-row">
        <button className="button button-dark" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Go live'}</button>
        <button className="button button-light" type="button" disabled={busy} onClick={() => { setSentTo(''); setCode(''); }}>Send a new code</button>
      </div>
    </form>}
    {message && <p role="alert">{message}</p>}
  </section>;
}
