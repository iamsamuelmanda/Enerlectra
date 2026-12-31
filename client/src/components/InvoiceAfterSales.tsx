import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { createCreditNote, deliverInvoice, recordCreditRefund, type CreditNote, type Invoice, type SalesLine, type Site, type StockLocation, type StockProduct } from '@/lib/operational-api';

// After the invoice: deliver the goods out of stock, take returns, raise credit notes and record refunds (migration 242).
const serialsOf = (text: string) => text.split(/[\n,;]/).map(item => item.trim()).filter(Boolean);
const money = (value: number | string, currency: string) => currency + ' ' + Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default function InvoiceAfterSales({ invoice, lines, creditNotes, products, locations, sites, permissions, onChanged, startDelivery = false, locked = false }: {
  invoice: Invoice; lines: SalesLine[]; creditNotes: CreditNote[]; products: StockProduct[]; locations: StockLocation[]; sites: Site[]; permissions: string[]; onChanged: () => Promise<void> | void; startDelivery?: boolean; locked?: boolean;
}) {
  const canSell = permissions.includes('sales.write'), canStock = permissions.includes('stock.write') && products.length > 0;
  const tracks = (line: SalesLine) => Boolean(products.find(product => product.id === line.product_id)?.tracks_serials);
  const stockLines = lines.filter(line => line.product_id);
  const toDeliver = stockLines.filter(line => Number(line.quantity) - Number(line.quantity_delivered ?? 0) - Number(line.quantity_credited ?? 0) > 0);
  const activeLocations = locations.filter(location => location.status === 'ACTIVE');
  const [busy, setBusy] = useState(false);
  const [deliveryLocation, setDeliveryLocation] = useState(''); const [installSite, setInstallSite] = useState(invoice.site_id ?? '');
  const [deliverQty, setDeliverQty] = useState<Record<number, string>>({}); const [deliverSerials, setDeliverSerials] = useState<Record<number, string>>({});
  const [deliveryRequest, setDeliveryRequest] = useState(() => crypto.randomUUID());
  const [creditQty, setCreditQty] = useState<Record<number, string>>({}); const [creditSerials, setCreditSerials] = useState<Record<number, string>>({});
  const [reason, setReason] = useState(''); const [restock, setRestock] = useState(''); const [condition, setCondition] = useState<'GOOD' | 'FAULTY'>('GOOD');
  const [creditRequest, setCreditRequest] = useState(() => crypto.randomUUID());
  const [refundReference, setRefundReference] = useState<Record<string, string>>({});
  const run = async (work: () => Promise<unknown>, success: string, after: () => void) => {
    setBusy(true);
    try { await work(); toast.success(success); after(); await onChanged(); }
    catch (runError) { toast.error(runError instanceof Error ? runError.message : 'Could not save'); }
    finally { setBusy(false); }
  };
  // Opened from "goods to hand over": everything the records already know is filled in to check.
  const deliverForm = useRef<HTMLDetailsElement>(null), prepared = useRef(false);
  const ready = startDelivery && invoice.status === 'ISSUED' && canStock && toDeliver.length > 0;
  useEffect(() => {
    if (!ready || prepared.current) return;
    prepared.current = true;
    setDeliverQty(Object.fromEntries(toDeliver.filter(line => !tracks(line)).map(line => [line.line_number, String(Number((Number(line.quantity) - Number(line.quantity_delivered ?? 0) - Number(line.quantity_credited ?? 0)).toFixed(3)))])));
    const holds = activeLocations.filter(location => toDeliver.every(line => Number(products.find(product => product.id === line.product_id)?.levels.find(level => level.locationId === location.id)?.quantity ?? 0) > 0));
    if (holds.length === 1) setDeliveryLocation(holds[0].id);
    if (deliverForm.current) { deliverForm.current.open = true; deliverForm.current.scrollIntoView({ block: 'center' }); }
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  if (invoice.status !== 'ISSUED') return null;

  return <div className="form-stack" data-invoice-after-sales>
    {stockLines.length > 0 && <p className="muted">Delivered: {stockLines.map(line => line.description + ' ' + Number(line.quantity_delivered ?? 0) + '/' + Number(line.quantity)).join(' · ')}</p>}
    {canStock && toDeliver.length > 0 && <details ref={deliverForm}><summary>Deliver goods out of stock</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); void run(() => deliverInvoice(invoice.id, { id: deliveryRequest, locationId: deliveryLocation,
      ...(installSite ? { installAtSiteId: installSite } : {}),
      lines: toDeliver.filter(line => tracks(line) ? serialsOf(deliverSerials[line.line_number] || '').length : Number(deliverQty[line.line_number] || 0) > 0).map(line => tracks(line)
        ? { lineNumber: line.line_number, quantity: serialsOf(deliverSerials[line.line_number]).length, serialNumbers: serialsOf(deliverSerials[line.line_number]) }
        : { lineNumber: line.line_number, quantity: Number(deliverQty[line.line_number]) }) }),
      'Goods delivered and taken out of stock.', () => { setDeliveryRequest(crypto.randomUUID()); setDeliverQty({}); setDeliverSerials({}); }); }}>
      <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Goods leave from *</span><select className="field" required value={deliveryLocation} onChange={event => setDeliveryLocation(event.target.value)}><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
        {toDeliver.some(tracks) && <label className="field-wrap"><span className="field-label">Installed at (registers serial-numbered units as equipment)</span><select className="field" value={installSite} onChange={event => setInstallSite(event.target.value)}><option value="">Not installed by us</option>{sites.filter(site => !site.customer_id || site.customer_id === invoice.customer_id).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>}
      </div>
      {toDeliver.map(line => { const left = Number((Number(line.quantity) - Number(line.quantity_delivered ?? 0) - Number(line.quantity_credited ?? 0)).toFixed(3));
        return <label key={line.line_number} className="field-wrap"><span className="field-label">{line.description} · {left} to deliver{tracks(line) ? ' · serial numbers, one per line' : ''}</span>
          {tracks(line) ? <textarea className="field" rows={2} value={deliverSerials[line.line_number] || ''} onChange={event => setDeliverSerials(current => ({ ...current, [line.line_number]: event.target.value }))}/>
            : <input className="field" type="number" min="0" max={left} step="any" value={deliverQty[line.line_number] ?? ''} placeholder={String(left)} onChange={event => setDeliverQty(current => ({ ...current, [line.line_number]: event.target.value }))}/>}</label>; })}
      <button className="button button-dark" disabled={busy}>Deliver</button>
    </form></details>}

    {canSell && !locked && <details><summary>Customer return or credit</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); void run(() => createCreditNote(invoice.id, { id: creditRequest, reason,
      ...(restock ? { restockLocationId: restock, condition } : {}),
      lines: lines.filter(line => Number(creditQty[line.line_number] || 0) > 0).map(line => ({ lineNumber: line.line_number, quantity: Number(creditQty[line.line_number]),
        ...(restock && tracks(line) ? { serialNumbers: serialsOf(creditSerials[line.line_number] || '') } : {}) })) }),
      'Credit note raised. What the customer owes has been reduced.', () => { setCreditRequest(crypto.randomUUID()); setCreditQty({}); setCreditSerials({}); setReason(''); }); }}>
      <p className="muted">A credit note first reduces what the customer still owes; anything they already paid beyond that is recorded as a refund due. Returned goods can go back into stock as usable or faulty.</p>
      {lines.map(line => { const left = Number(line.quantity) - Number(line.quantity_credited ?? 0);
        return left > 0 && <div key={line.line_number} className="two-fields">
          <label className="field-wrap"><span className="field-label">{line.description} · up to {left}</span><input className="field" type="number" min="0" max={left} step="any" value={creditQty[line.line_number] ?? ''} onChange={event => setCreditQty(current => ({ ...current, [line.line_number]: event.target.value }))}/></label>
          {restock && tracks(line) && <label className="field-wrap"><span className="field-label">Serial numbers returned</span><textarea className="field" rows={2} value={creditSerials[line.line_number] || ''} onChange={event => setCreditSerials(current => ({ ...current, [line.line_number]: event.target.value }))}/></label>}
        </div>; })}
      <label className="field-wrap"><span className="field-label">Reason *</span><input className="field" required minLength={3} value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Two panels returned unused"/></label>
      {canStock && stockLines.length > 0 && <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Goods come back into</span><select className="field" value={restock} onChange={event => setRestock(event.target.value)}><option value="">Nothing comes back</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
        {restock && <label className="field-wrap"><span className="field-label">Condition</span><select className="field" value={condition} onChange={event => setCondition(event.target.value as 'GOOD' | 'FAULTY')}><option value="GOOD">Good, back into usable stock</option><option value="FAULTY">Faulty, keep apart</option></select></label>}
      </div>}
      <button className="button button-dark" disabled={busy || !lines.some(line => Number(creditQty[line.line_number] || 0) > 0)}>Raise credit note</button>
    </form></details>}

    {creditNotes.length > 0 && <div className="native-record-list">{creditNotes.map(note => <article key={note.id} style={{ flexWrap: 'wrap' }}><div className="native-record-copy" style={{ flex: '1 1 220px', minWidth: 0 }}>
      <b>{note.credit_number} · {money(note.total, invoice.currency)}</b>
      <small>{note.reason} · reduced the balance by {money(note.reduced_balance, invoice.currency)}{Number(note.refund_due) > 0 ? ' · refund ' + money(note.refund_due, invoice.currency) + (note.refund_status === 'PAID' ? ' paid (' + note.refund_reference + ')' : ' due') : ''}</small></div>
      {canSell && note.refund_status === 'DUE' && <div className="button-row"><input className="field" aria-label={'Refund reference for ' + note.credit_number} placeholder="Refund payment reference" value={refundReference[note.id] || ''} onChange={event => setRefundReference(current => ({ ...current, [note.id]: event.target.value }))}/>
        <button className="button button-light" type="button" disabled={busy || !(refundReference[note.id] || '').trim()} onClick={() => void run(() => recordCreditRefund(note.id, { reference: refundReference[note.id].trim() }), 'Refund recorded.', () => undefined)}>Refund paid</button></div>}
    </article>)}</div>}
  </div>;
}
