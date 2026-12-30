import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {supabase} from '@/lib/supabase';
import {getActiveOrganizationId,type ApiWriteScope} from '@/lib/api';
import {
  getCustomerNoticeOptions, recordCustomerMessageOptOut, revokeCustomerStatusLinks, recordCustomerNoticeSentFromPhone, sendCustomerNotice,
  type CustomerNoticeChannel, type CustomerNoticeOptions, type CustomerNoticePurpose,
} from '@/lib/operational-api';

const REASONS: Record<string, string> = {
  CUSTOMER_OPTED_OUT: 'The customer asked not to get these messages.',
  CUSTOMER_PHONE_MISSING: 'Add a mobile number to the customer record first.',
  SMS_PROVIDER_NOT_CONNECTED: 'Automatic SMS is not set up yet.',
  SMS_TEXT_TOO_LONG: 'This message is too long for SMS.',
  WHATSAPP_NOT_CONNECTED_FOR_SENDING: 'Automatic WhatsApp is not set up yet.',
  SMS_LIVE_DISABLED: 'Live SMS is not enabled here.',
  SMS_LIVE_TEST_REQUIRED: 'Send the live test in Settings › Connections to switch on automatic SMS.',
  SMS_LIVE_STOPPED: 'Automatic SMS is paused for everyone right now.',
  WHATSAPP_OUTBOUND_DISABLED: 'No single verified customer chat is available for a business-number reply.',
  WHATSAPP_TEMPLATE_REQUIRED: 'The customer has not written on WhatsApp in the last 24 hours. Add your Meta-approved template in Settings › Connections to message them first.',
};
const OPERATORS: Record<string, string> = { MTN: 'MTN', AIRTEL: 'Airtel', ZAMTEL: 'Zamtel' };
const TITLES: Record<CustomerNoticePurpose, string> = {
  COLLECTION_PAYMENT_REMINDER: 'Send a payment reminder',
  WARRANTY_CLAIM_UPDATE: 'Tell the customer about this claim',
  WARRANTY_COVERAGE_EXPIRY: 'Tell the customer about the warranty end date',
  PAYGO_PAYMENT_RECEIVED: 'Tell the customer their payment is recorded',
  INSTALLATION_STATUS_UPDATE:'Tell the customer about installation',
  COMMISSIONING_STATUS_UPDATE:'Tell the customer about testing',
  SERVICE_VISIT_STATUS_UPDATE:'Tell the customer about this visit',
};

type Props = { purpose: CustomerNoticePurpose; sourceId: string; canSend: boolean; startOpen?: boolean };

/**
 * Sends one notice that the server writes from the record. Staff pick the
 * channel and press Send; nothing is sent automatically.
 */
export default function CustomerMessageComposer({ purpose, sourceId, canSend, startOpen = false }: Props) {
  const [open, setOpen] = useState(startOpen);
  const [options, setOptions] = useState<CustomerNoticeOptions | null>(null);
  const [loadError, setLoadError] = useState('');
  const [channel, setChannel] = useState<CustomerNoticeChannel | ''>('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [includeStatus,setIncludeStatus]=useState(false);
  const [hasLink,setHasLink]=useState(false);
  const [opened, setOpened] = useState<CustomerNoticeChannel | null>(null);
  const scopeRef=useRef<ApiWriteScope|null>(null);
  const previewGeneration=useRef(0);
  const sending = useRef(false);

  const load = useCallback(async () => {
    const generation=++previewGeneration.current;
    setLoadError('');setOpened(null);setOptions(null);setIncludeStatus(false);scopeRef.current=null;
    try {
      const organizationId=getActiveOrganizationId();
      const {data}=await supabase.auth.getSession();
      if(!organizationId||!data.session?.user.id)throw new Error('Sign in to the correct business first.');
      const scope={organizationId,userId:data.session.user.id};
      const next = await getCustomerNoticeOptions(purpose, sourceId,scope);
      if(generation!==previewGeneration.current||next.organizationId!==organizationId||getActiveOrganizationId()!==organizationId)return;
      scopeRef.current=scope;
      setOptions(next);setHasLink(Boolean(next.hasStatusLink));
      setChannel((current) => current && next.channels.some((item) => item.channel === current && item.available)
        ? current : next.channels.find(item=>item.channel==='WHATSAPP'&&item.available)?.channel ?? next.channels.find((item) => item.available)?.channel ?? '');
    } catch (error) {
      if(generation!==previewGeneration.current)return;
      setOptions(null);
      setLoadError(error instanceof Error ? error.message : 'Could not prepare the message');
    }
  }, [purpose, sourceId]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  if (!canSend) return null;
  if (!open) {
    return <button className="button button-light" type="button" onClick={() => { setOpen(true); setResult(''); }}>{TITLES[purpose]}</button>;
  }
  const chosen = options?.channels.find((item) => item.channel === channel);
  // Nothing connected yet: the phone is the way to send, so the automatic choices fold away.
  const phoneOnly = Boolean(options?.fromPhone?.available && !options.channels.some((item) => item.available));
  const send = async () => {
    if (!options || !chosen?.available || sending.current) return;
    if(!scopeRef.current||scopeRef.current.organizationId!==getActiveOrganizationId())return;
    // One prepared state, channel, and recipient has one stable send key.
    const withLink=includeStatus&&Boolean(options.canShareStatus)&&chosen.channel==='WHATSAPP'&&chosen.mode==='WHATSAPP_TEXT';
    const sendKey='notice:'+options.version+':'+chosen.channel+(withLink?':status':'');
    sending.current = true;
    setBusy(true);
    try {
      const response = await sendCustomerNotice({ purpose, sourceId, channel: chosen.channel, idempotencyKey: sendKey,expectedVersion:options.version,...(withLink?{includeStatusLink:true}:{}) },scopeRef.current);
      if(withLink)setHasLink(true);
      if (response.outcomeUnknown) {
        setResult('The provider did not confirm this message. Check the customer’s message history before trying again.');
        return;
      }
      if (response.message?.delivery_status === 'FAILED') {
        setResult('This attempt failed. Check the customer’s message history.');
        return;
      }
      const where = chosen.channel === 'SMS' ? 'SMS' : 'WhatsApp';
      const sandbox = response.environment === 'sandbox' ? ' to the Africa’s Talking test sandbox. No real phone received it.' : '.';
      setResult(response.alreadySubmitted ? 'This attempt is already in message history.' : `Accepted by the ${where} provider${sandbox}`);
      toast.success(response.alreadySubmitted ? 'Already sent' : 'Message sent');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not send the message');
      void load();
    } finally { sending.current = false; setBusy(false); }
  };
  const confirmPhoneSend = async (sentChannel: CustomerNoticeChannel) => {
    if (!options || sending.current) return;
    if(!scopeRef.current||scopeRef.current.organizationId!==getActiveOrganizationId())return;
    const key='phone:'+options.version+':'+sentChannel;
    sending.current = true; setBusy(true);
    try {
      const response = await recordCustomerNoticeSentFromPhone({ purpose, sourceId, channel: sentChannel, idempotencyKey: key,expectedVersion:options.version },scopeRef.current);
      setOpened(null);
      setResult(response.alreadySubmitted ? 'Already saved in the customer’s message history.' : 'Recorded as sent from your phone. Delivery is not verified.');
      toast.success('Saved');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the message');
    } finally { sending.current = false; setBusy(false); }
  };
  const optOut = async (value: 'SMS' | 'WHATSAPP' | 'ALL') => {
    if (!options||!scopeRef.current||scopeRef.current.organizationId!==getActiveOrganizationId()) return;
    setBusy(true);
    try {
      await recordCustomerMessageOptOut({ customerId: options.customer.id, channel: value, reason: 'Recorded by staff' },scopeRef.current);
      toast.success('Saved. Enerlectra will not message this customer there.');
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save the opt-out');
    } finally { setBusy(false); }
  };

  return <section className="panel form-stack" aria-label={TITLES[purpose]}>
    <div><div className="eyebrow">MESSAGE THE CUSTOMER</div><h4>{TITLES[purpose]}</h4></div>
    {loadError && <div className="notice" role="alert"><p>{loadError}</p><button className="button button-light" type="button" onClick={() => void load()}>Try again</button></div>}
    {!options && !loadError && <p className="muted" role="status">Preparing the message…</p>}
    {options && <>
      <p className="muted">To {options.customer.name || 'the customer'}{(chosen?.recipientPhone||options.customer.phone) ? ` · ${chosen?.recipientPhone||options.customer.phone}` : ''}{options.customer.operator ? ` · ${OPERATORS[options.customer.operator]}` : ''}</p>
      <blockquote className="customer-notice-preview">{options.text}</blockquote>
      {options.fromPhone?.available && <div className="form-stack customer-notice-phone" aria-label="Send from your phone">
        <p className="field-label">{options.channels.some(item => item.available) ? 'Or send it from your phone' : 'Send it from your phone'}</p>
        <div className="button-row">
          {options.fromPhone.whatsappUrl && <a className={'button ' + (options.channels.some(item => item.available) ? 'button-light' : 'button-dark')}
            href={options.fromPhone.whatsappUrl} target="_blank" rel="noopener noreferrer" onClick={() => setOpened('WHATSAPP')}>Open in WhatsApp</a>}
          {options.fromPhone.smsUrl && <a className="button button-light" href={options.fromPhone.smsUrl} onClick={() => setOpened('SMS')}>Open in SMS</a>}
        </div>
        {opened && <div className="notice" role="status">
          <p>Did you send it from your phone?</p>
          <div className="button-row">
            <button className="button button-dark" type="button" disabled={busy} onClick={() => void confirmPhoneSend(opened)}>Yes, I sent it</button>
            <button className="button button-light" type="button" disabled={busy} onClick={() => setOpened(null)}>Not yet</button>
          </div>
        </div>}
      </div>}
      {phoneOnly
        ? <p className="muted">Business-number sending isn’t available for this update. You can send from your phone, but delivery is not tracked.</p>
        : <fieldset className="form-stack"><legend className="field-label">{options.fromPhone?.available ? 'Send from the business number' : 'Send by'}</legend>
                {options.channels.map((item) => <label key={item.channel}>
                  <input type="radio" name={'notice-channel-' + sourceId} value={item.channel} disabled={!item.available || busy}
                    checked={channel === item.channel} onChange={() => {setChannel(item.channel);setIncludeStatus(false);}} />
                  {' '}{item.channel === 'SMS' ? 'SMS' : 'WhatsApp'}
                  {item.available && item.environment === 'sandbox' ? ' (test sandbox)' : ''}
                  {item.available && item.mode === 'WHATSAPP_TEMPLATE' ? ' (approved template)' : ''}
                  {!item.available && item.reason && <small className="muted"> · {REASONS[item.reason] ?? 'Not available right now.'}</small>}
                </label>)}
              </fieldset>}
      {options.canShareStatus&&chosen?.channel==='WHATSAPP'&&chosen.mode==='WHATSAPP_TEXT'&&<label><input type="checkbox" checked={includeStatus} disabled={busy} onChange={event=>setIncludeStatus(event.target.checked)}/> Include a private link to check the latest status for 7 days.</label>}
      {hasLink&&<button type="button" className="button button-light" disabled={busy} onClick={async()=>{
        if(!scopeRef.current||scopeRef.current.organizationId!==getActiveOrganizationId())return;
        setBusy(true);try{await revokeCustomerStatusLinks({purpose,sourceId},scopeRef.current);setHasLink(false);setResult('Access to the status links has been stopped.');}
        catch(error){toast.error(error instanceof Error?error.message:'Could not stop access to the status links');}finally{setBusy(false);}
      }}>Stop access to status links</button>}
      {!options.withinHours && <p className="notice">Customer messages go out between 07:00 and 20:00 Lusaka time.</p>}
      {result && <p role="status">{result}</p>}
      <div className="button-row">
        {!phoneOnly && <button className="button button-dark" type="button" disabled={busy || !chosen?.available || !options.withinHours} onClick={() => void send()}>{busy ? 'Sending…' : 'Send message'}</button>}
        <button className="button button-light" type="button" disabled={busy} onClick={() => { setOpen(false); setOptions(null); setOpened(null); }}>Close</button>
      </div>
      <details><summary>Customer asked not to be messaged</summary>
        <p className="muted">Record it here and Enerlectra will stop offering that channel for this customer.</p>
        <div className="button-row">
          <button className="button button-light" type="button" disabled={busy} onClick={() => void optOut('SMS')}>No SMS</button>
          <button className="button button-light" type="button" disabled={busy} onClick={() => void optOut('WHATSAPP')}>No WhatsApp</button>
          <button className="button button-light" type="button" disabled={busy} onClick={() => void optOut('ALL')}>No messages at all</button>
        </div>
      </details>
    </>}
  </section>;
}
