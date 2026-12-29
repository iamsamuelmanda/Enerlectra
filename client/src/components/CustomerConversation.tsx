import { useCallback, useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { apiGet, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import { listCustomers } from '@/lib/operational-api';
import GmailCompose from './GmailCompose';
import { ConversationThread, smsDraft, type Conversation, type SmsMode } from './InboxConversations';

export type Email = { id: string; connection_id?: string | null; direction: 'INBOUND' | 'OUTBOUND'; text_body: string | null; occurred_at: string; delivery_status: string; content?: { subject?: unknown } | null };
type Way = 'WHATSAPP' | 'SMS' | 'EMAIL';
const WAY: Record<Way, string> = { WHATSAPP: 'WhatsApp', SMS: 'SMS', EMAIL: 'Email' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** Replies are tied to the person and business they were opened under, as in Messages. */
export async function conversationScope(): Promise<ApiWriteScope | null> {
  const { data } = await supabase.auth.getSession();
  const organizationId = getActiveOrganizationId();
  return data.session && organizationId ? { userId: data.session.user.id, organizationId } : null;
}
export const ConversationProblem = ({ onRetry }: { onRetry: () => void }) => <p role="alert">Could not load this conversation. <button type="button" className="button button-light" onClick={onRetry}>Try again</button></p>;

/**
 * The customer's own messages, open inside the job, visit, claim or payment being worked on.
 * These are the same conversations as Messages and Gmail, not a copy.
 */
export default function CustomerConversation({ customerId, permissions, without, startingText, replyLabel }: {
  customerId: string; permissions: string[]; /** A channel this record already shows its own way. */ without?: Way;
  startingText?: string; replyLabel?: string;
}) {
  const [scope, setScope] = useState<ApiWriteScope | null>(null);
  const [failed, setFailed] = useState(false);
  if (!permissions.includes('communication.read') || !permissions.includes('customer.read')) return null;
  const show = async () => { const next = await conversationScope(); setScope(next); setFailed(!next); };
  if (!scope) return <div className="button-row"><button type="button" className="button button-light" onClick={() => void show()}>
    <MessageCircle size={15} aria-hidden="true" /> {without === 'WHATSAPP' ? 'SMS and email' : 'Messages'}</button>
    {failed && <p role="alert">Sign in again to open this conversation.</p>}</div>;
  return <OpenConversation customerId={customerId} permissions={permissions} scope={scope} without={without} startingText={startingText} replyLabel={replyLabel} onClose={() => setScope(null)} />;
}

type Loaded = { chats: Conversation[]; emails: Email[]; smsMode: SmsMode };
function OpenConversation({ customerId, permissions, scope, without, startingText, replyLabel, onClose }: {
  customerId: string; permissions: string[]; scope: ApiWriteScope; without?: Way; startingText?: string; replyLabel?: string; onClose: () => void;
}) {
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<Way | null>(null);
  const load = useCallback(async () => {
    const id = encodeURIComponent(customerId);
    try {
      const [chat, email] = await Promise.all([
        apiGet<{ conversations?: Conversation[]; smsMode?: SmsMode }>('/communications/conversations?customerId=' + id, scope),
        apiGet<{ messages?: Email[] }>('/communications/messages?limit=50&channel=EMAIL&customerId=' + id, scope),
      ]);
      const chats = (chat.conversations ?? []).filter(item => item.customerId === customerId);
      // No SMS yet: staff can start one when the customer has a mobile number.
      if (without !== 'SMS' && permissions.includes('communication.send') && !chats.some(item => item.channels.includes('SMS'))) {
        const customer = (await listCustomers({ recordId: customerId, pageSize: 1 })).customers[0];
        const draft = customer?.id === customerId ? smsDraft(customer) : null;
        if (draft?.phone) chats.push(draft);
      }
      setData({ chats, emails: [...(email.messages ?? [])].reverse(), smsMode: chat.smsMode === 'CONNECTED' ? 'CONNECTED' : 'PHONE' });
      setFailed(false);
    } catch { setFailed(true); }
  }, [customerId, permissions, scope, without]);
  useEffect(() => { void load(); }, [load]);
  const close = <button type="button" className="button button-light" onClick={onClose}>Close messages</button>;
  if (!data) return failed ? <ConversationProblem onRetry={() => void load()} /> : <p role="status">Loading messages…</p>;
  const ways: Way[] = [...data.chats.map(item => item.channels[0]), ...(data.emails.length ? ['EMAIL' as const] : [])].filter(way => way !== without);
  if (!ways.length) return <section aria-label="Customer conversation" className="quote-conversation form-stack">
    <p className="muted">No messages with this customer yet. Add their mobile number to their record to send an SMS from here.</p><div className="button-row">{close}</div></section>;
  // The channel used most recently opens first; a channel with nothing in it yet comes last.
  const latest = (way: Way) => way === 'EMAIL' ? Date.parse(data.emails.at(-1)!.occurred_at)
    : (item => item?.last.text === null && !item.contactId ? 0 : Date.parse(item?.last.at ?? ''))(data.chats.find(chat => chat.channels[0] === way));
  const sorted = [...ways].sort((a, b) => latest(b) - latest(a));
  const way = chosen && ways.includes(chosen) ? chosen : sorted[0];
  const chat = data.chats.find(item => item.channels[0] === way);
  return <section aria-label="Customer conversation" className="quote-conversation form-stack">
    <div className="button-row">{sorted.length > 1 && sorted.map(item => <button type="button" key={item} className="chat-topic" aria-pressed={item === way} onClick={() => setChosen(item)}>{WAY[item]}</button>)}
      {close}</div>
    {way === 'EMAIL' ? <EmailThread emails={data.emails} permissions={permissions} scope={scope} startingText={startingText} replyLabel={replyLabel} onSent={load} />
      : chat && <ConversationThread key={chat.key} conversation={chat} scope={scope} permissions={permissions} smsMode={data.smsMode} onBack={onClose} onChanged={load} embedded startingText={startingText} />}
  </section>;
}

export function EmailThread({ emails, permissions, scope, connectionId, replyToId, startingText, replyLabel, onSent }: {
  emails: Email[]; permissions: string[]; scope: ApiWriteScope; connectionId?: string | null; replyToId?: string; startingText?: string; replyLabel?: string; onSent: () => unknown;
}) {
  // Answer the latest email they sent, so the reply lands in the thread being read.
  const inbound = emails.filter(item => item.direction === 'INBOUND').at(-1);
  const answer = inbound?.id ?? replyToId;
  const account = inbound?.connection_id ?? connectionId;
  return <div className="form-stack">
    <ol className="inbox-messages">{emails.map(email => <li key={email.id} className={email.direction === 'INBOUND' ? 'is-in' : 'is-out'}>
      {typeof email.content?.subject === 'string' && email.content.subject && <b>{email.content.subject}</b>}
      <p className="whitespace-pre-wrap break-words">{email.text_body || 'This email has no readable text.'}</p>
      <small>{when(email.occurred_at)}{email.direction === 'OUTBOUND' ? ' · ' + (email.delivery_status === 'SENT' ? 'Sent' : email.delivery_status === 'FAILED' ? 'Not sent' : 'Not confirmed') : ''}</small>
    </li>)}</ol>
    {account && answer && permissions.includes('communication.send') &&
      <GmailCompose key={answer} scope={scope} connectionId={account} replyToId={answer} startingText={startingText} label={replyLabel ?? 'Reply by email'} onSent={onSent} />}
  </div>;
}
