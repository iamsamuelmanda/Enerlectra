import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { getActiveOrganizationId } from '@/lib/api';
import { acceptSupplierBill, listSupplierBills, refuseSupplierBill, saveProductTax, type PurchaseOrder, type StockProduct, type SupplierBill, type SupplierBillsView } from '@/lib/operational-api';
import { LineDetails } from './InvoiceTax';

type View = Extract<SupplierBillsView, { available: true }>;
const CHECK_EVERY_MS = 4000, STOP_WAITING_AFTER = 15;
const NOT_STOCK = 'NOT_STOCK';
const said = (error: unknown) => error instanceof Error ? error.message : 'That did not work. Try again.';
const money = (value: number, currency: string) => currency + ' ' + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (value: string) => new Date(value + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const amount = (value: number) => Number(value.toFixed(3));
const title = (bill: SupplierBill) => (bill.kind === 'IMPORT' ? 'Import entry' : bill.note === 'CREDIT' ? 'Credit note' : bill.note === 'DEBIT' ? 'Extra charge' : 'Bill') + (bill.number ? ' ' + bill.number : '');
const state: Record<SupplierBill['status'], string> = { NEW: 'Waiting for your answer', NEEDS_ATTENTION: 'Needs another look', ACCEPTING: 'Telling ZRA it is yours', REJECTING: 'Telling ZRA it is not yours', ACCEPTED: 'Accepted', REJECTED: 'Refused' };

function Answer({ bill, view, orders, products, onView, onClose }: { bill: SupplierBill; view: View; orders: PurchaseOrder[]; products: StockProduct[]; onView: (view: SupplierBillsView) => void; onClose: () => void }) {
  const usable = orders.filter(order => ['ORDERED', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED'].includes(order.status));
  /** What arrived on this order and no other bill covers. */
  const arrived = (orderId: string, productId: string) => amount((usable.find(order => order.id === orderId)?.lines ?? []).filter(line => line.product_id === productId).reduce((sum, line) => sum + Number(line.quantity_received), 0)
    - view.covered.filter(entry => entry.orderId === orderId && entry.productId === productId && entry.billId !== bill.id).reduce((sum, entry) => sum + entry.quantity, 0));
  const guess = (orderId: string) => bill.lines.map(line => {
    const kept = bill.matches.find(match => match.lineId === line.id);
    if (kept) return { product: kept.productId, quantity: String(kept.quantity) };
    const onOrder = usable.find(order => order.id === orderId)?.lines.map(entry => entry.product_id) ?? [];
    const named = products.find(product => plain(product.name) === plain(line.name) || plain(product.sku) === plain(line.name));
    const product = line.before ?? named?.id ?? (bill.lines.length === 1 && new Set(onOrder).size === 1 ? onOrder[0] : '');
    return { product, quantity: String(orderId && product ? Math.max(0, Math.min(line.quantity, arrived(orderId, product))) : line.quantity) };
  });
  const first = bill.orderId ?? (bill.likelyOrders.length === 1 ? bill.likelyOrders[0] : '');
  const [orderId, setOrderId] = useState(first), [chosen, setChosen] = useState(() => guess(first));
  const [refusing, setRefusing] = useState(false), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const change = (at: number, next: Partial<{ product: string; quantity: string }>) => setChosen(current => current.map((row, index) => index === at ? { ...row, ...next } : row));
  const goods = bill.goods ? bill.lines.map((line, at) => ({ line, ...chosen[at] })).filter(row => row.product && row.product !== NOT_STOCK) : [];
  const unready = [...new Set(goods.map(row => row.product))].filter(id => !view.readyProducts.includes(id));
  const complete = !bill.goods || chosen.every(row => row.product === NOT_STOCK || (row.product && Number(row.quantity) > 0));
  const act = async (work: () => Promise<SupplierBillsView>, done: string) => {
    setBusy(true); setProblem('');
    try { onView(await work()); toast.success(done); onClose(); } catch (error) { setProblem(said(error)); } finally { setBusy(false); }
  };
  const accept = (event: FormEvent) => { event.preventDefault(); void act(() => acceptSupplierBill(bill.id, { ...(orderId && goods.length ? { orderId } : {}), matches: goods.map(row => ({ lineId: row.line.id, productId: row.product, quantity: Number(row.quantity) })) }), 'Accepted. ZRA is being told.'); };
  if (refusing) return <form className="form-stack" onSubmit={event => { event.preventDefault(); void act(() => refuseSupplierBill(bill.id, reason.trim()), 'Refused. ZRA is being told.'); }}>
    <label className="field-wrap"><span className="field-label">Why is it not yours? *</span><input className="field" required minLength={3} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} placeholder="e.g. We never ordered this"/><small className="muted">ZRA keeps this. Your supplier may see it.</small></label>
    {problem && <p role="alert">{problem}</p>}
    <div className="button-row"><button className="button button-dark" disabled={busy || reason.trim().length < 3}>Tell ZRA it is not ours</button><button type="button" className="button button-light" disabled={busy} onClick={() => setRefusing(false)}>Back</button></div>
  </form>;
  return <div className="form-stack">
    <form id={'answer-' + bill.id} className="form-stack" onSubmit={accept}>
      {bill.goods && usable.length > 0 && <label className="field-wrap"><span className="field-label">Your order</span><select className="field" value={orderId} onChange={event => { setOrderId(event.target.value); setChosen(guess(event.target.value)); }}>
        <option value="">Not on an order</option>{[...usable].sort((a, b) => Number(bill.likelyOrders.includes(b.id)) - Number(bill.likelyOrders.includes(a.id))).map(order => <option key={order.id} value={order.id}>{order.po_number} · {order.supplierName || 'Supplier'}</option>)}</select></label>}
      {bill.goods ? bill.lines.map((line, at) => {
        const row = chosen[at], came = orderId && row.product && row.product !== NOT_STOCK ? arrived(orderId, row.product) : null, different = came !== null && came !== line.quantity;
        return <fieldset key={line.id} className="supplier-bill-line"><legend>{line.name}</legend>
          <small className="muted">{line.quantity} billed{line.total !== null ? ' · ' + money(line.total, bill.currency) + (line.tax ? ' including VAT' : '') : ''}{came !== null ? ' · ' + came + ' arrived' : ''}</small>
          <div className="two-fields">
            <label className="field-wrap"><span className="field-label">Your product *</span><select className="field" required value={row.product} onChange={event => change(at, { product: event.target.value, ...(orderId && event.target.value !== NOT_STOCK ? { quantity: String(Math.max(0, Math.min(line.quantity, arrived(orderId, event.target.value)))) } : {}) })}>
              <option value="">Choose</option>{products.filter(product => product.status === 'ACTIVE' || product.id === row.product).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}<option value={NOT_STOCK}>Not something we stock</option></select></label>
            {row.product !== NOT_STOCK && <label className="field-wrap"><span className="field-label">How many arrived *</span><input className="field" required type="number" min="0.001" step="0.001" inputMode="decimal" value={row.quantity} onChange={event => change(at, { quantity: event.target.value })}/></label>}
          </div>
          {different && <p role="status">{came <= 0 ? 'None of these have been received on this order yet. Receive them first.' : came < line.quantity ? 'You were billed for ' + amount(line.quantity - came) + ' more than arrived. Ask the supplier for a credit note, or wait for the rest.' : 'More arrived than this bill covers. Another bill may still come.'}</p>}
        </fieldset>;
      }) : <p className="muted">This changes what you owe the supplier. It does not change your stock.</p>}
    </form>
    {unready.length > 0 && <ul className="tax-lines">{unready.map(id => {
      const product = products.find(entry => entry.id === id), line = goods.find(row => row.product === id)!.line;
      return product && <LineDetails key={id} view={{ ...view, canSend: true }} save={async details => onView(await saveProductTax(id, details))}
        line={{ lineNumber: 1, description: product.name, goods: true, ready: false, problem: null, fixable: true, classCode: null, className: null, vat: line.tax ? 'A' : null, vatKnown: false, unit: line.unit, origin: line.origin }}/>;
    })}</ul>}
    {problem && <p role="alert">{problem}</p>}
    <div className="button-row"><button form={'answer-' + bill.id} className="button button-dark" disabled={busy || !complete || unready.length > 0}>{busy ? 'Saving…' : 'Accept for ZRA'}</button>
      {bill.canRefuse && <button type="button" className="button button-light" disabled={busy} onClick={() => { setProblem(''); setRefusing(true); }}>Not ours</button>}<button type="button" className="button button-light" disabled={busy} onClick={onClose}>Close</button></div>
  </div>;
}

/** Bills suppliers registered with ZRA in this business's name, beside the orders they belong to. Shown only when there are any. */
export default function SupplierBills({ orders, products }: { orders: PurchaseOrder[]; products: StockProduct[] }) {
  const [params, setParams] = useSearchParams(), linked = params.get('supplierBill');
  const [view, setView] = useState<View | null>(null), [open, setOpen] = useState<string | null>(null), [failed, setFailed] = useState(false), [waits, setWaits] = useState(0);
  const live = useRef(true); useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const take = useCallback((next: SupplierBillsView) => { if (live.current && next.organizationId === getActiveOrganizationId()) { setFailed(false); setView(next.available ? next : null); } }, []);
  const load = useCallback(async () => { try { take(await listSupplierBills()); } catch { if (live.current) setFailed(true); } }, [take]);
  useEffect(() => { void load(); }, [load]);
  const waiting = view?.bills.some(bill => bill.status === 'ACCEPTING' || bill.status === 'REJECTING') ?? false;
  useEffect(() => {
    if (!waiting || waits >= STOP_WAITING_AFTER) return;
    const timer = window.setTimeout(() => { void load().finally(() => { if (live.current) setWaits(count => count + 1); }); }, CHECK_EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, waits, load]);
  useEffect(() => {
    if (!linked || !view) return;
    if (view.canDecide && view.bills.some(bill => bill.id === linked && ['NEW', 'NEEDS_ATTENTION'].includes(bill.status))) setOpen(linked);
    window.requestAnimationFrame(() => document.getElementById('supplier-bill-' + linked)?.scrollIntoView({ block: 'center' }));
    setParams(current => { const next = new URLSearchParams(current); next.delete('supplierBill'); return next; }, { replace: true });
  }, [linked, view, setParams]);

  if (!view?.bills.length) return failed && linked ? <p role="alert">Could not load the supplier bills. <button type="button" className="button button-light" onClick={() => void load()}>Try again</button></p> : null;
  return <section className="form-stack" aria-label="Supplier bills from ZRA">
    <h3>Supplier bills from ZRA</h3>
    <p className="muted">These carry your TPIN. Accept the ones that are yours, for what arrived.{view.test ? ' Practice only: this is a DigiTax test business.' : ''}</p>
    <div className="native-record-list">{view.bills.map(bill => <article key={bill.id} id={'supplier-bill-' + bill.id} style={{ flexWrap: 'wrap' }} aria-label={title(bill)}>
      <div className="native-record-copy" style={{ flex: '1 1 240px', minWidth: 0 }}><b>{title(bill)} · {bill.supplier || 'Supplier not named'}</b>
        <small>{state[bill.status]} · {money(bill.total, bill.currency)}{bill.date ? ' · ' + day(bill.date) : ''}</small>
        <small>{bill.lines.map(line => line.quantity + ' × ' + line.name).join(' · ')}</small>
        {bill.orderId && <small>For {orders.find(order => order.id === bill.orderId)?.po_number ?? 'an earlier order'}</small>}{bill.reason && <small>{bill.reason}</small>}
        {bill.problem && <p role="alert">{bill.problem}</p>}</div>
      {view.canDecide && ['NEW', 'NEEDS_ATTENTION'].includes(bill.status) && open !== bill.id && <button type="button" className="button button-dark" onClick={() => setOpen(bill.id)}>Check this bill</button>}
      {open === bill.id && <div style={{ flex: '1 1 100%', minWidth: 0 }}><Answer bill={bill} view={view} orders={orders} products={products} onClose={() => setOpen(null)} onView={next => { setWaits(0); take(next); }}/></div>}
    </article>)}</div>
  </section>;
}
