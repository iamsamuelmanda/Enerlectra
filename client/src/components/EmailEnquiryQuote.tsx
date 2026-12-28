import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileText } from 'lucide-react';
import { apiPost, type ApiWriteScope } from '@/lib/api';
import ResourcePicker from './ResourcePicker';

type Contact = { id: string; customer_id?: string | null; prospect_party_id?: string | null; verification_status: string };

/**
 * Turn the email being read into a quote. A known customer or prospect goes straight to the quote.
 * For someone new, staff say who they are first, so an existing customer never gets a second record.
 */
export default function EmailEnquiryQuote({ messageId, contact, senderName, permissions, scope }: {
  messageId: string; contact: Contact | null; senderName: string; permissions: string[]; scope: ApiWriteScope;
}) {
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const [name, setName] = useState(senderName);
  const [customerId, setCustomerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const can = (permission: string) => permissions.includes(permission);
  if (!contact || !can('sales.write')) return null;
  const openQuote = (who: { customerId: string } | { prospectId: string }) =>
    navigate('/workspace/capabilities/SALES?' + new URLSearchParams({ start: '1', ...who, enquiryId: messageId }));
  const customer = contact.verification_status === 'VERIFIED' ? contact.customer_id : null;
  const canLink = can('customer.write') && can('customer.read');
  const canAdd = can('relationship.write') && can('relationship.read');
  const unknown = !contact.customer_id && ['UNMATCHED', 'PENDING'].includes(contact.verification_status);
  const start = customer ? () => openQuote({ customerId: customer })
    : unknown && contact.prospect_party_id && can('relationship.read') ? () => openQuote({ prospectId: contact.prospect_party_id! })
    : unknown && !contact.prospect_party_id && (canLink || canAdd) ? () => setAsking(true) : null;
  if (!start) return null;
  const save = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work(); } catch (failure) { setError(failure instanceof Error ? failure.message : 'That did not work. Try again.'); setBusy(false); }
  };
  const path = '/communications/contacts/' + encodeURIComponent(contact.id);
  const addNew = (event: FormEvent) => { event.preventDefault(); void save(async () => {
    const result = await apiPost<{ partyId: string }>(path + '/prospect', { name: name.trim() }, scope);
    openQuote({ prospectId: result.partyId });
  }); };
  if (!asking) return <div><button type="button" className="button button-dark" onClick={start}><FileText size={16} aria-hidden="true" /> Prepare quote</button></div>;
  return <div className="panel form-stack" role="group" aria-label="Who is this quote for?">
    <strong>Who is this quote for?</strong>
    {canAdd && <form className="form-stack" onSubmit={addNew}>
      <label className="field-wrap"><span className="field-label">Someone new</span><input className="field" required maxLength={200} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      <div className="button-row"><button className="button button-dark" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save and prepare quote'}</button></div>
    </form>}
    {canLink && <>
      {canAdd && <p className="m-0">Already a customer?</p>}
      <ResourcePicker kind="customer" label="Customer" value={customerId} initial={[]} canSearch onChange={setCustomerId} />
      {customerId && <div className="button-row"><button type="button" className="button button-dark" disabled={busy} onClick={() => void save(async () => {
        await apiPost(path + '/link', { customerId }, scope);
        openQuote({ customerId });
      })}>Use this customer</button></div>}
    </>}
    <div className="button-row"><button type="button" className="button button-light" disabled={busy} onClick={() => setAsking(false)}>Cancel</button></div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
