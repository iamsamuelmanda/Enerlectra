import { useCallback, useEffect, useState } from 'react';
import { apiGet, getActiveOrganizationId, type ApiWriteScope } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import type { QuoteEnquiry } from '@/lib/operational-api';
import GmailCompose from './GmailCompose';
import { ConversationThread, type Conversation, type SmsMode } from './InboxConversations';

type Email = { id: string; direction: 'INBOUND' | 'OUTBOUND'; text_body: string | null; occurred_at: string; delivery_status: string; content?: { subject?: unknown } | null };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The customer's own conversation, open inside the quote it led to. Same messages as Messages and Gmail. */
export default function QuoteConversation({ enquiry, permissions, quoteText }: { enquiry: QuoteEnquiry; permissions: string[]; quoteText: string }) {
  const [scope, setScope] = useState<ApiWriteScope | null>(null);
  const [failed, setFailed] = useState(false);
  // Replies are tied to the person and business they were opened under, as in Messages.
  const show = async () => {
    setFailed(false);
    const { data } = await supabase.auth.getSession();
    const organizationId = getActiveOrganizationId();
    if (data.session && organizationId) setScope({ userId: data.session.user.id, organizationId }); else setFailed(true);
  };
  if (!enquiry.contactId || !permissions.includes('communication.read')) return null;
  const channel = enquiry.channel === 'EMAIL' ? 'email' : enquiry.channel === 'WHATSAPP' ? 'WhatsApp' : enquiry.channel;
  if (!scope) return <div className="button-row"><button type="button" className="button button-light" onClick={() => void show()}>Continue on {channel}</button>{failed && <p role="alert">Sign in again to open this conversation.</p>}</div>;
  return <section aria-label="Customer conversation" className="quote-conversation">
    {enquiry.channel === 'EMAIL' ? <EmailThread enquiry={enquiry} permissions={permissions} scope={scope} quoteText={quoteText} />
      : <ChatThread enquiry={enquiry} permissions={permissions} scope={scope} quoteText={quoteText} onClose={() => setScope(null)} />}
  </section>;
}

type ThreadProps = { enquiry: QuoteEnquiry; permissions: string[]; scope: ApiWriteScope; quoteText: string };
const Problem = ({ onRetry }: { onRetry: () => void }) => <p role="alert">Could not load this conversation. <button type="button" className="button button-light" onClick={onRetry}>Try again</button></p>;

function EmailThread({ enquiry, permissions, scope, quoteText }: ThreadProps) {
  const [emails, setEmails] = useState<Email[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await apiGet<{ messages: Email[] }>('/communications/messages?limit=50&channel=EMAIL&contactId=' + encodeURIComponent(enquiry.contactId!), scope);
      setEmails([...(result.messages ?? [])].reverse()); setFailed(false);
    } catch { setFailed(true); }
  }, [enquiry.contactId, scope]);
  useEffect(() => { void load(); }, [load]);
  // Answer the latest email they sent, so the reply lands in the thread they are reading.
  const latest = emails?.filter(item => item.direction === 'INBOUND').at(-1)?.id ?? enquiry.id;
  return <div className="form-stack">
    {failed && !emails && <Problem onRetry={() => void load()} />}
    {!emails && !failed && <p role="status">Loading…</p>}
    {emails && <ol className="inbox-messages">{emails.map(email => <li key={email.id} className={email.direction === 'INBOUND' ? 'is-in' : 'is-out'}>
      {typeof email.content?.subject === 'string' && email.content.subject && <b>{email.content.subject}</b>}
      <p className="whitespace-pre-wrap break-words">{email.text_body || 'This email has no readable text.'}</p>
      <small>{when(email.occurred_at)}{email.direction === 'OUTBOUND' ? ' · ' + (email.delivery_status === 'SENT' ? 'Sent' : email.delivery_status === 'FAILED' ? 'Not sent' : 'Not confirmed') : ''}</small>
    </li>)}</ol>}
    {emails && enquiry.connectionId && permissions.includes('communication.send') &&
      <GmailCompose key={latest} scope={scope} connectionId={enquiry.connectionId} replyToId={latest} startingText={quoteText} label="Reply with this quote" onSent={load} />}
  </div>;
}

function ChatThread({ enquiry, permissions, scope, quoteText, onClose }: ThreadProps & { onClose: () => void }) {
  const [found, setFound] = useState<{ conversation: Conversation | null; smsMode: SmsMode } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await apiGet<{ conversations?: Conversation[]; newContacts?: Conversation[]; smsMode?: SmsMode }>('/communications/conversations', scope);
      const all = [...(result.conversations ?? []), ...(result.newContacts ?? [])];
      const conversation = all.find(item => item.channels.includes(enquiry.channel as Conversation['channels'][number]) &&
        (item.contactId === enquiry.contactId || Object.values(item.replyContacts).includes(enquiry.contactId!))) ?? null;
      setFound({ conversation, smsMode: result.smsMode === 'CONNECTED' ? 'CONNECTED' : 'PHONE' }); setFailed(false);
    } catch { setFailed(true); }
  }, [enquiry.channel, enquiry.contactId, scope]);
  useEffect(() => { void load(); }, [load]);
  if (failed && !found) return <Problem onRetry={() => void load()} />;
  if (!found) return <p role="status">Loading…</p>;
  if (!found.conversation) return <p className="muted">This conversation is older than the ones shown here. Open Messages to find it.</p>;
  return <ConversationThread conversation={found.conversation} scope={scope} permissions={permissions} smsMode={found.smsMode} onBack={onClose} onChanged={load} insideQuote startingText={quoteText} />;
}
