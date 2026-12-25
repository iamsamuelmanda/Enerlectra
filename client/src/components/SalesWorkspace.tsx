import SalesQuoteCustomerReview from './SalesQuoteCustomerReview';
import SalesQuoteInstallation from './SalesQuoteInstallation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { FileText, Printer, Receipt, Trash2 } from 'lucide-react';
import CasePaymentEvidence from './CasePaymentEvidence';
import QuoteStockHolds,{getQuoteStockAvailability,type QuoteStockLevel} from './QuoteStockHolds';
import InvoiceAfterSales from './InvoiceAfterSales';
import {
  acceptQuote, createInvoice, getInvoice, getQuote, getSalesSummary, getStockSummary, saveQuote, setQuoteStatus, voidInvoice,
  type CreditNote, type Invoice, type Quote, type StockLocation, type SalesLine, type SalesLineInput, type Site, type StockProduct,
} from '@/lib/operational-api';

// Quotes and invoices (migration 240). Totals are worked out by the server from the lines.
const quoteStatus: Record<string, string> = { DRAFT: 'Draft', SENT: 'Sent', ACCEPTED: 'Accepted', DECLINED: 'Declined', EXPIRED: 'Expired', CANCELLED: 'Cancelled' };
const paymentStatus: Record<string, string> = { UNPAID: 'Not paid yet', PART_PAID: 'Part paid', PAID: 'Paid', OVERDUE: 'Overdue', VOID: 'Void' };
const money = (value: number | string, currency = 'ZMW') => currency + ' ' + Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));
type DraftLine = { productId: string; description: string; quantity: string; unitPrice: string; taxRate: string };
const emptyLine = (): DraftLine => ({ productId: '', description: '', quantity: '1', unitPrice: '', taxRate: '16' });
export function draftTotals(lines: DraftLine[]) {
  let subtotal = 0, tax = 0;
  for (const line of lines) { const sub = Math.round(Number(line.quantity || 0) * Number(line.unitPrice || 0) * 100) / 100; subtotal += sub; tax += Math.round(sub * Number(line.taxRate || 0)) / 100; }
  return { subtotal, tax, total: subtotal + tax };
}

// A clean document the customer can receive, printed or saved as PDF from the browser.
function printDocument(kind: 'Quote' | 'Invoice', number: string, organizationName: string, customer: string, rows: SalesLine[], totals: { subtotal: number | string; tax: number | string; total: number | string }, currency: string, details: string[]) {
  const win = window.open('', '_blank', 'noopener=no,width=820,height=1000');
  if (!win) { toast.error('Allow pop-ups to print this ' + kind.toLowerCase()); return; }
  win.document.write(`<!doctype html><html><head><title>${escapeHtml(kind + ' ' + number)}</title><style>body{font:14px/1.5 system-ui,sans-serif;color:#111;margin:40px}h1{font-size:22px;margin:0}table{width:100%;border-collapse:collapse;margin:24px 0}th,td{text-align:left;padding:8px;border-bottom:1px solid #ddd}td.n,th.n{text-align:right}.t{margin-left:auto;width:280px}.t div{display:flex;justify-content:space-between;padding:4px 0}.b{font-weight:700;border-top:2px solid #111}</style></head><body>
<h1>${escapeHtml(organizationName)}</h1><p><strong>${escapeHtml(kind)} ${escapeHtml(number)}</strong><br>For ${escapeHtml(customer)}<br>${details.map(escapeHtml).join('<br>')}</p>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Unit price</th><th class="n">VAT</th><th class="n">Amount</th></tr></thead><tbody>
${rows.map(row => `<tr><td>${escapeHtml(row.description)}</td><td class="n">${escapeHtml(Number(row.quantity))}</td><td class="n">${escapeHtml(money(row.unit_price, currency))}</td><td class="n">${escapeHtml(Number(row.tax_rate))}%</td><td class="n">${escapeHtml(money(Number(row.line_subtotal) + Number(row.line_tax), currency))}</td></tr>`).join('')}
</tbody></table><div class="t"><div><span>Subtotal</span><span>${escapeHtml(money(totals.subtotal, currency))}</span></div><div><span>VAT</span><span>${escapeHtml(money(totals.tax, currency))}</span></div><div class="b"><span>Total</span><span>${escapeHtml(money(totals.total, currency))}</span></div></div>
<script>window.onload=()=>window.print()</script></body></html>`);
  win.document.close();
}

export default function SalesWorkspace({ permissions, organizationName, customers, sites }: { permissions: string[]; organizationName: string; customers: { id: string; name: string }[]; sites: Site[] }) {
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [outstanding, setOutstanding] = useState(0);
  const [canWrite, setCanWrite] = useState(false);
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [quoteStock,setQuoteStock]=useState<QuoteStockLevel[]>([]);
  const [stockCheckedAt, setStockCheckedAt] = useState<Date | null>(null);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockLocations, setStockLocations] = useState<StockLocation[]>([]);
  const [refundsDue, setRefundsDue] = useState<{id:string;credit_number:string;invoice_id:string;refund_due:number|string}[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<'quotes' | 'invoices'>('quotes');
  // Editor: a quote, or a counter-sale invoice
  const [editing, setEditing] = useState<{ kind: 'quote' | 'invoice'; id: string } | null>(null);
  const [customerId, setCustomerId] = useState(''); const [siteId, setSiteId] = useState(''); const [dateValue, setDateValue] = useState(''); const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([emptyLine()]);
  // Open document
  const [customerApproved,setCustomerApproved]=useState(false);
  const [openQuote, setOpenQuote] = useState<{ quote: Quote; lines: SalesLine[] } | null>(null);
  const [openInvoice, setOpenInvoice] = useState<{ invoice: Invoice; lines: SalesLine[]; creditNotes?: CreditNote[] } | null>(null);
  const [acceptedBy, setAcceptedBy] = useState(''); const [acceptanceReference, setAcceptanceReference] = useState(''); const [dueDate, setDueDate] = useState('');
  const [acceptRequest, setAcceptRequest] = useState(() => crypto.randomUUID()); const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try { const summary = await getSalesSummary(); setQuotes(summary.quotes); setInvoices(summary.invoices); setOutstanding(summary.outstanding); setRefundsDue(summary.refundsDue || []); setCanWrite(summary.canWrite && permissions.includes('sales.write')); }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'We couldn’t load quotes and invoices. Try again.'); }
    finally { setBusy(false); }
  }, [permissions]);
  const canReadStock=permissions.includes('stock.read');
  const reloadStock = useCallback(async () => {
    if (!canReadStock) return;
    setStockLoading(true);
    try {
      const result=await getStockSummary();
      const active=result.products.filter(product=>product.status==='ACTIVE');
      setProducts(active);setStockLocations(result.locations);
      const availability=await getQuoteStockAvailability(active.map(product=>product.id));
      setQuoteStock(availability.levels);setStockCheckedAt(new Date());
    } catch { setStockCheckedAt(null);setQuoteStock([]); }
    finally { setStockLoading(false); }
  },[canReadStock]);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void reloadStock(); },[reloadStock]);
  const customerName = (id: string) => customers.find(customer => customer.id === id)?.name || 'Customer';
  const startEditor = (kind: 'quote' | 'invoice', from?: { quote: Quote; lines: SalesLine[] }) => {
    setEditing({ kind, id: from?.quote.id ?? crypto.randomUUID() }); setOpenQuote(null); setOpenInvoice(null);
    setCustomerId(from?.quote.customer_id ?? ''); setSiteId(from?.quote.site_id ?? ''); setDateValue(from?.quote.valid_until ?? ''); setNotes(from?.quote.notes ?? '');
    setLines(from ? from.lines.map(line => ({ productId: line.product_id ?? '', description: line.description, quantity: String(Number(line.quantity)), unitPrice: String(Number(line.unit_price)), taxRate: String(Number(line.tax_rate)) })) : [emptyLine()]);
  };
  const setLine = (index: number, change: Partial<DraftLine>) => setLines(current => current.map((line, i) => {
    if (i !== index) return line;
    const next = { ...line, ...change };
    if (change.productId !== undefined) { const product = products.find(item => item.id === change.productId); if (product) { next.description = product.name; if (product.sale_price !== null) next.unitPrice = String(Number(product.sale_price)); } }
    return next;
  }));
  const lineInputs = (): SalesLineInput[] => lines.map(line => ({ ...(line.productId ? { productId: line.productId } : {}), description: line.description.trim(), quantity: Number(line.quantity), unitPrice: Number(line.unitPrice), taxRate: Number(line.taxRate || 0) }));
  const submitEditor = async (event: FormEvent) => {
    event.preventDefault(); if (!editing) return; setSaving(true);
    try {
      if (editing.kind === 'quote') {
        const result = await saveQuote({ id: editing.id, customerId, ...(siteId ? { siteId } : {}), ...(dateValue ? { validUntil: dateValue } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}), lines: lineInputs() });
        toast.success('Quote ' + result.quote.quote_number + ' saved.'); setEditing(null); await load(); await openQuoteDetail(result.quote.id);
      } else {
        const result = await createInvoice({ id: editing.id, customerId, ...(siteId ? { siteId } : {}), ...(dateValue ? { dueDate: dateValue } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}), lines: lineInputs() });
        toast.success('Invoice ' + result.invoice.invoice_number + ' raised. It is now in Collections.'); setEditing(null); await load(); await openInvoiceDetail(result.invoice.id);
      }
    } catch (saveError) { toast.error(saveError instanceof Error ? saveError.message : 'Could not save'); }
    finally { setSaving(false); }
  };
  const openQuoteDetail = async (id: string) => { try { setCustomerApproved(false);setOpenQuote(await getQuote(id)); setOpenInvoice(null); setEditing(null); setAcceptedBy(''); setAcceptanceReference(''); setDueDate(''); setReason(''); setAcceptRequest(crypto.randomUUID()); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not open this quote'); } };
  const openInvoiceDetail = async (id: string) => { try { setOpenInvoice(await getInvoice(id)); setOpenQuote(null); setEditing(null); setReason(''); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not open this invoice'); } };
  const act = async (work: () => Promise<unknown>, success: string, after: () => Promise<void>) => {
    setSaving(true);
    try { await work(); toast.success(success); await load(); await after(); }
    catch (actError) { toast.error(actError instanceof Error ? actError.message : 'Could not save'); }
    finally { setSaving(false); }
  };
  const totals = draftTotals(lines);

  return <div className="form-stack" data-sales-workspace>
    {error && <div className="notice" role="alert"><p>{error}</p><button className="button button-light" type="button" onClick={() => void load()}>Try again</button></div>}
    <div className="button-row">
      <button className={'button ' + (view === 'quotes' ? 'button-dark' : 'button-light')} type="button" onClick={() => setView('quotes')}>Quotes ({quotes.length})</button>
      <button className={'button ' + (view === 'invoices' ? 'button-dark' : 'button-light')} type="button" onClick={() => setView('invoices')}>Invoices ({invoices.length})</button>
      {canWrite && <><button className="button button-light" type="button" onClick={() => startEditor('quote')}><FileText size={15}/> New quote</button><button className="button button-light" type="button" onClick={() => startEditor('invoice')}><Receipt size={15}/> Counter sale invoice</button></>}
    </div>
    <p className="muted">{money(outstanding)} still to collect across open invoices.{refundsDue.length ? ' ' + refundsDue.length + (refundsDue.length === 1 ? ' refund is' : ' refunds are') + ' due to customers: ' + refundsDue.map(item => item.credit_number).join(', ') + '.' : ''}</p>

    {editing && <section className="native-capability-section"><header><div><div className="eyebrow">{editing.kind === 'quote' ? 'QUOTE' : 'COUNTER SALE'}</div><h2>{editing.kind === 'quote' ? 'Write a quote' : 'Raise an invoice'}</h2></div><button className="button button-light" type="button" onClick={() => setEditing(null)}>Cancel</button></header>
      <form className="panel form-stack" onSubmit={submitEditor}>
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">Customer *</span><select className="field" required value={customerId} onChange={event => { setCustomerId(event.target.value); setSiteId(''); }}><option value="">Choose a customer</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Site</span><select className="field" value={siteId} onChange={event => setSiteId(event.target.value)}><option value="">No site</option>{sites.filter(site => !customerId || !site.customer_id || site.customer_id === customerId).map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
        </div>
        <label className="field-wrap"><span className="field-label">{editing.kind === 'quote' ? 'Valid until' : 'Due date (default: 14 days)'}</span><input className="field" type="date" value={dateValue} onChange={event => setDateValue(event.target.value)}/></label>
        {editing.kind==='quote' && <div className="button-row">
          <p className="muted">Saving a quote does not reserve stock. Check with the stock team before committing to a delivery date.</p>
          {permissions.includes('stock.read') && <button type="button" className="button button-light" disabled={stockLoading} onClick={()=>void reloadStock()}>{stockLoading?'Checking stock…':'Refresh stock'}</button>}
        </div>}
        <div className="form-stack" role="group" aria-label="Lines">
          {lines.map((line, index) => {
            const product=products.find(item=>item.id===line.productId);
            const quantity=lines.filter(item=>item.productId===line.productId).reduce((sum,item)=>sum+Number(item.quantity||0),0);
            const availability=quoteStock.filter(level=>level.product_id===line.productId);
            const known=!!product&&availability.length>0&&!!stockCheckedAt;
            const available=availability.reduce((sum,level)=>sum+Number(level.available),0);
            const reserved=availability.reduce((sum,level)=>sum+Number(level.reserved),0);
            const onHand=availability.reduce((sum,level)=>sum+Number(level.on_hand),0);
            const old=!!stockCheckedAt&&Date.now()-stockCheckedAt.getTime()>10*60*1000;
            return <div key={index} className="panel form-stack">
            {products.length > 0 && <label className="field-wrap"><span className="field-label">Product</span><select className="field" aria-label="Product" value={line.productId} onChange={event => setLine(index, { productId: event.target.value })}><option value="">Not from stock</option>{products.map(product => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select></label>}
            {editing.kind==='quote' && line.productId && <div role="status">
              {known && product ? <>
                <p>{onHand} {product.unit} on hand · {reserved} held · {available} available · read {stockCheckedAt?.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}</p>
                {old ? <p>Stock reading is stale. Refresh before promising delivery.</p> :
                  onHand===0 ? <p>Out of stock in the ledger.</p> :
                    quantity>available ? <p>The quote needs {quantity}; only {available} are available to reserve.</p> :
                      product.low ? <p>Stock is low. Confirm what’s available before promising delivery.</p> : null}
              </> : <p>Stock is unknown. Check the stock register before promising delivery.</p>}
              <p className="muted">The quantity shown is not reserved by saving this quote.</p>
            </div>}
            <label className="field-wrap"><span className="field-label">Description *</span><input className="field" required value={line.description} onChange={event => setLine(index, { description: event.target.value })} placeholder="e.g. 5 kW hybrid inverter, or installation labour"/></label>
            <div className="two-fields">
              <label className="field-wrap"><span className="field-label">Quantity *</span><input className="field" type="number" min="0" step="any" required value={line.quantity} onChange={event => setLine(index, { quantity: event.target.value })}/></label>
              <label className="field-wrap"><span className="field-label">Unit price *</span><input className="field" type="number" min="0" step="0.01" required value={line.unitPrice} onChange={event => setLine(index, { unitPrice: event.target.value })}/></label>
            </div>
            <div className="button-row"><label className="field-wrap"><span className="field-label">VAT %</span><input className="field" type="number" min="0" max="100" step="any" value={line.taxRate} onChange={event => setLine(index, { taxRate: event.target.value })}/></label>
              {lines.length > 1 && <button className="button button-light" type="button" aria-label={'Remove line ' + (index + 1)} onClick={() => setLines(current => current.filter((_, i) => i !== index))}><Trash2 size={15}/> Remove</button>}</div>
          </div>;})}
          <button className="button button-light" type="button" onClick={() => setLines(current => [...current, emptyLine()])}>Add a line</button>
        </div>
        <label className="field-wrap"><span className="field-label">Notes for the customer</span><textarea className="field" rows={2} value={notes} onChange={event => setNotes(event.target.value)}/></label>
        <p><strong>Total {money(totals.total)}</strong> <span className="muted">({money(totals.subtotal)} + VAT {money(totals.tax)})</span></p>
        <button className="button button-dark" disabled={saving}>{editing.kind === 'quote' ? 'Save quote' : 'Raise invoice'}</button>
      </form></section>}

    {openQuote && <section className="native-capability-section" aria-live="polite"><header><div><div className="eyebrow">QUOTE {openQuote.quote.quote_number} · {quoteStatus[openQuote.quote.status]}</div><h2>{customerName(openQuote.quote.customer_id)}</h2></div><button className="button button-light" type="button" onClick={() => setOpenQuote(null)}>Close</button></header>
      <div className="native-record-list">{openQuote.lines.map(line => <article key={line.line_number}><div className="native-record-copy"><b>{line.description}</b><small>{Number(line.quantity)} × {money(line.unit_price, openQuote.quote.currency)} · VAT {Number(line.tax_rate)}% · {money(Number(line.line_subtotal) + Number(line.line_tax), openQuote.quote.currency)}</small></div></article>)}</div>
      <p><strong>Total {money(openQuote.quote.total, openQuote.quote.currency)}</strong> <span className="muted">({money(openQuote.quote.subtotal, openQuote.quote.currency)} + VAT {money(openQuote.quote.tax_total, openQuote.quote.currency)}){openQuote.quote.valid_until ? ' · valid until ' + new Date(openQuote.quote.valid_until).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''}</span></p>
      {openQuote.quote.accepted_by_name && <p className="muted">Accepted by {openQuote.quote.accepted_by_name}{openQuote.quote.acceptance_reference ? ' · ' + openQuote.quote.acceptance_reference : ''}</p>}
      <div className="button-row">
        <button className="button button-light" type="button" onClick={() => printDocument('Quote', openQuote.quote.quote_number, organizationName, customerName(openQuote.quote.customer_id), openQuote.lines, { subtotal: openQuote.quote.subtotal, tax: openQuote.quote.tax_total, total: openQuote.quote.total }, openQuote.quote.currency, openQuote.quote.valid_until ? ['Valid until ' + new Date(openQuote.quote.valid_until).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})] : [])}><Printer size={15}/> Print or save as PDF</button>
        {canWrite && openQuote.quote.status === 'DRAFT' && <><button className="button button-light" type="button" onClick={() => startEditor('quote', openQuote)}>Edit</button><button className="button button-dark" type="button" disabled={saving} onClick={() => void act(() => setQuoteStatus(openQuote.quote.id, { status: 'SENT' }), 'Marked as sent.', () => openQuoteDetail(openQuote.quote.id))}>Mark as sent</button></>}
        {canWrite && openQuote.quote.status === 'SENT' && <button className="button button-light" type="button" disabled={saving} onClick={() => void act(() => setQuoteStatus(openQuote.quote.id, { status: 'DRAFT' }), 'Back to draft.', () => openQuoteDetail(openQuote.quote.id))}>Back to draft</button>}
      </div>
      {['SENT','ACCEPTED'].includes(openQuote.quote.status)&&<SalesQuoteCustomerReview key={openQuote.quote.id} quote={openQuote.quote}
        canWrite={canWrite} onApproval={setCustomerApproved} onInvoice={invoice=>{void openInvoiceDetail(invoice.id);setView('invoices');void load();}}/>}
      {openQuote.quote.status==='ACCEPTED'&&<SalesQuoteInstallation key={openQuote.quote.id+':installation'} quote={openQuote.quote}
        lines={openQuote.lines} sites={sites} canWrite={canWrite}/>}
      {canWrite && !customerApproved && ['DRAFT', 'SENT'].includes(openQuote.quote.status) && <div className="two-fields">
        <form className="panel form-stack" onSubmit={event => { event.preventDefault(); void act(() => acceptQuote(openQuote.quote.id, { invoiceId: acceptRequest, acceptedByName: acceptedBy, ...(acceptanceReference.trim() ? { acceptanceReference: acceptanceReference.trim() } : {}), ...(dueDate ? { dueDate } : {}) }), 'Quote accepted. The invoice is raised and in Collections.', async () => { setOpenQuote(null); setView('invoices'); }); }}>
          <h3>Customer accepted</h3>
          <label className="field-wrap"><span className="field-label">Who accepted *</span><input className="field" required value={acceptedBy} onChange={event => setAcceptedBy(event.target.value)} placeholder="e.g. Mr Banda, farm manager"/></label>
          <label className="field-wrap"><span className="field-label">How (optional)</span><input className="field" value={acceptanceReference} onChange={event => setAcceptanceReference(event.target.value)} placeholder="e.g. Signed copy, WhatsApp message"/></label>
          <label className="field-wrap"><span className="field-label">Invoice due (default: 14 days)</span><input className="field" type="date" value={dueDate} onChange={event => setDueDate(event.target.value)}/></label>
          <button className="button button-dark" disabled={saving}>Accept and raise invoice</button>
        </form>
        <form className="panel form-stack" onSubmit={event => { event.preventDefault(); const status = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') || 'DECLINED'; void act(() => setQuoteStatus(openQuote.quote.id, { status: status as 'DECLINED' | 'CANCELLED', reason }), status === 'CANCELLED' ? 'Quote cancelled.' : 'Quote declined.', () => openQuoteDetail(openQuote.quote.id)); }}>
          <h3>Not going ahead</h3>
          <label className="field-wrap"><span className="field-label">Reason</span><input className="field" value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Chose a smaller system"/></label>
          <div className="button-row">{openQuote.quote.status === 'SENT' && <button className="button button-light" value="DECLINED" disabled={saving}>Customer declined</button>}<button className="button button-light" value="CANCELLED" disabled={saving}>Cancel quote</button></div>
        </form>
      </div>}
    </section>}

    {openQuote && permissions.includes('stock.read') && <QuoteStockHolds key={openQuote.quote.id} quoteId={openQuote.quote.id} status={openQuote.quote.status} lines={openQuote.lines} locations={stockLocations} onChange={reloadStock}/>}

    {openInvoice && <section className="native-capability-section" aria-live="polite"><header><div><div className="eyebrow">INVOICE {openInvoice.invoice.invoice_number} · {paymentStatus[openInvoice.invoice.paymentStatus]}</div><h2>{customerName(openInvoice.invoice.customer_id)}</h2></div><button className="button button-light" type="button" onClick={() => setOpenInvoice(null)}>Close</button></header>
      <div className="native-record-list">{openInvoice.lines.map(line => <article key={line.line_number}><div className="native-record-copy"><b>{line.description}</b><small>{Number(line.quantity)} × {money(line.unit_price, openInvoice.invoice.currency)} · VAT {Number(line.tax_rate)}% · {money(Number(line.line_subtotal) + Number(line.line_tax), openInvoice.invoice.currency)}</small></div></article>)}</div>
      <p><strong>Total {money(openInvoice.invoice.total, openInvoice.invoice.currency)}</strong> · paid {money(openInvoice.invoice.paid, openInvoice.invoice.currency)} · {money(openInvoice.invoice.outstanding, openInvoice.invoice.currency)} to collect · due {new Date(openInvoice.invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</p>
      {openInvoice.invoice.void_reason && <p className="muted">Voided: {openInvoice.invoice.void_reason}</p>}
      <p className="muted">Receipts and payment follow-up for this invoice are in Collections.</p>
      <CasePaymentEvidence key={openInvoice.invoice.id} caseId={openInvoice.invoice.id} source="invoice"/>
      <InvoiceAfterSales invoice={openInvoice.invoice} lines={openInvoice.lines} creditNotes={openInvoice.creditNotes || []} products={products} locations={stockLocations} sites={sites} permissions={permissions} onChanged={async () => { await load(); await openInvoiceDetail(openInvoice.invoice.id); }}/>
      <div className="button-row"><button className="button button-light" type="button" onClick={() => printDocument('Invoice', openInvoice.invoice.invoice_number, organizationName, customerName(openInvoice.invoice.customer_id), openInvoice.lines, { subtotal: openInvoice.invoice.subtotal, tax: openInvoice.invoice.tax_total, total: openInvoice.invoice.total }, openInvoice.invoice.currency, ['Issued ' + new Date(openInvoice.invoice.issue_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}), 'Due ' + new Date(openInvoice.invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})])}><Printer size={15}/> Print or save as PDF</button></div>
      {canWrite && openInvoice.invoice.status === 'ISSUED' && Number(openInvoice.invoice.paid) === 0 && <details><summary>Void this invoice</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); void act(() => voidInvoice(openInvoice.invoice.id, { reason }), 'Invoice voided.', () => openInvoiceDetail(openInvoice.invoice.id)); }}>
        <label className="field-wrap"><span className="field-label">Reason *</span><input className="field" required value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Raised for the wrong customer"/></label>
        <button className="button button-dark" disabled={saving}>Void invoice</button>
      </form></details>}
    </section>}

    {view === 'quotes' ? <section className="native-capability-section"><header><div><div className="eyebrow">QUOTES</div><h2>Quotes</h2></div></header>
      {busy && quotes.length === 0 ? <p className="muted" role="status">Loading quotes…</p> : quotes.length === 0 ? <p className="muted">No quotes yet.</p>
        : <div className="native-record-list">{quotes.map(quote => <article key={quote.id}><FileText size={18}/><div className="native-record-copy"><b>{quote.quote_number} · {quote.customerName || customerName(quote.customer_id)}</b><small>{quoteStatus[quote.status]} · {money(quote.total, quote.currency)} · updated {new Date(quote.updated_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</small></div><button className="button button-light" type="button" onClick={() => void openQuoteDetail(quote.id)}>Open</button></article>)}</div>}
    </section>
    : <section className="native-capability-section"><header><div><div className="eyebrow">INVOICES</div><h2>Invoices</h2></div></header>
      {busy && invoices.length === 0 ? <p className="muted" role="status">Loading invoices…</p> : invoices.length === 0 ? <p className="muted">No invoices yet. Accept a quote or raise a counter sale invoice.</p>
        : <div className="native-record-list">{invoices.map(invoice => <article key={invoice.id}><Receipt size={18}/><div className="native-record-copy"><b>{invoice.invoice_number} · {invoice.customerName || customerName(invoice.customer_id)}</b><small>{paymentStatus[invoice.paymentStatus]} · {money(invoice.total, invoice.currency)}{invoice.outstanding > 0 ? ' · ' + money(invoice.outstanding, invoice.currency) + ' to collect' : ''} · due {new Date(invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</small></div><button className="button button-light" type="button" onClick={() => void openInvoiceDetail(invoice.id)}>Open</button></article>)}</div>}
    </section>}
  </div>;
}
