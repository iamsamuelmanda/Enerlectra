import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiRequestError, apiGet, apiPost, type ApiWriteScope } from '@/lib/api';

type CaseMessage = {
  id: string; direction: 'INBOUND' | 'OUTBOUND'; text: string | null; status: string; at: string; original: boolean;
  location: { latitude: number; longitude: number; name: string | null; address: string | null } | null;
};
type Thread = {
  organizationId: string; caseId: string; available: boolean; sourceMessageId: string | null;
  contact?: { id: string; name: string | null }; windowEndsAt?: string | null; messages: CaseMessage[]; canReply?: boolean;
};

const STATUS: Record<string, string> = { QUEUED: 'Sending', UNKNOWN: 'Not confirmed', SENT: 'Sent', DELIVERED: 'Delivered', READ: 'Read', FAILED: 'Not sent' };
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The case's WhatsApp conversation: the message that opened it, every reply and its delivery
 * status. Replies are sent from the business's connected number through the same send path as
 * the inbox, so the 24-hour window and every other WhatsApp rule apply.
 */
export default function CaseWhatsApp({ caseId, scope }: { caseId: string; scope?: ApiWriteScope }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'sent' | 'failed' | 'unknown'; message: string } | null>(null);
  // A send whose outcome is unknown is retried with the same key, so it can never go out twice.
  const pending = useRef<{ key: string; text: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const next = await apiGet<Thread>('/communications/support-cases/' + encodeURIComponent(caseId) + '/whatsapp', scope);
      if (next?.caseId === caseId) { setThread(next); setFailed(false); }
    } catch { setFailed(true); }
  }, [caseId, scope]);
  useEffect(() => { void load(); }, [load]);

  if (failed && !thread) return <div className="panel"><p role="alert">Couldn’t load this case’s WhatsApp messages.</p><button type="button" className="button button-light" onClick={() => void load()}>Try again</button></div>;
  if (!thread) return <p className="muted" role="status">Loading WhatsApp messages…</p>;
  if (!thread.available || !thread.contact) return <p className="muted">No WhatsApp chat is linked to this customer, so you can’t reply on WhatsApp from this case. Once their chat in Messages is linked to them, it shows here.</p>;
  const windowOpen = Boolean(thread.windowEndsAt && Date.parse(thread.windowEndsAt) > Date.now());
  const closesIn = thread.windowEndsAt ? Math.max(0, Math.round((Date.parse(thread.windowEndsAt) - Date.now()) / 3600000)) : 0;

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (!body || !windowOpen || !thread.contact) return;
    setBusy(true); setResult(null);
    const key = pending.current && pending.current.text === body ? pending.current.key : crypto.randomUUID();
    pending.current = { key, text: body };
    try {
      const sent = await apiPost<{ message: { id: string; delivery_status: string } }>('/communications/whatsapp/send',
        { contactId: thread.contact.id, textBody: body, idempotencyKey: 'case:' + caseId + ':' + key }, scope);
      pending.current = null;
      setText('');
      try {
        await apiPost('/communications/support-cases/' + encodeURIComponent(caseId) + '/whatsapp-replies', { messageId: sent.message.id }, scope);
        setResult({ kind: 'sent', message: 'Sent from your WhatsApp number. It’s kept in this case.' });
      } catch {
        setResult({ kind: 'sent', message: 'Sent from your WhatsApp number. It shows below, but it couldn’t be added to the reply history.' });
      }
    } catch (sendError) {
      const notSent = sendError instanceof ApiRequestError && sendError.confirmedNotSent;
      if (notSent) pending.current = null;
      const reason = sendError instanceof Error ? sendError.message : 'The message was not sent.';
      setResult(notSent || !(sendError instanceof ApiRequestError) || sendError.status < 500
        ? { kind: 'failed', message: 'Not sent. ' + reason }
        : { kind: 'unknown', message: reason + ' Sending again uses the same message, so it can’t go out twice.' });
    } finally {
      setBusy(false);
      await load();
    }
  };

  return <div className="panel form-stack" aria-label="WhatsApp messages for this case">
    <h4>WhatsApp with {thread.contact.name ?? 'the customer'}</h4>
    <ol className="inbox-messages">{thread.messages.map((message) => <li key={message.id} className={message.direction === 'INBOUND' ? 'is-in' : 'is-out'}>
      {message.original && <small><b>Message that opened this case</b></small>}
      <p>{message.text ?? (message.location ? 'Sent a location' + (message.location.name || message.location.address ? ': ' + [message.location.name, message.location.address].filter(Boolean).join(', ') : '') : '(no text)')}</p>
      <small>{when(message.at)}{message.direction === 'OUTBOUND' ? ' · ' + (STATUS[message.status] ?? message.status) : ''}</small>
    </li>)}</ol>
    {thread.canReply && (windowOpen ? <form className="form-stack" onSubmit={(event) => void send(event)}>
      <label className="field-wrap"><span className="field-label">Reply on WhatsApp</span>
        <textarea className="field" rows={2} maxLength={4096} value={text} onChange={(event) => setText(event.target.value)} placeholder="This goes to the customer from your business’s WhatsApp number"/></label>
      <p className="muted">You can reply for {closesIn < 1 ? 'less than an hour' : closesIn + (closesIn === 1 ? ' more hour' : ' more hours')}, until 24 hours after their last message.</p>
      <div className="button-row"><button className="button button-dark" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send on WhatsApp'}</button></div>
    </form> : <p className="muted">WhatsApp lets you reply for 24 hours after the customer’s last message{thread.windowEndsAt && Date.parse(thread.windowEndsAt) - DAY_MS > 0 ? ' (theirs was ' + when(new Date(Date.parse(thread.windowEndsAt) - DAY_MS).toISOString()) + ')' : ''}. When they write again, you can reply here.</p>)}
    {result && <p role={result.kind === 'sent' ? 'status' : 'alert'}>{result.message}</p>}
  </div>;
}
