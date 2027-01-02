import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiRequestError, apiGet, apiPost, apiSendWhatsAppMedia, type ApiWriteScope } from '@/lib/api';
import { WhatsAppMessageMedia, WhatsAppAttachmentComposer } from './WhatsAppMedia';
import type { Attachment } from '@/lib/whatsapp-media';
import { listCustomers } from '@/lib/operational-api';

/**
 * Conversations, the way WhatsApp works: one list of chats, newest first, and the chat
 * opens with its reply box at the bottom. People who aren't customers yet are in the
 * same list, marked New; inside their chat you say who they are: someone in your records,
 * a new prospect, or not business. Prospects become customers with one tap when they buy.
 * Chats can be tagged with what they are about. New messages appear on their own.
 *
 * SMS works with nothing connected: the response opens the SMS app on the staff member's phone
 * with the text filled in, and is kept in the chat once they confirm it went out. With a business
 * phone connected, it goes straight out. Ellie can suggest a response; staff edit it first.
 */
type Channel = 'SMS' | 'WHATSAPP';
type Topic = 'ENQUIRY' | 'QUOTE' | 'PAYMENT' | 'FAULT' | 'TOKEN';
/** What a chat is about, like WhatsApp labels. */
const TOPICS: Array<[Topic, string]> = [['ENQUIRY', 'Enquiry'], ['QUOTE', 'Quote'], ['PAYMENT', 'Payment'], ['FAULT', 'Fault'], ['TOKEN', 'Token']];
const TOPIC_LABEL = Object.fromEntries(TOPICS) as Record<Topic, string>;
export type Conversation = {
  key: string; kind: 'CUSTOMER' | 'PROSPECT' | 'NEW_CONTACT'; name: string; phone: string | null; topics?: Topic[];
  customerId: string | null; prospectPartyId?: string | null; contactId: string; channels: Channel[]; replyContacts: Partial<Record<Channel, string>>;
  last: { text: string | null; direction: 'INBOUND' | 'OUTBOUND'; channel: Channel; status: string; at: string };
  needsReply: boolean;
};
type SyncWarning = { connectionId: string; kind: 'SMS_PHONE_SILENT' | 'WHATSAPP_SYNC_PROBLEM'; since: string | null };
type Message = { id: string; channel: string; direction: 'INBOUND' | 'OUTBOUND'; text_body: string | null; delivery_status: string; occurred_at: string;
  message_type?: string; content?: { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown; mediaId?: unknown; filename?: unknown; voice?: unknown } | null };
/** What a message says, including a location the customer sent. */
const messageText = (message: Message) => {
  if (message.text_body) return message.text_body;
  if (message.message_type === 'location') {
    const place = [message.content?.name, message.content?.address].filter((part) => typeof part === 'string' && part.trim()).join(', ');
    return 'Sent a location' + (place ? ': ' + place : '') + '. You can use it as the site’s pin on the site.';
  }
  if (['image','video','audio','document','sticker'].includes(message.message_type??'')) return '';
  return '(no text)';
};

const CHANNEL: Record<string, string> = { SMS: 'SMS', WHATSAPP: 'WhatsApp' };
const STATUS: Record<string, string> = { QUEUED: 'Sending', UNKNOWN: 'Not confirmed', SENT: 'Sent', DELIVERED: 'Delivered', READ: 'Read', FAILED: 'Not delivered' };
const REFRESH_MS = 8000;
const DAY_MS = 24 * 60 * 60 * 1000;
const when = (iso: string) => {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
/** A Zambian mobile number in the form the phone's SMS app expects (+260…). */
export const smsNumber = (value: string | null | undefined) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (/^0[79]\d{8}$/.test(digits)) return '+260' + digits.slice(1);
  if (/^260[79]\d{8}$/.test(digits)) return '+' + digits;
  if (/^[79]\d{8}$/.test(digits)) return '+260' + digits;
  return null;
};
export type SmsMode = 'CONNECTED' | 'PHONE';
const title = (item: Conversation) => item.kind === 'NEW_CONTACT' ? (item.phone ?? 'New contact') : item.name;

/** An SMS chat with a customer who has no messages yet. */
export const smsDraft = (customer: { id: string; name: string; phone?: string | null }): Conversation => ({
  key: 'customer:' + customer.id + ':SMS', kind: 'CUSTOMER', name: customer.name, phone: smsNumber(customer.phone),
  customerId: customer.id, contactId: '', topics: [], channels: ['SMS'], replyContacts: {},
  last: { text: null, direction: 'OUTBOUND', channel: 'SMS', status: '', at: new Date().toISOString() }, needsReply: false,
});

/** Runs `tick` now and every few seconds while the page is visible. */
function useLiveRefresh(tick: () => void, active = true) {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!active) return;
    const run = () => { if (document.visibilityState === 'visible') latest.current(); };
    const timer = window.setInterval(run, REFRESH_MS);
    document.addEventListener('visibilitychange', run);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', run); };
  }, [active]);
}

export default function InboxConversations({ scope, permissions, emptyFallback, channel, heading = 'Conversations' }: {
  scope: ApiWriteScope; permissions: string[]; emptyFallback?: ReactNode; channel?: Channel; heading?: string;
}) {
  const [data, setData] = useState<{ conversations: Conversation[]; syncWarnings: SyncWarning[]; smsMode: SmsMode } | null>(null);
  // An SMS chat opened from a customer record before they have any messages.
  const [draft, setDraft] = useState<Conversation | null>(null);
  const [params, setParams] = useSearchParams();
  const canStartSms = channel !== 'WHATSAPP' && permissions.includes('communication.send') && permissions.includes('customer.read');
  const startSms = useCallback((customer: { id: string; name: string; phone?: string | null }) => {
    const item = smsDraft(customer);
    setDraft(item); setOpenRef({ key: item.key, contacts: [] });
  }, []);
  // Opened from a customer record: "Messages" opens that customer's conversation on whatever channels
  // they use. Only when there is none yet does it start an SMS. Conversations stay here, in one place.
  const smsFor = params.get('customer') ?? params.get('sms');
  useEffect(() => {
    if (!smsFor || !data) return;
    const clear = () => setParams((current) => { const next = new URLSearchParams(current); next.delete('sms'); next.delete('customer'); return next; }, { replace: true });
    const existing = data.conversations.find((item) => item.customerId === smsFor);
    if (existing) {
      setOpenRef({ key: existing.key, contacts: [existing.contactId, ...Object.values(existing.replyContacts).filter((v): v is string => Boolean(v))] });
      clear();
      return;
    }
    if (!canStartSms) { clear(); return; }
    let live = true;
    void listCustomers({ recordId: smsFor, pageSize: 1 }).then((result) => {
      const customer = result.customers[0];
      if (live && customer) startSms(customer);
    }).catch(() => undefined).finally(() => { if (live) clear(); });
    return () => { live = false; };
  }, [smsFor, data, canStartSms, startSms, setParams]);
  const [failed, setFailed] = useState(false);
  const [topicFilter, setTopicFilter] = useState<Topic | null>(null);
  // Remember the chat by its contact too: linking a new person moves them into a customer's chat.
  const [openRef, setOpenRef] = useState<{ key: string; contacts: string[] } | null>(null);
  const openKey = openRef?.key ?? null;
  const openChat = (item: Conversation) => setOpenRef({ key: item.key, contacts: [item.contactId, ...Object.values(item.replyContacts).filter((v): v is string => Boolean(v))] });
  // Home and Ellie link to the one chat a new enquiry came in on. Ellie can also bring the reply she wrote.
  const contactFor = params.get('contact');
  const [draftFor, setDraftFor] = useState<string | null>(null);
  useEffect(() => {
    if (!contactFor || !data) return;
    const found = data.conversations.find((item) => item.contactId === contactFor || Object.values(item.replyContacts).includes(contactFor));
    if (found) openChat(found);
    if (found && params.get('reply') === '1') setDraftFor(contactFor);
    setParams((current) => { const next = new URLSearchParams(current); next.delete('contact'); next.delete('reply'); return next; }, { replace: true });
  }, [contactFor, data, params, setParams]);
  const load = useCallback(async () => {
    try {
      const result = await apiGet<Partial<{ conversations: Conversation[]; newContacts: Conversation[]; syncWarnings: SyncWarning[]; smsMode: SmsMode }>>('/communications/conversations', scope);
      // One list, newest first: customers and new people together, like WhatsApp.
      const all = [...(Array.isArray(result?.conversations) ? result.conversations : []), ...(Array.isArray(result?.newContacts) ? result.newContacts : [])]
        .filter((item) => !channel || (item.channels[0] === channel && item.last.channel === channel))
        .sort((a, b) => Date.parse(b.last.at) - Date.parse(a.last.at));
      setData({ conversations: all, syncWarnings: Array.isArray(result?.syncWarnings) ? result.syncWarnings.filter(warning => !channel || (channel === 'WHATSAPP' ? warning.kind === 'WHATSAPP_SYNC_PROBLEM' : warning.kind === 'SMS_PHONE_SILENT')) : [], smsMode: result?.smsMode === 'CONNECTED' ? 'CONNECTED' : 'PHONE' });
      setFailed(false);
    } catch { setFailed(true); }
  }, [scope, channel]);
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => { void load(); });

  if (failed && !data) return <section className="panel"><p role="alert">Could not load your conversations.</p>
    <button type="button" className="button button-light" onClick={() => void load()}>Try again</button></section>;
  if (!data) return <p role="status">Loading conversations…</p>;
  if (emptyFallback && !data.conversations.length && !data.syncWarnings.length) return <>{emptyFallback}</>;
  const open = data.conversations.find((item) => item.key === openKey)
    ?? (openRef ? data.conversations.find((item) => openRef.contacts.some((c) => c === item.contactId || Object.values(item.replyContacts).includes(c))) : undefined)
    ?? (draft && draft.key === openKey ? draft : null);
  const waiting = data.conversations.filter((item) => item.needsReply).length;
  const usedTopics = TOPICS.filter(([topic]) => data.conversations.some((item) => item.topics?.includes(topic)));
  const shown = topicFilter ? data.conversations.filter((item) => item.topics?.includes(topicFilter)) : data.conversations;

  return <div className={'chat-app' + (open ? ' has-open-chat' : '')}>
    {data.syncWarnings.map((warning) => <div className="notice inbox-warning chat-warning" role="alert" key={warning.connectionId + warning.kind}>
      {warning.kind === 'SMS_PHONE_SILENT'
        ? <p><b>Your business phone has stopped syncing{warning.since ? ' since ' + new Date(warning.since).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}.</b> New texts and replies are waiting on the phone. Check it is switched on, charged and online, and that battery saving isn’t closing the SMS Gateway app.</p>
        : <p><b>WhatsApp has stopped syncing.</b> New WhatsApp messages may not appear here. An administrator can check it in Settings › Connections.</p>}
    </div>)}
    <section className="chat-list panel" aria-label={heading}>
      <div className="inbox-head"><h2>{heading}</h2>{waiting > 0 && <span className="inbox-badge">{waiting} waiting for a reply</span>}</div>
      {usedTopics.length > 0 && <div className="chat-topic-filter" role="group" aria-label="Show conversations about">
        <button type="button" className="chat-topic" aria-pressed={!topicFilter} onClick={() => setTopicFilter(null)}>All</button>
        {usedTopics.map(([topic, label]) => <button type="button" key={topic} className="chat-topic" aria-pressed={topicFilter === topic} onClick={() => setTopicFilter(topicFilter === topic ? null : topic)}>{label}</button>)}
      </div>}
      {data.conversations.length === 0 ? <p className="muted">No {channel ? CHANNEL[channel] : 'WhatsApp or SMS'} chats yet. They appear here when customers message you.</p> :
        shown.length === 0 ? <p className="muted">No conversations tagged {TOPIC_LABEL[topicFilter!]}.</p> :
        <ul className="inbox-list">{shown.map((item) => <li key={item.key}>
          <button type="button" className={'inbox-row' + (item.key === open?.key ? ' is-open' : '')} aria-current={item.key === open?.key ? 'true' : undefined} onClick={() => openChat(item)}>
            <span className="inbox-row-top"><strong>{title(item)}{item.kind === 'NEW_CONTACT' && <span className="chat-new-tag">New</span>}{item.kind === 'PROSPECT' && <span className="chat-new-tag is-prospect">Prospect</span>}</strong><time dateTime={item.last.at}>{when(item.last.at)}</time></span>
            <span className="inbox-row-text">{item.last.direction === 'OUTBOUND' ? 'You: ' : ''}{item.last.text ?? '(no text)'}</span>
            <span className="inbox-row-meta"><span className={'chat-channel is-' + item.channels[0]?.toLowerCase()}>{CHANNEL[item.channels[0]]}</span>{item.needsReply && <b> · Needs a reply</b>}{(item.topics ?? []).map((topic) => <span key={topic} className="chat-topic-tag">{TOPIC_LABEL[topic] ?? topic}</span>)}</span>
          </button>
        </li>)}</ul>}
    </section>
    {open ? <ConversationThread key={open.key} conversation={open} scope={scope} permissions={permissions} smsMode={data.smsMode} onBack={() => setOpenRef(null)} onChanged={load}
      draftFor={draftFor && (open.contactId === draftFor || Object.values(open.replyContacts).includes(draftFor)) ? draftFor : null} />
      : <section className="chat-empty panel" aria-hidden="true"><p className="muted">Choose a conversation to read and reply.</p></section>}
  </div>;
}

export function ConversationThread({ conversation, scope, permissions, smsMode, onBack, onChanged, embedded = false, startingText = '', draftFor = null }: {
  conversation: Conversation; scope: ApiWriteScope; permissions: string[]; smsMode: SmsMode; onBack: () => void; onChanged: () => Promise<void>;
  /** Open inside a quote, job or other record: same chat and reply box, without starting another quote. */
  embedded?: boolean; startingText?: string;
  /** The contact Ellie wrote a reply for. It fills the box; a person reads it and presses send. */
  draftFor?: string | null;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Each chat belongs to one channel and answers on it: WhatsApp on WhatsApp, SMS on SMS.
  const channel: Channel = conversation.channels[0] ?? conversation.last.channel;
  // With nothing connected, an SMS chat answers from the staff member's own phone.
  const fromPhone = channel === 'SMS' && smsMode === 'PHONE';
  const canReplyHere = channel === 'SMS' ? Boolean(conversation.customerId) && (!fromPhone || Boolean(conversation.phone)) : Boolean(conversation.replyContacts.WHATSAPP);
  const suggestion = useSmsSuggestion(channel === 'SMS' ? conversation.customerId : null, scope);
  const [text, setText] = useState(startingText);
  const reply = useEllieReply(draftFor, scope, setText);
  const [busy, setBusy] = useState(false);
  const [attachment, setAttachment] = useState<Attachment|null>(null);
  const [recording, setRecording] = useState(false);
  const pendingMedia=useRef<{attachment:Attachment;caption:string;key:string}|null>(null);
  const sendingMedia=useRef(false);
  const [error, setError] = useState('');
  // A send whose outcome is unknown is retried with the same key, so it can never go out twice.
  const pending = useRef<{ key: string; text: string } | null>(null);
  const endRef = useRef<HTMLLIElement | null>(null);
  const canSend = permissions.includes('communication.send');
  const load = useCallback(async () => {
    const query = conversation.customerId ? 'customerId=' + encodeURIComponent(conversation.customerId) : 'contactId=' + encodeURIComponent(conversation.contactId);
    try {
      const result = await apiGet<{ messages: Message[] }>('/communications/messages?limit=100&channel=' + channel + '&' + query, scope);
      setMessages((Array.isArray(result?.messages) ? result.messages : []).filter((m) => m.channel === channel).reverse());
      setFailed(false);
    } catch { setFailed(true); }
  }, [conversation.customerId, conversation.contactId, channel, scope]);
  useEffect(() => { void load(); }, [load]);
  useLiveRefresh(() => { void load(); });
  const count = messages?.length ?? 0;
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [count]);

  const lastInbound=(messages??[]).filter(m=>m.direction==='INBOUND').at(-1);
  const navigate=useNavigate();
  const inboundWhatsApp = (messages ?? []).filter((m) => m.channel === 'WHATSAPP' && m.direction === 'INBOUND');
  const lastInboundWhatsApp = inboundWhatsApp[inboundWhatsApp.length - 1];
  const whatsappWindowOpen = Boolean(lastInboundWhatsApp && Date.now() - Date.parse(lastInboundWhatsApp.occurred_at) < DAY_MS);
  const blocked = channel === 'WHATSAPP' && messages !== null && !whatsappWindowOpen
    ? 'WhatsApp lets you reply for 24 hours after their last message. When they write again, you can reply here.' : '';

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (blocked || recording || sendingMedia.current || busy) return;
    if (channel==='WHATSAPP'&&attachment) {
      const caption=attachment.kind==='audio'?'':body;
      if(caption.length>1024){setError('Attachment captions must be at most 1,024 characters.');return;}
      const same=pendingMedia.current?.attachment===attachment&&pendingMedia.current.caption===caption;
      const key=same?pendingMedia.current!.key:crypto.randomUUID();
      pendingMedia.current={attachment,caption,key};sendingMedia.current=true;setBusy(true);setError('');
      try{
        const result=await apiSendWhatsAppMedia<{message:{delivery_status:string}}>(attachment.file,{
          contactId:conversation.replyContacts.WHATSAPP!,idempotencyKey:key,kind:attachment.kind,mimeType:attachment.mimeType,filename:attachment.file.name.slice(0,180),caption,voice:attachment.voice,
        },scope);
        const status=result.message.delivery_status;
        if(status==='FAILED'){pendingMedia.current=null;setError('WhatsApp did not send the attachment. You can try again.');}
        else if(status==='UNKNOWN'||status==='QUEUED'){setError('Attachment delivery is not confirmed yet. Check the conversation; trying this same file and caption again checks the same attempt.');}
        else {pendingMedia.current=null;setAttachment(null);if(attachment.kind!=='audio')setText('');}
        await load();void onChanged();
      }catch(e){
        if(e instanceof ApiRequestError&&e.confirmedNotSent)pendingMedia.current=null;
        setError(e instanceof Error?e.message:'Could not confirm attachment status.');
        await load();
      }finally{sendingMedia.current=false;setBusy(false);}
      return;
    }
    if (!body) return;
    setBusy(true); setError('');
    const reuse = pending.current && pending.current.text === body ? pending.current.key : null;
    const requestId = reuse ?? crypto.randomUUID();
    pending.current = { key: requestId, text: body };
    try {
      if (channel === 'SMS') await apiPost('/customer-messages/customers/' + encodeURIComponent(conversation.customerId!) + '/sms', { text: body, requestId }, scope);
      else await apiPost('/communications/whatsapp/send', { contactId: conversation.replyContacts.WHATSAPP, textBody: body, idempotencyKey: 'inbox:' + requestId }, scope);
      pending.current = null;
      setText(''); suggestion.clear(); reply.clear();
      await load();
      void onChanged();
    } catch (sendError) {
      if (sendError instanceof ApiRequestError && sendError.confirmedNotSent) pending.current = null;
      setError(sendError instanceof Error ? sendError.message : 'The message was not sent.');
    } finally { setBusy(false); }
  };

  return <section className="panel chat-thread" aria-label={'Conversation with ' + title(conversation)}>
    <header className="chat-thread-head">
      {!embedded && <button type="button" className="button button-light chat-back" onClick={onBack} aria-label="Back to conversations">←</button>}
      <div><h2>{title(conversation)}</h2>
        <p className="muted">{[CHANNEL[channel], conversation.kind === 'NEW_CONTACT' ? (conversation.name !== 'New contact' ? conversation.name : null) : conversation.phone, conversation.kind === 'PROSPECT' ? 'Prospect' : conversation.kind === 'NEW_CONTACT' ? 'New contact' : null].filter(Boolean).join(' · ')}</p></div>
    </header>
    {canSend && conversation.kind !== 'NEW_CONTACT' && conversation.contactId && <TopicChips conversation={conversation} scope={scope} onChanged={onChanged} />}
    {channel === 'WHATSAPP' && conversation.kind === 'CUSTOMER' && lastInboundWhatsApp && <CaseFromChat key={lastInboundWhatsApp.id} messageId={lastInboundWhatsApp.id} scope={scope} permissions={permissions} />}
    {conversation.kind === 'NEW_CONTACT' && <NewContactBar conversation={conversation} scope={scope} permissions={permissions} onDone={async () => { await onChanged(); }} onIgnored={onBack} />}
    {!embedded && conversation.kind === 'PROSPECT' && <ProspectBar enquiryMessageId={lastInbound?.id} loading={messages===null} conversation={conversation} scope={scope} permissions={permissions} onDone={async () => { await onChanged(); }} />}
    {!embedded&&conversation.kind==='CUSTOMER'&&conversation.customerId&&lastInbound&&permissions.includes('sales.write')&&<div className="button-row"><button type="button" className="button button-light" onClick={()=>navigate('/workspace/capabilities/SALES?start=1&customerId='+encodeURIComponent(conversation.customerId!)+'&enquiryId='+encodeURIComponent(lastInbound.id))}>Prepare quote</button></div>}
    {failed && !messages && <p role="alert">Could not load this conversation. <button type="button" className="button button-light" onClick={() => void load()}>Try again</button></p>}
    {!messages && !failed && <p role="status">Loading…</p>}
    {messages && <ol className="inbox-messages">{messages.map((message) => <li key={message.id} className={message.direction === 'INBOUND' ? 'is-in' : 'is-out'}>
      {channel==='WHATSAPP'&&message.message_type&&['image','video','audio','document','sticker'].includes(message.message_type)&&<WhatsAppMessageMedia id={message.id} kind={message.message_type} mediaId={message.content?.mediaId} filename={message.content?.filename} voice={message.content?.voice} scope={scope}/>}
      {messageText(message)&&<p>{messageText(message)}</p>}
      <small>{CHANNEL[message.channel] ?? message.channel} · {when(message.occurred_at)}{message.direction === 'OUTBOUND' ? ' · ' + (STATUS[message.delivery_status] ?? message.delivery_status) : ''}</small>
    </li>)}<li ref={endRef} className="chat-end" aria-hidden="true" /></ol>}
    {canSend && canReplyHere && fromPhone ? <PhoneSmsReply conversation={conversation} scope={scope} suggestion={suggestion} draft={reply} onSaved={async () => { await load(); void onChanged(); }} />
    : canSend && canReplyHere ? <form className={'chat-reply' + (reply.draft ? ' has-draft' : '')} onSubmit={(event) => void send(event)}>
      {blocked ? <p className="muted chat-blocked">{blocked}</p> : <>
        {channel==='WHATSAPP'&&messages!==null&&whatsappWindowOpen&&<WhatsAppAttachmentComposer attachment={attachment} onSelected={setAttachment} onRecording={setRecording} disabled={busy}/>}
        <textarea className="field" rows={reply.draft?.text ? 6 : 2} aria-label={'Message by ' + CHANNEL[channel]} placeholder={'Message by ' + CHANNEL[channel]}
          maxLength={channel === 'SMS' ? 459 : 4096} disabled={recording||attachment?.kind==='audio'||busy} value={text} onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
        <button className="button button-dark" disabled={busy || recording || (!attachment&&!text.trim())}>{busy ? 'Sending…' : 'Send'}</button>
        {channel === 'SMS' ? <SuggestButton suggestion={suggestion} text={text} setText={setText} />
          : !text.trim() && !attachment && lastInbound && messages?.at(-1)?.direction === 'INBOUND' && <button type="button" className="button button-light chat-suggest" disabled={busy || reply.busy} onClick={() => void reply.write(conversation.replyContacts.WHATSAPP!)}>{reply.busy ? 'Ellie is writing…' : 'Suggest with Ellie'}</button>}
      </>}
      {!blocked && <EllieReplyNotes reply={reply} />}
      {suggestion.notice && <p className="muted chat-suggested">{suggestion.notice}</p>}
      {error && <p role="alert" className="chat-error">{error}</p>}
    </form> : <p className="muted chat-blocked">{!canSend ? 'Your role can read messages but not send them.'
      : conversation.kind === 'PROSPECT' ? 'Make them a customer to reply by SMS.'
      : conversation.kind === 'NEW_CONTACT' ? 'Say who this is to reply by SMS.' : 'Add a mobile number to the customer record to reply by SMS.'}</p>}
  </section>;
}

/**
 * Open a support case from this chat: the case gets the customer and the customer's last
 * message. If that message already opened a case, staff are taken to it instead.
 */
function CaseFromChat({ messageId, scope, permissions }: { messageId: string; scope: ApiWriteScope; permissions: string[] }) {
  const navigate = useNavigate();
  const [existing, setExisting] = useState<{ id: string; title: string } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const allowed = ['communication.read', 'customer.read', 'work.execute'].every((permission) => permissions.includes(permission));
  const open = (id: string) => navigate('/workspace/capabilities/CUSTOMER_SUPPORT?recordId=' + encodeURIComponent(id));
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    apiGet<{ case: { id: string; title: string } | null }>('/communications/messages/' + encodeURIComponent(messageId) + '/support-case', scope)
      .then((result) => { if (live) setExisting(result?.case ?? null); })
      .catch(() => { if (live) setExisting(null); });
    return () => { live = false; };
  }, [messageId, scope, allowed]);
  if (!allowed) return null;
  const create = async () => {
    setBusy(true); setError('');
    try {
      const result = await apiPost<{ caseId: string }>('/communications/messages/' + encodeURIComponent(messageId) + '/support-case', {}, scope);
      open(result.caseId);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'The case was not opened.');
      setBusy(false);
    }
  };
  return <div className="chat-new-bar">
    {existing ? <><p>Their last message already opened a case: <b>{existing.title}</b>.</p>
      <div className="button-row"><button type="button" className="button button-light" onClick={() => open(existing.id)}>Go to the case</button></div></>
    : <><p className="muted">Is this a fault or a request? Open a case with their last message, then plan the visit and reply from the case.</p>
      <div className="button-row"><button type="button" className="button button-dark" disabled={busy || existing === undefined} onClick={() => void create()}>{busy ? 'Opening…' : 'Open a case'}</button></div></>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

type ReplyDraft = { status: string; text: string; from: string[]; check: string[] };
/** Ellie's reply, written from this customer's own records. It fills an empty box and never sends. */
export function useEllieReply(contactId: string | null, scope: ApiWriteScope | undefined, setText: (update: (current: string) => string) => void) {
  const [draft, setDraft] = useState<ReplyDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The same person in the same business: a new object each time the page draws is not a reason to ask again.
  const organizationId = scope?.organizationId, userId = scope?.userId;
  const write = useCallback(async (id: string) => {
    if (!organizationId || !userId) return;
    setBusy(true); setError('');
    try {
      const result = await apiGet<ReplyDraft>('/intelligence/ellie/reply-draft?contactId=' + encodeURIComponent(id), { organizationId, userId });
      setDraft(result);
      // Words somebody has already typed are never replaced.
      if (result.text) setText((current) => current.trim() ? current : result.text);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Ellie could not write a reply just now. Write your own.'); }
    finally { setBusy(false); }
  }, [organizationId, userId, setText]);
  useEffect(() => { if (contactId) void write(contactId); }, [contactId, write]);
  return { draft, busy, error, write, clear: () => { setDraft(null); setError(''); } };
}
export function EllieReplyNotes({ reply }: { reply: Pick<ReturnType<typeof useEllieReply>, 'draft' | 'error' | 'busy'> }) {
  if (reply.busy) return <p className="muted chat-suggested" role="status">Ellie is writing…</p>;
  if (reply.error) return <p className="muted chat-suggested" role="status">{reply.error}</p>;
  if (!reply.draft) return null;
  const { text, from, check } = reply.draft;
  return <div className="chat-suggested" role="status">
    {text && <p className="muted">Written by Ellie{from.length ? ' using ' + from.join(' and ') : ''}. Read it and change anything before sending.</p>}
    {check.length > 0 && <ul className="chat-reply-checks">{check.map((item) => <li key={item}>{item}</li>)}</ul>}
  </div>;
}

type Suggestion = ReturnType<typeof useSmsSuggestion>;
/** Ellie suggests an SMS response; it only fills the box, and staff edit it before it goes anywhere. */
function useSmsSuggestion(customerId: string | null, scope: ApiWriteScope) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const ask = async (note: string): Promise<string | null> => {
    if (!customerId) return null;
    setBusy(true); setNotice('');
    try {
      const result = await apiPost<{ text: string }>('/customer-messages/customers/' + encodeURIComponent(customerId) + '/sms/suggest', { note }, { ...scope, timeoutMs: 30000 });
      setNotice('Suggested by Ellie. Read it and change anything before sending.');
      return result.text.slice(0, 459);
    } catch (suggestError) {
      setNotice(suggestError instanceof Error ? suggestError.message : 'Ellie could not suggest a response right now. Write your own.');
      return null;
    } finally { setBusy(false); }
  };
  return { available: Boolean(customerId), busy, notice, ask, clear: () => setNotice('') };
}
function SuggestButton({ suggestion, text, setText, disabled }: { suggestion: Suggestion; text: string; setText: (value: string) => void; disabled?: boolean }) {
  if (!suggestion.available) return null;
  return <button type="button" className="button button-light chat-suggest" disabled={disabled || suggestion.busy}
    onClick={() => void suggestion.ask(text.trim()).then((value) => { if (value) setText(value); })}>
    {suggestion.busy ? 'Ellie is writing…' : text.trim() ? 'Improve with Ellie' : 'Suggest with Ellie'}</button>;
}

/** SMS from the staff member's own phone: free, no app. Kept in the chat once they say it went out. */
function PhoneSmsReply({ conversation, scope, suggestion, draft, onSaved }: {
  conversation: Conversation; scope: ApiWriteScope; suggestion: Suggestion; draft: ReturnType<typeof useEllieReply>; onSaved: () => Promise<void>;
}) {
  const [text, setText] = useState('');
  const written = draft.draft?.text ?? '';
  useEffect(() => { if (written) setText((current) => current.trim() ? current : written); }, [written]);
  // The same key is kept until it is saved, so confirming twice can never record it twice.
  const [opened, setOpened] = useState<{ text: string; requestId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const body = text.trim();
  const confirm = async () => {
    if (!opened) return;
    setBusy(true); setError('');
    try {
      await apiPost('/customer-messages/customers/' + encodeURIComponent(conversation.customerId!) + '/sms/sent-from-phone', opened, { ...scope, timeoutMs: 30000 });
      setOpened(null); setText(''); suggestion.clear(); draft.clear();
      await onSaved();
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'Could not save it to the chat. Try again.'); }
    finally { setBusy(false); }
  };
  return <div className={'chat-reply chat-reply-phone' + (draft.draft ? ' has-draft' : '')} role="group" aria-label="Respond by SMS">
    <textarea className="field" rows={draft.draft?.text ? 6 : 2} aria-label="Message by SMS" placeholder="Message by SMS" maxLength={459} value={text}
      disabled={opened !== null} onChange={(event) => setText(event.target.value)} />
    {!opened ? <div className="button-row">
      {body ? <a className="button button-dark" href={'sms:' + conversation.phone + '?body=' + encodeURIComponent(body)}
        onClick={() => setOpened({ text: body, requestId: crypto.randomUUID() })}>Open in SMS</a>
        : <button type="button" className="button button-dark" disabled>Open in SMS</button>}
      <SuggestButton suggestion={suggestion} text={text} setText={setText} />
    </div> : <div className="chat-phone-confirm" role="group" aria-label="Did the text go out?">
      <p><b>Did the text go out from your phone?</b> It’s kept in this chat only when you say yes.</p>
      <div className="button-row">
        <button type="button" className="button button-dark" disabled={busy} onClick={() => void confirm()}>{busy ? 'Saving…' : 'Yes, I sent it'}</button>
        <button type="button" className="button button-light" disabled={busy} onClick={() => setOpened(null)}>Not sent</button>
      </div>
    </div>}
    {suggestion.notice && <p className="muted chat-suggested">{suggestion.notice}</p>}
    <EllieReplyNotes reply={draft} />
    <p className="muted chat-phone-note">Sent from your own phone and SIM, at no extra cost. Their replies come to your phone.</p>
    {error && <p role="alert" className="chat-error">{error}</p>}
  </div>;
}

/** Tags for what the chat is about. Tap to add or remove. */
function TopicChips({ conversation, scope, onChanged }: { conversation: Conversation; scope: ApiWriteScope; onChanged: () => Promise<void> }) {
  const [topics, setTopics] = useState<Topic[]>(conversation.topics ?? []);
  const [error, setError] = useState('');
  const saved = (conversation.topics ?? []).join(',');
  useEffect(() => { setTopics(saved ? saved.split(',') as Topic[] : []); }, [saved]);
  const toggle = async (topic: Topic) => {
    const before = topics;
    const next = topics.includes(topic) ? topics.filter((t) => t !== topic) : [...topics, topic];
    setTopics(next); setError('');
    try { await apiPost('/communications/contacts/' + encodeURIComponent(conversation.contactId) + '/topics', { topics: next }, scope); void onChanged(); }
    catch (tagError) { setTopics(before); setError(tagError instanceof Error ? tagError.message : 'Could not save the tag.'); }
  };
  return <div className="chat-topics" role="group" aria-label="What this conversation is about">
    {TOPICS.map(([topic, label]) => <button type="button" key={topic} className="chat-topic" aria-pressed={topics.includes(topic)} onClick={() => void toggle(topic)}>{label}</button>)}
    {error && <p role="alert" className="chat-error">{error}</p>}
  </div>;
}

/** Inside a new person's chat: who is this? Someone in your records, a new prospect, or not business. */
function NewContactBar({ conversation, scope, permissions, onDone, onIgnored }: {
  conversation: Conversation; scope: ApiWriteScope; permissions: string[]; onDone: () => Promise<void>; onIgnored: () => void;
}) {
  const [mode, setMode] = useState<'choose' | 'records' | 'prospect'>('choose');
  const [search, setSearch] = useState('');
  const [name, setName] = useState(conversation.name && conversation.name !== 'New contact' ? conversation.name : '');
  const [matches, setMatches] = useState<Array<{ id: string; name: string }> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canLink = permissions.includes('customer.write');
  const canProspect = permissions.includes('relationship.write');
  if (!canLink && !canProspect) return <div className="chat-new-bar"><p>Someone with access to customers can say who this is.</p></div>;
  const path = (action: string) => '/communications/contacts/' + encodeURIComponent(conversation.contactId) + '/' + action;
  const find = async (event: FormEvent) => {
    event.preventDefault(); setError('');
    try { setMatches((await listCustomers({ search, pageSize: 5 })).customers.map((c) => ({ id: c.id, name: c.name }))); }
    catch { setError('Could not search your customers.'); }
  };
  const act = async (action: string, body: unknown, after?: () => void) => {
    setError(''); setBusy(true);
    try { await apiPost(path(action), body, scope); after?.(); await onDone(); }
    catch (actError) { setError(actError instanceof Error ? actError.message : 'That did not work.'); }
    finally { setBusy(false); }
  };
  const back = <button type="button" className="button button-light" onClick={() => { setMode('choose'); setMatches(null); setError(''); }}>Back</button>;
  return <div className="chat-new-bar" aria-label="Who is this?">
    <p><b>Who is this?</b></p>
    {mode === 'choose' && <div className="button-row">
      {canLink && <button type="button" className="button button-light" onClick={() => setMode('records')}>In your records</button>}
      {canProspect && <button type="button" className="button button-dark" onClick={() => setMode('prospect')}>New and interested</button>}
      {canLink && <button type="button" className="button button-light" disabled={busy} onClick={() => void act('ignore', {}, onIgnored)}>Not business</button>}
    </div>}
    {mode === 'records' && <form className="form-stack" onSubmit={(event) => void find(event)}>
      <label className="field-wrap"><span className="field-label">Find them in your customers</span>
        <input className="field" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or phone" /></label>
      <div className="button-row"><button className="button button-light" disabled={!search.trim()}>Search</button>{back}</div>
      {matches && (matches.length ? <ul className="inbox-matches">{matches.map((match) => <li key={match.id}>
        <button type="button" className="button button-light" disabled={busy} onClick={() => void act('link', { customerId: match.id })}>This is {match.name}</button>
      </li>)}</ul> : <p className="muted">No customer found. If they’re new, go back and choose New and interested.</p>)}
    </form>}
    {mode === 'prospect' && <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void act('prospect', { name: name.trim() }); }}>
      <p className="muted">Save them as a prospect. When they buy, make them a customer from this chat.</p>
      <label className="field-wrap"><span className="field-label">Their name</span>
        <input className="field" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} /></label>
      <div className="button-row"><button className="button button-dark" disabled={busy || !name.trim()}>Save prospect</button>{back}</div>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

/** Inside a prospect's chat: when they buy, make them a customer. */
function ProspectBar({ conversation, scope, permissions, onDone, enquiryMessageId, loading }: {
  conversation: Conversation; scope: ApiWriteScope; permissions: string[]; onDone: () => Promise<void>; enquiryMessageId?:string; loading:boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate=useNavigate();
  const canConvert=permissions.includes('customer.write')&&permissions.includes('relationship.write');
  const canQuote=!!conversation.prospectPartyId&&permissions.includes('sales.write')&&permissions.includes('relationship.read');
  if (!canConvert&&!canQuote) return null;
  const make = async () => {
    setBusy(true); setError('');
    try { await apiPost('/communications/contacts/' + encodeURIComponent(conversation.contactId) + '/make-customer', {}, scope); await onDone(); }
    catch (makeError) { setError(makeError instanceof Error ? makeError.message : 'That did not work.'); }
    finally { setBusy(false); }
  };
  return <div className="chat-new-bar is-prospect" aria-label="Prospect">
    <p><b>Prospect.</b> Interested, not a customer yet.</p>
    <div className="button-row">{canQuote&&<button type="button" className="button button-dark" disabled={loading} onClick={()=>navigate('/workspace/capabilities/SALES?start=1&prospectId='+encodeURIComponent(conversation.prospectPartyId!)+(enquiryMessageId?'&enquiryId='+encodeURIComponent(enquiryMessageId):''))}>Prepare quote</button>}{canConvert&&<button type="button" className="button button-light" disabled={busy} onClick={() => void make()}>{busy ? 'Saving…' : 'Make customer'}</button>}</div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
