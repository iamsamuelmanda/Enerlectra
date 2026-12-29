import { useCallback, useEffect, useState } from 'react';
import { apiGet, type ApiWriteScope } from '@/lib/api';
import type { QuoteEnquiry } from '@/lib/operational-api';
import { conversationScope, ConversationProblem, EmailThread, type Email } from './CustomerConversation';
import { ConversationThread, type Conversation, type SmsMode } from './InboxConversations';


/** The customer's own conversation, open inside the quote it led to. Same messages as Messages and Gmail. */
export default function QuoteConversation({ enquiry, permissions, quoteText }: { enquiry: QuoteEnquiry; permissions: string[]; quoteText: string }) {
  const [scope, setScope] = useState<ApiWriteScope | null>(null);
  const [failed, setFailed] = useState(false);
  const show = async () => { const next = await conversationScope(); setScope(next); setFailed(!next); };
  if (!enquiry.contactId || !permissions.includes('communication.read')) return null;
  const channel = enquiry.channel === 'EMAIL' ? 'email' : enquiry.channel === 'WHATSAPP' ? 'WhatsApp' : enquiry.channel;
  if (!scope) return <div className="button-row"><button type="button" className="button button-light" onClick={() => void show()}>Continue on {channel}</button>{failed && <p role="alert">Sign in again to open this conversation.</p>}</div>;
  return <section aria-label="Customer conversation" className="quote-conversation">
    {enquiry.channel === 'EMAIL' ? <EnquiryEmails enquiry={enquiry} permissions={permissions} scope={scope} quoteText={quoteText} />
      : <ChatThread enquiry={enquiry} permissions={permissions} scope={scope} quoteText={quoteText} onClose={() => setScope(null)} />}
  </section>;
}

type ThreadProps = { enquiry: QuoteEnquiry; permissions: string[]; scope: ApiWriteScope; quoteText: string };

function EnquiryEmails({ enquiry, permissions, scope, quoteText }: ThreadProps) {
  const [emails, setEmails] = useState<Email[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await apiGet<{ messages: Email[] }>('/communications/messages?limit=50&channel=EMAIL&contactId=' + encodeURIComponent(enquiry.contactId!), scope);
      setEmails([...(result.messages ?? [])].reverse()); setFailed(false);
    } catch { setFailed(true); }
  }, [enquiry.contactId, scope]);
  useEffect(() => { void load(); }, [load]);
  if (!emails) return failed ? <ConversationProblem onRetry={() => void load()} /> : <p role="status">Loading…</p>;
  return <EmailThread emails={emails} permissions={permissions} scope={scope} connectionId={enquiry.connectionId} replyToId={enquiry.id} startingText={quoteText} replyLabel="Reply with this quote" onSent={load} />;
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
  if (failed && !found) return <ConversationProblem onRetry={() => void load()} />;
  if (!found) return <p role="status">Loading…</p>;
  if (!found.conversation) return <p className="muted">This conversation is older than the ones shown here. Open Messages to find it.</p>;
  return <ConversationThread conversation={found.conversation} scope={scope} permissions={permissions} smsMode={found.smsMode} onBack={onClose} onChanged={load} embedded startingText={quoteText} />;
}
