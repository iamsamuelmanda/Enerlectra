import SalesQuoteCustomerReview from './SalesQuoteCustomerReview';
import SalesQuoteInstallation from './SalesQuoteInstallation';
import ResourcePicker from './ResourcePicker';
import QuoteConversation from './QuoteConversation';
import CustomerConversation from './CustomerConversation';
import SalesProjectFundingEvidence from './SalesProjectFundingEvidence';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getActiveOrganizationId } from '@/lib/api';
import { Copy, FileText, Printer, Receipt, Trash2, X } from 'lucide-react';
import AskForPayment from './AskForPayment';
import CasePaymentEvidence from './CasePaymentEvidence';
import EllieInlineHelper from './EllieInlineHelper';
import QuoteStockHolds,{getQuoteStockAvailability,type QuoteStockLevel} from './QuoteStockHolds';
import InvoiceAfterSales from './InvoiceAfterSales';
import InvoiceTax, { TaxReceiptBlock } from './InvoiceTax';
import {
  acceptQuote, createInvoice, getInvoice, getParty, getQuote, getQuoteEnquiry, getSalesSummary, getStockSummary, listSites, saveQuote, setQuoteStatus, voidInvoice,
  type TaxInvoiceView, type TaxReceipt, type CreditNote, type Customer, type Invoice, type Quote, type QuoteEnquiry, type StockLocation, type SalesLine, type SalesLineInput, type Site, type StockProduct, type VatCategory, type VatToday,
} from '@/lib/operational-api';

// Quotes and invoices (migration 240). Totals are worked out by the server from the lines.
const quoteStatus: Record<string, string> = { DRAFT: 'Draft', SENT: 'Sent', ACCEPTED: 'Accepted', DECLINED: 'Declined', EXPIRED: 'Expired', CANCELLED: 'Cancelled' };
const paymentStatus: Record<string, string> = { UNPAID: 'Not paid yet', PART_PAID: 'Part paid', PAID: 'Paid', OVERDUE: 'Overdue', CREDITED: 'Credited', VOID: 'Void' };
const money = (value: number | string, currency = 'ZMW') => currency + ' ' + Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
type DraftLine = { productId: string; description: string; quantity: string; unitPrice: string; taxRate: string; vat: VatChoice };
/** ZRA's three VAT types, a business that charges none because it is not registered, or a rate typed in by hand. */
type VatChoice = VatCategory | 'NONE' | 'OTHER';
const emptyLine = (vat: VatToday | null, choice: VatChoice = 'A'): DraftLine => ({ productId: '', description: '', quantity: '1', unitPrice: '', ...(vat ? { vat: choice, taxRate: choice === 'A' ? String(vat.standard) : '0' } : { vat: 'OTHER' as const, taxRate: '' }) });
/** A saved line keeps its VAT type, at the rate of today. */
const savedVat = (line: SalesLine, vat: VatToday | null): Pick<DraftLine, 'vat' | 'taxRate'> => {
  const rate = Number(line.tax_rate);
  if (vat && line.vat_category) return { vat: line.vat_category, taxRate: line.vat_category === 'A' ? String(vat.standard) : '0' };
  return rate === 0 ? { vat: 'NONE', taxRate: '0' } : { vat: 'OTHER', taxRate: String(rate) };
};
const vatName = (line: SalesLine) => line.vat_category === 'C3' ? 'Zero-rated' : line.vat_category === 'D' ? 'Exempt' : Number(line.tax_rate) + '%';
export function draftTotals(lines: DraftLine[]) {
  let subtotal = 0, tax = 0;
  for (const line of lines) { const sub = Math.round(Number(line.quantity || 0) * Number(line.unitPrice || 0) * 100) / 100; subtotal += sub; tax += Math.round(sub * Number(line.taxRate || 0)) / 100; }
  return { subtotal, tax, total: subtotal + tax };
}

type PreviewDoc = {
  kind: 'Quote' | 'Invoice';
  number: string;
  organizationName: string;
  customer: string;
  rows: SalesLine[];
  totals: { subtotal: number | string; tax: number | string; total: number | string };
  currency: string;
  details: string[];
  /** What ZRA gave back. Without it the document is an ordinary invoice, never a tax invoice. */
  tax?: { receipt: TaxReceipt; sellerTpin: string | null } | null;
};

function formatPreviewSummary(doc: PreviewDoc) {
  return [
    `${doc.organizationName} — ${doc.kind} ${doc.number}`,
    `For: ${doc.customer}`,
    ...doc.details,
    '',
    ...doc.rows.map(row => `${row.description}: ${Number(row.quantity)} × ${money(row.unit_price, doc.currency)} (${Number(row.tax_rate) > 0 ? '+' + vatName(row) + ' VAT' : row.vat_category ? vatName(row) : 'no VAT'}) = ${money(Number(row.line_subtotal) + Number(row.line_tax), doc.currency)}`),
    '',
    `Subtotal: ${money(doc.totals.subtotal, doc.currency)}`,
    `VAT: ${money(doc.totals.tax, doc.currency)}`,
    `Total: ${money(doc.totals.total, doc.currency)}`,
  ].join('\n');
}

export default function SalesWorkspace({ permissions, organizationName, customers, sites, collectionsOn = false }: { permissions: string[]; organizationName: string; collectionsOn?: boolean; customers: Customer[]; sites: Site[] }) {
  const canReceivePayments = collectionsOn && permissions.includes('payments.manage');
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [outstanding, setOutstanding] = useState(0);
  const [canWrite, setCanWrite] = useState(false);
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [taxOpen, setTaxOpen] = useState('');
  const [taxView, setTaxView] = useState<{ invoiceId: string; view: TaxInvoiceView } | null>(null);
  const showTax = useCallback((invoiceId: string, next: TaxInvoiceView) => setTaxView({ invoiceId, view: next }), []);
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
  const [prospectRecipient,setProspectRecipient]=useState<{id:string;name:string}|null>(null);
  const [preparingProspect,setPreparingProspect]=useState(false);
  const [enquiry,setEnquiry]=useState<QuoteEnquiry|null>(null);
  const [customerId, setCustomerId] = useState(''); const [siteId, setSiteId] = useState('');
  const [exactSite,setExactSite]=useState<Site|null>(null);
  const [focusInstallation,setFocusInstallation]=useState(false); const [dateValue, setDateValue] = useState(''); const [notes, setNotes] = useState('');
  const [vat, setVat] = useState<VatToday | null>(null);
  // Read when a form opens. A refreshed rate must not restart, and so cancel, a quote being opened from an enquiry.
  const vatNow = useRef(vat); vatNow.current = vat;
  const [lines, setLines] = useState<DraftLine[]>([emptyLine(null)]);
  // Open document
  const [customerReply,setCustomerReply]=useState<'APPROVED'|'DECLINED'|null>(null);
  const [openQuote, setOpenQuote] = useState<{ quote: Quote; lines: SalesLine[]; enquiry?:QuoteEnquiry|null } | null>(null);
  const [openInvoice, setOpenInvoice] = useState<{ invoice: Invoice; lines: SalesLine[]; creditNotes?: CreditNote[] } | null>(null);
  const [acceptedBy, setAcceptedBy] = useState(''); const [acceptanceReference, setAcceptanceReference] = useState(''); const [dueDate, setDueDate] = useState('');
  const [acceptRequest, setAcceptRequest] = useState(() => crypto.randomUUID()); const [reason, setReason] = useState('');
  const [previewDoc, setPreviewDoc] = useState<PreviewDoc | null>(null);

  const load = useCallback(async () => {
    setBusy(true); setError('');
    try { const summary = await getSalesSummary(); setQuotes(summary.quotes); setInvoices(summary.invoices); setOutstanding(summary.outstanding); setRefundsDue(summary.refundsDue || []); setVat(summary.vat ?? null); setCanWrite(summary.canWrite && permissions.includes('sales.write')); }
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
  const [routeParams, setRouteParams] = useSearchParams();
  const appliedPrefill = useRef(false);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void reloadStock(); },[reloadStock]);
  const customerName = (id: string|null) => customers.find(customer => customer.id === id)?.name || 'Customer';
  const quoteMessage = (openQuote:{quote:Quote;lines:SalesLine[]}) => `Hi ${quoteRecipientName(openQuote.quote)}, here is your solar quote ${openQuote.quote.quote_number} from ${organizationName}.\n\n${openQuote.lines.map(l => `• ${l.description} (${Number(l.quantity)}): ${money(Number(l.line_subtotal) + Number(l.line_tax), openQuote.quote.currency)}`).join('\n')}\n\nTotal (incl. VAT): ${money(openQuote.quote.total, openQuote.quote.currency)}${openQuote.quote.valid_until ? '\nValid until: ' + new Date(openQuote.quote.valid_until).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''}\n\nPlease reply to discuss or accept the quote.`;
  const quoteRecipientName = (quote:Quote) => quote.customer_id ? (quote.customerName || customerName(quote.customer_id)) : (quote.prospectName || 'Saved prospect');
  const startEditor = useCallback((kind: 'quote' | 'invoice', from?: { quote: Quote; lines: SalesLine[]; enquiry?:QuoteEnquiry|null }, prefill?: { customerId?: string; siteId?: string; prospect?:{id:string;name:string}; enquiry?:QuoteEnquiry|null }) => {
    setEditing({ kind, id: from?.quote.id ?? crypto.randomUUID() }); setOpenQuote(null); setOpenInvoice(null);
    setCustomerId(from?.quote.customer_id ?? prefill?.customerId ?? '');
    setProspectRecipient(kind==='quote' ? (from?.quote.prospect_party_id&&!from.quote.customer_id ? {id:from.quote.prospect_party_id,name:from.quote.prospectName||'Saved prospect'} : prefill?.prospect??null) : null);
    setSiteId(from?.quote.site_id ?? prefill?.siteId ?? '');
    setDateValue(from?.quote.valid_until ?? '');
    setNotes(from?.quote.notes ?? '');
    setEnquiry(kind==='quote'?(from?.enquiry??prefill?.enquiry??null):null);
    setLines(from ? from.lines.map(line => ({ productId: line.product_id ?? '', description: line.description, quantity: String(Number(line.quantity)), unitPrice: String(Number(line.unit_price)), ...savedVat(line, vatNow.current) })) : [emptyLine(vatNow.current)]);
  }, []);
  // Home and messages link straight to one quote.
  const linkedInvoice = routeParams.get('invoiceId');
  const [handOver, setHandOver] = useState('');
  useEffect(() => {
    if (!linkedInvoice || busy) return;
    setView('invoices'); setHandOver(routeParams.get('deliver') === '1' ? linkedInvoice : ''); setTaxOpen(routeParams.get('tax') === '1' ? linkedInvoice : ''); void openInvoiceDetail(linkedInvoice);
    const next = new URLSearchParams(routeParams); next.delete('invoiceId'); next.delete('deliver'); next.delete('tax'); setRouteParams(next, { replace: true });
  }, [linkedInvoice, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const linkedQuote = routeParams.get('quoteId');
  useEffect(() => {
    if (!linkedQuote || busy) return;
    setView('quotes'); void openQuoteDetail(linkedQuote);
    const next = new URLSearchParams(routeParams); next.delete('quoteId'); setRouteParams(next, { replace: true });
  }, [linkedQuote, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (appliedPrefill.current || busy || !canWrite) return;
    const shouldStart = routeParams.get('start') === '1';
    if (!shouldStart) return;
    const presetCustomer = routeParams.get('customerId') || '';
    const presetSite = routeParams.get('siteId') || '';
    const presetKind = routeParams.get('kind') === 'invoice' ? 'invoice' : 'quote';
    const prospectId = routeParams.get('prospectId');
    const enquiryId = routeParams.get('enquiryId');
    appliedPrefill.current = true;
    const clear=()=>{const next=new URLSearchParams(routeParams);next.delete('start');next.delete('customerId');next.delete('siteId');next.delete('kind');next.delete('prospectId');next.delete('enquiryId');setRouteParams(next,{replace:true});};
    if(prospectId||enquiryId){
      if(presetKind!=='quote'){toast.error('Prepare a quote first; an invoice needs a customer.');clear();return;}
      let active=true;const organizationId=getActiveOrganizationId();setPreparingProspect(true);
      void (async()=>{
        const party=prospectId?await getParty(prospectId):null;
        const source=enquiryId?await getQuoteEnquiry(enquiryId,prospectId?{prospectId}:{customerId:presetCustomer}):null;
        if(!active||getActiveOrganizationId()!==organizationId||(party&&party.organizationId!==organizationId)||(source&&source.organizationId!==organizationId))return;
        startEditor('quote',undefined,{customerId:presetCustomer,siteId:presetSite,prospect:party?{id:party.party.id,name:party.party.display_name}:undefined,enquiry:source?.enquiry});setView('quotes');
      })().catch(error=>{if(active)toast.error(error instanceof Error?error.message:'Could not open the original enquiry');}).finally(()=>{if(active){setPreparingProspect(false);clear();}});
      return ()=>{active=false;};
    }
    startEditor(presetKind, undefined, { customerId: presetCustomer, siteId: presetSite });
    setView(presetKind === 'invoice' ? 'invoices' : 'quotes');clear();
  }, [busy, canWrite, routeParams, setRouteParams, startEditor]);
  const setLine = (index: number, change: Partial<DraftLine>) => setLines(current => current.map((line, i) => {
    if (i !== index) return line;
    const next = { ...line, ...change };
    if (change.productId !== undefined) { const product = products.find(item => item.id === change.productId); if (product) { next.description = product.name; if (product.sale_price !== null) next.unitPrice = String(Number(product.sale_price)); if (vat && next.vat !== 'NONE' && next.vat !== 'OTHER') { next.vat = vat.products[product.id] ?? 'A'; next.taxRate = next.vat === 'A' ? String(vat.standard) : '0'; } } }
    return next;
  }));
  useEffect(()=>{
    if(!editing||!siteId||sites.some(site=>site.id===siteId)||!permissions.includes('site.read'))return;
    let active=true;const org=getActiveOrganizationId();
    void listSites({recordId:siteId,pageSize:1}).then(result=>{if(active&&getActiveOrganizationId()===org&&result.organizationId===org)setExactSite(result.sites.find(site=>site.id===siteId)??null);}).catch(()=>{if(active)setExactSite(null);});
    return()=>{active=false;};
  },[editing,siteId,sites,permissions]);
  const siteChoices=[...sites,...(exactSite?.id===siteId&&!sites.some(site=>site.id===siteId)?[exactSite]:[])].filter(site=>!customerId||!site.customer_id||site.customer_id===customerId);
  const lineInputs = (): SalesLineInput[] => lines.map(line => ({ ...(line.productId ? { productId: line.productId } : {}), description: line.description.trim(), quantity: Number(line.quantity), unitPrice: Number(line.unitPrice), taxRate: Number(line.taxRate || 0), ...(line.vat === 'NONE' || line.vat === 'OTHER' ? {} : { vatCategory: line.vat }) }));
  const submitEditor = async (event: FormEvent) => {
    event.preventDefault(); if (!editing) return; if(siteId&&!siteChoices.some(site=>site.id===siteId)){toast.error('Choose an available site for this customer.');return;} setSaving(true);
    try {
      if (editing.kind === 'quote') {
        const result = await saveQuote({ id: editing.id, ...(prospectRecipient?{prospectPartyId:prospectRecipient.id}:{customerId}), ...(enquiry?{sourceEnquiryMessageId:enquiry.id}:{}), ...(siteId ? { siteId } : {}), ...(dateValue ? { validUntil: dateValue } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}), lines: lineInputs() });
        toast.success('Quote ' + result.quote.quote_number + ' saved.'); setEditing(null); await load(); await openQuoteDetail(result.quote.id);
      } else {
        const result = await createInvoice({ id: editing.id, customerId, ...(siteId ? { siteId } : {}), ...(dateValue ? { dueDate: dateValue } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}), lines: lineInputs() });
        toast.success('Invoice ' + result.invoice.invoice_number + ' raised. It is now in Payment follow-ups.'); setEditing(null); await load(); await openInvoiceDetail(result.invoice.id);
      }
    } catch (saveError) {
      toast.error(saveError instanceof Error ? saveError.message : 'Could not save');
      // Midnight passed on the day VAT changed while this was open. Show the new total before anything is saved.
      if ((saveError as { code?: string })?.code === 'SALES_VAT_RATE_CHANGED') {
        const next = (await getSalesSummary().catch(() => null))?.vat;
        if (next) { setLines(current => current.map(line => line.vat === 'A' || (line.vat === 'OTHER' && Number(line.taxRate) === vat?.standard) ? { ...line, vat: 'A', taxRate: String(next.standard) } : line)); setVat(next); }
      }
    }
    finally { setSaving(false); }
  };
  const openQuoteDetail = async (id: string, installation=false) => { try { setCustomerReply(null);setFocusInstallation(installation);setOpenQuote(await getQuote(id)); setOpenInvoice(null); setEditing(null); setAcceptedBy(''); setAcceptanceReference(''); setDueDate(''); setReason(''); setAcceptRequest(crypto.randomUUID()); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not open this quote'); } };
  const openInvoiceDetail = async (id: string) => { try { setOpenInvoice(await getInvoice(id)); setOpenQuote(null); setEditing(null); setReason(''); } catch (e) { toast.error(e instanceof Error ? e.message : 'Could not open this invoice'); } };
  const act = async (work: () => Promise<unknown>, success: string, after: () => Promise<void>) => {
    setSaving(true);
    try { await work(); toast.success(success); await load(); await after(); }
    catch (actError) { toast.error(actError instanceof Error ? actError.message : 'Could not save'); }
    finally { setSaving(false); }
  };
  const totals = draftTotals(lines);
  const openQuotes = quotes.filter(q => q.status === 'DRAFT' || q.status === 'SENT');
  const openQuotesValue = openQuotes.reduce((sum, q) => sum + Number(q.total || 0), 0);
  const overdueInvoices = invoices.filter(i => i.paymentStatus === 'OVERDUE');
  const overdueValue = overdueInvoices.reduce((sum, i) => sum + Number(i.outstanding || 0), 0);

  const taxHere = openInvoice && taxView?.invoiceId === openInvoice.invoice.id ? taxView.view : null, taxLocked = Boolean(taxHere?.locked);
  return <div className="form-stack" data-sales-workspace>
    {error && <div className="notice" role="alert"><p>{error}</p><button className="button button-light" type="button" onClick={() => void load()}>Try again</button></div>}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Sales summary">
      <div className="panel">
        <div className="eyebrow">AWAITING DECISION</div>
        <p className="mt-1 text-lg font-semibold">{money(openQuotesValue)}</p>
        <p className="muted text-xs">{openQuotes.length} open {openQuotes.length === 1 ? 'quote' : 'quotes'}</p>
      </div>
      <div className="panel">
        <div className="eyebrow">STILL TO COLLECT</div>
        <p className="mt-1 text-lg font-semibold">{money(outstanding)}</p>
        <p className="muted text-xs">{invoices.filter(i => i.outstanding > 0).length} unpaid {invoices.filter(i => i.outstanding > 0).length === 1 ? 'invoice' : 'invoices'}</p>
      </div>
      <div className={overdueInvoices.length > 0 ? 'panel border-amber-300 bg-amber-50/50' : 'panel'}>
        <div className="eyebrow">OVERDUE</div>
        <p className="mt-1 text-lg font-semibold">{money(overdueValue)}</p>
        <p className="muted text-xs">{overdueInvoices.length} {overdueInvoices.length === 1 ? 'invoice' : 'invoices'} past due{refundsDue.length ? ' · ' + refundsDue.length + ' refund due' : ''}</p>
      </div>
    </div>
    {refundsDue.length > 0 && <p className="notice text-sm">{refundsDue.length} {refundsDue.length === 1 ? 'refund is' : 'refunds are'} due to customers: {refundsDue.map(item => item.credit_number).join(', ')}.</p>}
    <div className="button-row flex flex-wrap gap-2">
      <button className={'button ' + (view === 'quotes' ? 'button-dark' : 'button-light')} type="button" onClick={() => setView('quotes')}>Quotes ({quotes.length})</button>
      <button className={'button ' + (view === 'invoices' ? 'button-dark' : 'button-light')} type="button" onClick={() => setView('invoices')}>Invoices ({invoices.length})</button>
      {canWrite && <><button className="button button-light" type="button" disabled={preparingProspect} onClick={() => startEditor('quote')}><FileText size={15}/> New quote</button><button className="button button-light" type="button" onClick={() => startEditor('invoice')}><Receipt size={15}/> New invoice</button></>}
    </div>

    {previewDoc && <section className="panel form-stack sales-document-preview" aria-label="Document preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="eyebrow">{previewDoc.tax && !previewDoc.tax.receipt.test ? 'TAX INVOICE' : previewDoc.kind.toUpperCase()}<span className="sales-print-hidden"> PREVIEW</span></div>
          <h3>{previewDoc.organizationName} — {previewDoc.kind} {previewDoc.number}</h3>
        </div>
        <button className="button button-light sales-print-hidden" type="button" onClick={() => setPreviewDoc(null)}><X size={15}/> Close preview</button>
      </div>
      <p className="muted">For <b>{previewDoc.customer}</b>{previewDoc.details.length ? ' · ' + previewDoc.details.join(' · ') : ''}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
              <th className="py-2 pr-3">Description</th>
              <th className="py-2 pr-3 text-right">Qty</th>
              <th className="py-2 pr-3 text-right">Unit price</th>
              <th className="py-2 pr-3 text-right">VAT</th>
              <th className="py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            {previewDoc.rows.map(row => (
              <tr key={row.line_number} className="border-b border-slate-100">
                <td className="py-2 pr-3">{row.description}</td>
                <td className="py-2 pr-3 text-right">{Number(row.quantity)}</td>
                <td className="py-2 pr-3 text-right">{money(row.unit_price, previewDoc.currency)}</td>
                <td className="py-2 pr-3 text-right">{vatName(row)}</td>
                <td className="py-2 text-right font-medium">{money(Number(row.line_subtotal) + Number(row.line_tax), previewDoc.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ml-auto w-full max-w-xs space-y-1 text-sm">
        <div className="flex justify-between"><span className="muted">Subtotal</span><span>{money(previewDoc.totals.subtotal, previewDoc.currency)}</span></div>
        <div className="flex justify-between"><span className="muted">VAT</span><span>{money(previewDoc.totals.tax, previewDoc.currency)}</span></div>
        <div className="flex justify-between border-t border-slate-300 pt-1 text-base font-semibold"><span>Total</span><span>{money(previewDoc.totals.total, previewDoc.currency)}</span></div>
      </div>
      {previewDoc.tax && <TaxReceiptBlock receipt={previewDoc.tax.receipt} sellerTpin={previewDoc.tax.sellerTpin} currency={previewDoc.currency}/>}
      <div className="button-row flex flex-wrap gap-2 sales-print-hidden">
        <button className="button button-dark" type="button" onClick={() => window.print()}><Printer size={15}/> Print or save as PDF</button>
        <button className="button button-light" type="button" onClick={() => {
          void navigator.clipboard?.writeText(formatPreviewSummary(previewDoc))
            .then(() => toast.success('Summary copied for WhatsApp or email.'))
            .catch(() => toast.error('Could not copy summary.'));
        }}><Copy size={15}/> Copy summary</button>
      </div>
    </section>}

    {editing && <section className="native-capability-section"><header><div><div className="eyebrow">{editing.kind === 'quote' ? 'QUOTE' : 'DIRECT INVOICE'}</div><h2>{editing.kind === 'quote' ? 'Write a quote' : 'Create an invoice'}</h2></div><button className="button button-light" type="button" onClick={() => setEditing(null)}>Cancel</button></header>
      <form className="panel form-stack" onSubmit={submitEditor}>
        {enquiry&&<EnquiryContext enquiry={enquiry}/>}
        <div className="two-fields">
          {prospectRecipient?<div className="field-wrap"><span className="field-label">Prospect</span><strong>{prospectRecipient.name}</strong><small className="muted">Their existing contact stays a prospect until the quote is accepted.</small></div>:<ResourcePicker kind="customer" label="Customer" required value={customerId} initial={customers} canSearch={permissions.includes('customer.read')} onChange={id=>{setCustomerId(id);setSiteId('');setEnquiry(null);}}/>}
          <label className="field-wrap"><span className="field-label">Site</span><select className="field" disabled={Boolean(prospectRecipient)} value={siteId} onChange={event => setSiteId(event.target.value)}><option value="">No site</option>{siteId&&!siteChoices.some(site=>site.id===siteId)&&<option value={siteId} disabled>Selected site unavailable</option>}{siteChoices.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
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
            <div className="flex flex-wrap items-end justify-between gap-2"><div className="flex flex-1 flex-wrap items-end gap-2">
              {vat && <label className="field-wrap flex-1 min-w-[160px]"><span className="field-label">VAT</span><select className="field" aria-label="VAT" value={line.vat} onChange={event => { const choice = event.target.value as VatChoice; setLine(index, { vat: choice, taxRate: choice === 'A' ? String(vat.standard) : choice === 'OTHER' ? '' : '0' }); }}>
                {vat.choices.map(choice => <option key={choice.code} value={choice.code}>{choice.label}</option>)}<option value="NONE">No VAT, not registered</option><option value="OTHER">Another rate</option></select></label>}
              {line.vat === 'OTHER' && <label className="field-wrap flex-1 min-w-[100px]"><span className="field-label">VAT %</span><input className="field" type="number" min="0" max="100" step="any" required value={line.taxRate} onChange={event => setLine(index, { taxRate: event.target.value })}/></label>}</div>
              {lines.length > 1 && <button className="button button-light" type="button" aria-label={'Remove line ' + (index + 1)} onClick={() => setLines(current => current.filter((_, i) => i !== index))}><Trash2 size={15}/> Remove</button>}</div>
          </div>;})}
          <button className="button button-light" type="button" onClick={() => setLines(current => [...current, emptyLine(vat, current.at(-1)?.vat === 'NONE' ? 'NONE' : 'A')])}>Add a line</button>
        </div>
        <label className="field-wrap"><span className="field-label">Notes for the customer</span><textarea className="field" rows={2} value={notes} onChange={event => setNotes(event.target.value)}/></label>
        <p><strong>Total {money(totals.total)}</strong> <span className="muted">({money(totals.subtotal)} + VAT {money(totals.tax)})</span></p>
        <button className="button button-dark" disabled={saving}>{editing.kind === 'quote' ? 'Save quote' : 'Raise invoice'}</button>
      </form></section>}

    {openQuote && <section className="native-capability-section" aria-live="polite"><header><div><div className="eyebrow">QUOTE {openQuote.quote.quote_number} · {quoteStatus[openQuote.quote.status]}</div><h2>{quoteRecipientName(openQuote.quote)}</h2>{!openQuote.quote.customer_id&&<small className="muted">Prospect — not a customer yet</small>}</div><button className="button button-light" type="button" onClick={() => setOpenQuote(null)}>Close</button></header>
      <div className="native-record-list">{openQuote.lines.map(line => <article key={line.line_number}><div className="native-record-copy"><b>{line.description}</b><small>{Number(line.quantity)} × {money(line.unit_price, openQuote.quote.currency)} · VAT {vatName(line)} · {money(Number(line.line_subtotal) + Number(line.line_tax), openQuote.quote.currency)}</small></div></article>)}</div>
      <p><strong>Total {money(openQuote.quote.total, openQuote.quote.currency)}</strong> <span className="muted">({money(openQuote.quote.subtotal, openQuote.quote.currency)} + VAT {money(openQuote.quote.tax_total, openQuote.quote.currency)}){openQuote.quote.valid_until ? ' · valid until ' + new Date(openQuote.quote.valid_until).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''}</span></p>
      {openQuote.quote.accepted_by_name && <p className="muted">Accepted by {openQuote.quote.accepted_by_name}{openQuote.quote.acceptance_reference ? ' · ' + openQuote.quote.acceptance_reference : ''}</p>}
      {openQuote.enquiry&&<><EnquiryContext enquiry={openQuote.enquiry}/><QuoteConversation key={openQuote.quote.id+':messages'} enquiry={openQuote.enquiry} permissions={permissions} quoteText={quoteMessage(openQuote)}/></>}
      {!openQuote.enquiry&&openQuote.quote.customer_id&&<CustomerConversation key={openQuote.quote.id+':messages'} customerId={openQuote.quote.customer_id} permissions={permissions} startingText={quoteMessage(openQuote)} replyLabel="Reply with this quote"/>}
      {!customerReply && <EllieInlineHelper
        title={openQuote.quote.status === 'DRAFT' ? openQuote.enquiry?.channel === 'EMAIL' ? 'Send this quote' : 'Send this quote via WhatsApp' : openQuote.quote.status === 'SENT' ? 'Follow up to win this quote' : 'Quote summary'}
        summary={openQuote.quote.status === 'DRAFT'
          ? `Ready to share: ${money(openQuote.quote.total, openQuote.quote.currency)} including VAT. Copy this summary to send in seconds.`
          : openQuote.quote.status === 'SENT'
            ? `Worth ${money(openQuote.quote.total, openQuote.quote.currency)} waiting on ${quoteRecipientName(openQuote.quote)}. A quick follow-up message helps close it faster.`
            : `Quote total is ${money(openQuote.quote.total, openQuote.quote.currency)}.`}
        draftLabel="Customer message draft"
        draftText={quoteMessage(openQuote)}
        actions={canWrite && openQuote.quote.status === 'DRAFT' ? [{ label: 'Mark quote as sent', onApply: () => void act(() => setQuoteStatus(openQuote.quote.id, { status: 'SENT' }), 'Marked as sent.', () => openQuoteDetail(openQuote.quote.id)) }] : []}
      />}
      <div className="button-row">
        <button className="button button-light" type="button" onClick={() => setPreviewDoc({ kind: 'Quote', number: openQuote.quote.quote_number, organizationName, customer: quoteRecipientName(openQuote.quote), rows: openQuote.lines, totals: { subtotal: openQuote.quote.subtotal, tax: openQuote.quote.tax_total, total: openQuote.quote.total }, currency: openQuote.quote.currency, details: openQuote.quote.valid_until ? ['Valid until ' + new Date(openQuote.quote.valid_until).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})] : [] })}><Printer size={15}/> Preview or share</button>
        {canWrite && openQuote.quote.status === 'DRAFT' && <><button className="button button-light" type="button" onClick={() => startEditor('quote', openQuote)}>Edit</button><button className="button button-dark" type="button" disabled={saving} onClick={() => void act(() => setQuoteStatus(openQuote.quote.id, { status: 'SENT' }), 'Marked as sent.', () => openQuoteDetail(openQuote.quote.id))}>Mark as sent</button></>}
        {canWrite && openQuote.quote.status === 'SENT' && <button className="button button-light" type="button" disabled={saving} onClick={() => void act(() => setQuoteStatus(openQuote.quote.id, { status: 'DRAFT' }), 'Back to draft.', () => openQuoteDetail(openQuote.quote.id))}>Back to draft</button>}
      </div>
      {['SENT','ACCEPTED'].includes(openQuote.quote.status)&&<SalesQuoteCustomerReview key={openQuote.quote.id+':answer'} quote={openQuote.quote}
        canWrite={canWrite} permissions={permissions} onReply={setCustomerReply} onInvoice={invoice=>{void openInvoiceDetail(invoice.id);setView('invoices');void load();}}/>}
      <SalesProjectFundingEvidence key={openQuote.quote.id+':funding'} quoteId={openQuote.quote.id} permissions={permissions}/>
      {openQuote.quote.status==='ACCEPTED'&&<SalesQuoteInstallation key={openQuote.quote.id+':installation'} quote={openQuote.quote}
        lines={openQuote.lines} sites={sites} canWrite={canWrite} focusRequested={focusInstallation}/>}
      {canWrite && customerReply !== 'APPROVED' && ['DRAFT', 'SENT'].includes(openQuote.quote.status) && <div className="two-fields">
        {!customerReply && <form className="panel form-stack" onSubmit={event => { event.preventDefault(); const nextInvoiceId = acceptRequest; void act(() => acceptQuote(openQuote.quote.id, { invoiceId: nextInvoiceId, acceptedByName: acceptedBy, ...(acceptanceReference.trim() ? { acceptanceReference: acceptanceReference.trim() } : {}), ...(dueDate ? { dueDate } : {}) }), 'Quote accepted. Opening the new invoice.', async () => { setView('invoices'); await openInvoiceDetail(nextInvoiceId); }); }}>
          <h3>Customer accepted</h3>{!openQuote.quote.customer_id&&<p className="muted">Confirming acceptance links this quote to the existing prospect, creates their customer record if needed, and raises one invoice.</p>}
          <label className="field-wrap"><span className="field-label">Who accepted *</span><input className="field" required value={acceptedBy} onChange={event => setAcceptedBy(event.target.value)} placeholder="e.g. Mr Banda, farm manager"/></label>
          <label className="field-wrap"><span className="field-label">How (optional)</span><input className="field" value={acceptanceReference} onChange={event => setAcceptanceReference(event.target.value)} placeholder="e.g. Signed copy, WhatsApp message"/></label>
          <label className="field-wrap"><span className="field-label">Invoice due (default: 14 days)</span><input className="field" type="date" value={dueDate} onChange={event => setDueDate(event.target.value)}/></label>
          <button className="button button-dark" disabled={saving}>Accept and raise invoice</button>
        </form>}
        <form className="panel form-stack" onSubmit={event => { event.preventDefault(); const status = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') || 'DECLINED'; void act(() => setQuoteStatus(openQuote.quote.id, { status: status as 'DECLINED' | 'CANCELLED', reason }), status === 'CANCELLED' ? 'Quote cancelled.' : 'Quote declined.', () => openQuoteDetail(openQuote.quote.id)); }}>
          <h3>Not going ahead</h3>
          <label className="field-wrap"><span className="field-label">Reason</span><input className="field" value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Chose a smaller system"/></label>
          <div className="button-row">{openQuote.quote.status === 'SENT' && <button className="button button-light" value="DECLINED" disabled={saving}>Customer declined</button>}<button className="button button-light" value="CANCELLED" disabled={saving}>Cancel quote</button></div>
        </form>
      </div>}
    </section>}

    {openQuote && permissions.includes('stock.read') && <QuoteStockHolds key={openQuote.quote.id} quoteId={openQuote.quote.id} status={openQuote.quote.status} lines={openQuote.lines} locations={stockLocations} onChange={reloadStock}/>}
    {openQuote?.quote.status === 'DRAFT' && permissions.includes('stock.read') && permissions.includes('purchasing.write') && openQuote.lines.some(line => line.product_id) && (
      <Link className="button button-light" to={'/workspace/capabilities/STOCK?fromQuote=' + encodeURIComponent(openQuote.quote.id)}>Review shortages for purchase</Link>
    )}

    {openInvoice && <section className="native-capability-section" aria-live="polite"><header><div><div className="eyebrow">INVOICE {openInvoice.invoice.invoice_number} · {paymentStatus[openInvoice.invoice.paymentStatus]}</div><h2>{customerName(openInvoice.invoice.customer_id)}</h2></div><button className="button button-light" type="button" onClick={() => setOpenInvoice(null)}>Close</button></header>
      <div className="native-record-list">{openInvoice.lines.map(line => <article key={line.line_number}><div className="native-record-copy"><b>{line.description}</b><small>{Number(line.quantity)} × {money(line.unit_price, openInvoice.invoice.currency)} · VAT {vatName(line)} · {money(Number(line.line_subtotal) + Number(line.line_tax), openInvoice.invoice.currency)}</small></div></article>)}</div>
      <p><strong>Total {money(openInvoice.invoice.total, openInvoice.invoice.currency)}</strong> · paid {money(openInvoice.invoice.paid, openInvoice.invoice.currency)}{Number(openInvoice.invoice.credited) > 0 ? ' · credited ' + money(Number(openInvoice.invoice.credited), openInvoice.invoice.currency) : ''} · {money(openInvoice.invoice.outstanding, openInvoice.invoice.currency)} to collect · due {new Date(openInvoice.invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</p>
      {openInvoice.invoice.void_reason && <p className="muted">Voided: {openInvoice.invoice.void_reason}</p>}
      {openInvoice.invoice.status !== 'VOID' && Number(openInvoice.invoice.outstanding) > 0 && (
        <EllieInlineHelper
          title={openInvoice.invoice.paymentStatus === 'OVERDUE' ? 'Overdue payment reminder' : 'Payment request draft'}
          summary={`${money(openInvoice.invoice.outstanding, openInvoice.invoice.currency)} still to collect from ${customerName(openInvoice.invoice.customer_id)}. Copy this reminder for WhatsApp or SMS, then record the receipt in Payment follow-ups.`}
          draftLabel="Payment reminder draft"
          draftText={`Hi ${customerName(openInvoice.invoice.customer_id)}, invoice ${openInvoice.invoice.invoice_number} from ${organizationName} has ${money(openInvoice.invoice.outstanding, openInvoice.invoice.currency)} remaining (due ${new Date(openInvoice.invoice.due_date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}). Please share your mobile-money or bank reference once sent so we can confirm it right away.`}
        />
      )}
      <p className="muted">Receipts and payment follow-up for this invoice are in Payment follow-ups.</p>
      {canReceivePayments && openInvoice.invoice.status === 'ISSUED' && openInvoice.invoice.collection_obligation_id && <AskForPayment key={'ask:' + openInvoice.invoice.id} obligationId={openInvoice.invoice.collection_obligation_id} onChanged={() => { void load(); void openInvoiceDetail(openInvoice.invoice.id); }}/>}
      <CasePaymentEvidence key={openInvoice.invoice.id + ':' + openInvoice.invoice.paid} caseId={openInvoice.invoice.id} source="invoice" receivePath={canReceivePayments && openInvoice.invoice.status === 'ISSUED' && openInvoice.invoice.collection_obligation_id && Number(openInvoice.invoice.outstanding) > 0 ? '/workspace/capabilities/COLLECTIONS?recordId=' + encodeURIComponent(openInvoice.invoice.collection_obligation_id) + '&pay=1' : undefined}/>
      <InvoiceTax key={'tax:' + openInvoice.invoice.id + ':' + openInvoice.invoice.status} invoiceId={openInvoice.invoice.id} voided={openInvoice.invoice.status === 'VOID'} open={taxOpen === openInvoice.invoice.id} onView={showTax}/>
      <InvoiceAfterSales invoice={openInvoice.invoice} locked={taxLocked} key={'after:' + openInvoice.invoice.id} startDelivery={handOver === openInvoice.invoice.id} lines={openInvoice.lines} creditNotes={openInvoice.creditNotes || []} products={products} locations={stockLocations} sites={sites} permissions={permissions} onChanged={async () => { await load(); await openInvoiceDetail(openInvoice.invoice.id); }}/>
      <div className="button-row flex flex-wrap gap-2">
        <button className="button button-light" type="button" onClick={() => setPreviewDoc({ kind: 'Invoice', tax: taxHere?.registered ? { receipt: taxHere.registered, sellerTpin: taxHere.connection?.taxPin ?? null } : null, number: openInvoice.invoice.invoice_number, organizationName, customer: customerName(openInvoice.invoice.customer_id), rows: openInvoice.lines, totals: { subtotal: openInvoice.invoice.subtotal, tax: openInvoice.invoice.tax_total, total: openInvoice.invoice.total }, currency: openInvoice.invoice.currency, details: ['Issued ' + new Date(openInvoice.invoice.issue_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}), 'Due ' + new Date(openInvoice.invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})] })}><Printer size={15}/> Preview or share</button>
        {openInvoice.invoice.collection_obligation_id && <Link className="button button-light" to={'/workspace/capabilities/COLLECTIONS?recordId=' + encodeURIComponent(openInvoice.invoice.collection_obligation_id)}>Open payment follow-up</Link>}
        {openInvoice.invoice.quote_id && openInvoice.invoice.status !== 'VOID' && <button className="button button-light" type="button" disabled={saving} onClick={() => { setView('quotes'); void openQuoteDetail(openInvoice.invoice.quote_id!,true); }}>Plan installation</button>}
      </div>
      {canWrite && openInvoice.invoice.status === 'ISSUED' && !taxLocked && Number(openInvoice.invoice.paid) === 0 && <details><summary>Void this invoice</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); void act(() => voidInvoice(openInvoice.invoice.id, { reason }), 'Invoice voided.', () => openInvoiceDetail(openInvoice.invoice.id)); }}>
        <label className="field-wrap"><span className="field-label">Reason *</span><input className="field" required value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. Raised for the wrong customer"/></label>
        <button className="button button-dark" disabled={saving}>Void invoice</button>
      </form></details>}
    </section>}

    {view === 'quotes' ? <section className="native-capability-section"><header><div><div className="eyebrow">QUOTES</div><h2>Quotes</h2></div></header>
      {busy && quotes.length === 0 ? <p className="muted" role="status">Loading quotes…</p> : quotes.length === 0 ? <p className="muted">No quotes yet.</p>
        : <div className="native-record-list">{quotes.map(quote => <article key={quote.id}><FileText size={18}/><div className="native-record-copy"><b>{quote.quote_number} · {quoteRecipientName(quote)}</b><small>{quote.customerReply === 'APPROVED' ? 'Customer approved · raise the invoice' : quote.customerReply === 'DECLINED' ? 'Customer declined' : quoteStatus[quote.status]} · {money(quote.total, quote.currency)} · updated {new Date(quote.updated_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</small></div><button className="button button-light" type="button" onClick={() => void openQuoteDetail(quote.id)}>Open</button></article>)}</div>}
    </section>
    : <section className="native-capability-section"><header><div><div className="eyebrow">INVOICES</div><h2>Invoices</h2></div></header>
      {busy && invoices.length === 0 ? <p className="muted" role="status">Loading invoices…</p> : invoices.length === 0 ? <p className="muted">No invoices yet. Accept a quote or create a new invoice.</p>
        : <div className="native-record-list">{invoices.map(invoice => <article key={invoice.id}><Receipt size={18}/><div className="native-record-copy"><b>{invoice.invoice_number} · {invoice.customerName || customerName(invoice.customer_id)}</b><small>{paymentStatus[invoice.paymentStatus]} · {money(invoice.total, invoice.currency)}{invoice.outstanding > 0 ? ' · ' + money(invoice.outstanding, invoice.currency) + ' to collect' : ''} · due {new Date(invoice.due_date).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'})}</small></div><button className="button button-light" type="button" onClick={() => void openInvoiceDetail(invoice.id)}>Open</button></article>)}</div>}
    </section>}
  </div>;
}

function EnquiryContext({enquiry}:{enquiry:QuoteEnquiry}) {
 return <aside className="notice quote-enquiry" aria-label="Original enquiry"><strong>Original enquiry</strong>
  <small className="muted block">{enquiry.channel==='WHATSAPP'?'WhatsApp':enquiry.channel==='EMAIL'?'Email':enquiry.channel} · {new Date(enquiry.at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small>
  <p className="whitespace-pre-wrap break-words">{enquiry.text||'The customer sent a non-text message. Check the conversation for details.'}</p>
  <small className="muted">For staff only. Not included in the quote shared with the customer.</small>
 </aside>;
}
