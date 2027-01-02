import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import qrcode from 'qrcode-generator';
import { getActiveOrganizationId } from '@/lib/api';
import { connectionSettingsPath } from '@/lib/connection-return';
import { getTaxInvoice, saveTaxLine, searchProductTypes, sendTaxInvoice, type TaxInvoiceView, type TaxLine, type TaxReceipt } from '@/lib/operational-api';

const CHECK_EVERY_MS = 4000, STOP_WAITING_AFTER = 15;
const said = (error: unknown) => error instanceof Error ? error.message : 'That did not work. Try again.';
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const money = (value: number, currency: string) => currency + ' ' + value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Where most energy equipment sold in Zambia is made comes first; every other country follows by name.
const FIRST = ['CN', 'ZM', 'ZA', 'IN', 'DE', 'US'];
const REST = 'AE AF AL AM AO AR AT AU AZ BA BD BE BF BG BH BI BJ BO BR BW BY CA CD CF CG CH CI CL CM CO CR CU CV CY CZ DJ DK DO DZ EC EE EG ER ES ET FI FJ FR GA GB GE GH GM GN GQ GR GT GW HK HN HR HT HU ID IE IL IQ IR IS IT JM JO JP KE KG KH KM KR KW KZ LA LB LK LR LS LT LU LV LY MA MD ME MG MK ML MM MN MR MT MU MW MX MY MZ NA NE NG NI NL NO NP NZ OM PA PE PG PH PK PL PT PY QA RO RS RU RW SA SC SD SE SG SI SK SL SN SO SS ST SV SY SZ TD TG TH TJ TM TN TR TT TW TZ UA UG UY UZ VE VN YE ZW'.split(' ');
const countryName = (() => { try { const names = new Intl.DisplayNames(['en'], { type: 'region' }); return (code: string) => names.of(code) ?? code; } catch { return (code: string) => code; } })();
const COUNTRIES = [...FIRST, ...REST.sort((a, b) => countryName(a).localeCompare(countryName(b)))];

/** ZRA's code for this receipt, as a square a phone can read. */
function ReceiptCode({ url }: { url: string }) {
  const drawn = useMemo(() => {
    const code = qrcode(0, 'M'); code.addData(url); code.make();
    const size = code.getModuleCount(); let path = '';
    for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) if (code.isDark(row, column)) path += 'M' + (column + 4) + ' ' + (row + 4) + 'h1v1h-1z';
    return { size: size + 8, path };
  }, [url]);
  return <svg className="tax-receipt-code" viewBox={'0 0 ' + drawn.size + ' ' + drawn.size} role="img" aria-label="Code to check this tax invoice with ZRA" shapeRendering="crispEdges"><path fill="#fff" d={'M0 0h' + drawn.size + 'v' + drawn.size + 'H0z'}/><path fill="#000" d={drawn.path}/></svg>;
}

/** What ZRA gave back, as it must appear on the customer's copy. */
export function TaxReceiptBlock({ receipt, sellerTpin, currency }: { receipt: TaxReceipt; sellerTpin: string | null; currency: string }) {
  const rows = [['ZRA receipt number', receipt.receiptNumber], ['Registered', when(receipt.registeredAt)], ['Tax invoice number', receipt.reference], ['Our TPIN', sellerTpin], ['Customer’s TPIN', receipt.customerTpin],
    ['Amount before VAT', money(receipt.taxable, currency)], ['VAT', money(receipt.tax, currency)], ['Signature', receipt.signature], ['Internal data', receipt.internalData]].filter((row): row is [string, string] => Boolean(row[1]));
  return <section className="tax-receipt" aria-label="ZRA tax invoice">
    {receipt.test && <p><b>Practice only. Not a real tax invoice.</b></p>}
    <div className="tax-receipt-body">{receipt.receiptUrl && <ReceiptCode url={receipt.receiptUrl}/>}<dl>{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl></div>
  </section>;
}

type LineChoices = Pick<TaxInvoiceView, 'canSend' | 'vatChoices' | 'unitChoices'>;
/** What ZRA needs to know about one product or kind of work. Asked once, from a sale or from a supplier's bill. */
export function LineDetails({ line, view, save: send }: { line: TaxLine; view: LineChoices; save: (details: { classCode: string; vat: string; unit?: string; origin?: string }) => Promise<void> }) {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(line.description), [types, setTypes] = useState<Array<{ code: string; name: string }> | null>(null);
  const [kind, setKind] = useState(line.classCode ? { code: line.classCode, name: line.className ?? line.classCode } : null);
  const [vat, setVat] = useState(line.vat ?? ''), [unit, setUnit] = useState(line.unit ?? ''), [origin, setOrigin] = useState(line.origin ?? ''), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  useEffect(() => {
    if (!open || kind || query.trim().length < 2) return;
    let current = true;
    const timer = window.setTimeout(() => { searchProductTypes(query.trim()).then(found => { if (current) setTypes(found.types); }, () => { if (current) { setTypes([]); setProblem('Could not search just now. Try again.'); } }); }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [open, kind, query]);
  const save = async (event: FormEvent) => {
    event.preventDefault(); if (!kind) return;
    setBusy(true); setProblem('');
    try { await send({ classCode: kind.code, vat, ...(line.goods ? { unit, origin } : {}) }); setOpen(false); }
    catch (error) { setProblem(said(error)); }
    finally { setBusy(false); }
  };
  const unitName = view.unitChoices.find(choice => choice.code === line.unit)?.label, vatName = view.vatChoices.find(choice => choice.code === line.vat)?.label;
  return <li className="tax-line" aria-label={line.description}>
    <b>{line.description}</b>
    <p className="muted">{line.problem ?? (line.ready ? [line.className, vatName, line.goods ? unitName : null, line.goods && line.origin ? 'Made in ' + countryName(line.origin) : null].filter(Boolean).join(' · ') : 'Needs details for ZRA. You are asked once, then it is remembered.')}</p>
    {!open && line.fixable && view.canSend && <div className="connection-actions"><button type="button" className={'button ' + (line.ready ? 'button-light' : 'button-dark')} onClick={() => setOpen(true)}>{line.ready ? 'Change' : 'Add details'}</button></div>}
    {open && <form className="form-stack" onSubmit={event => void save(event)}>
      {kind ? <div><span className="field-label">What it is</span><p>{kind.name}</p><button type="button" className="button button-light" onClick={() => { setKind(null); setTypes(null); }}>Choose another</button></div>
        : <><label className="field-wrap"><span className="field-label">What it is</span><input className="field" type="search" value={query} maxLength={100} onChange={event => { setQuery(event.target.value); setProblem(''); }}/><small className="muted">Choose the closest match from ZRA’s own list.</small></label>
          {types && <ul className="tax-types" aria-label="Matches">{types.map(type => <li key={type.code}><button type="button" className="button button-light" onClick={() => setKind(type)}>{type.name}</button></li>)}</ul>}
          {types && !types.length && !problem && <p className="muted" role="status">Nothing matches. Try a simpler word, such as “battery” or “cable”.</p>}</>}
      <label className="field-wrap"><span className="field-label">VAT</span><select className="field" required disabled={line.vatKnown} value={vat} onChange={event => setVat(event.target.value)}><option value="">Choose</option>{view.vatChoices.map(choice => <option key={choice.code} value={choice.code}>{choice.label}</option>)}</select>{line.vatKnown && <small className="muted">As it is on the invoice.</small>}</label>
      {line.goods && <div className="two-fields">
        <label className="field-wrap"><span className="field-label">Sold by</span><select className="field" required value={unit} onChange={event => setUnit(event.target.value)}><option value="">Choose</option>{view.unitChoices.map(choice => <option key={choice.code} value={choice.code}>{choice.label}</option>)}</select></label>
        <label className="field-wrap"><span className="field-label">Made in</span><select className="field" required value={origin} onChange={event => setOrigin(event.target.value)}><option value="">Choose</option>{COUNTRIES.map(code => <option key={code} value={code}>{countryName(code)}</option>)}</select></label>
      </div>}
      {problem && <p role="alert">{problem}</p>}
      <div className="connection-actions"><button className="button button-dark" disabled={busy || !kind || !vat || (line.goods && (!unit || !origin))}>{busy ? 'Saving…' : 'Save details'}</button><button type="button" className="button button-light" disabled={busy} onClick={() => { setOpen(false); setProblem(''); }}>Cancel</button></div>
    </form>}
  </li>;
}

/** The tax invoice for one sale: what is missing, sending it, and what ZRA said. Only ever "registered" once ZRA's receipt is back. */
export default function InvoiceTax({ invoiceId, voided, open, onView }: { invoiceId: string; voided: boolean; open: boolean; onView: (invoiceId: string, view: TaxInvoiceView) => void }) {
  const [view, setView] = useState<TaxInvoiceView | null>(null), [failed, setFailed] = useState(false), [waits, setWaits] = useState(0);
  const [tpin, setTpin] = useState<string | null>(null), [rate, setRate] = useState<string | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState('');
  const live = useRef(true), box = useRef<HTMLElement>(null), shown = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const take = useCallback((next: TaxInvoiceView) => { if (live.current && next.organizationId === getActiveOrganizationId()) { setView(next); setFailed(false); onView(invoiceId, next); } }, [invoiceId, onView]);
  const load = useCallback(async () => { try { const next = await getTaxInvoice(invoiceId); if (next.available) take(next); } catch { if (live.current) setFailed(true); } }, [invoiceId, take]);
  useEffect(() => { void load(); }, [load]);
  const waiting = view?.status === 'WAITING' || view?.status === 'SENDING';
  useEffect(() => {
    if (!waiting || waits >= STOP_WAITING_AFTER) return;
    const timer = window.setTimeout(() => { void load().finally(() => { if (live.current) setWaits(count => count + 1); }); }, CHECK_EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [waiting, waits, load]);
  useEffect(() => { if (open && view && !shown.current) { shown.current = true; box.current?.scrollIntoView({ block: 'start' }); } }, [open, view]);

  if (!view) return failed && open ? <p role="alert">Could not load the tax invoice. <button type="button" className="button button-light" onClick={() => void load()}>Try again</button></p> : null;
  const { connection, registered } = view, settings = connectionSettingsPath('DIGITAX');
  if (!registered && (voided || (!connection && !view.canConnect))) return null;
  const heading = <h3>Tax invoice</h3>;
  if (registered) return <section className="panel form-stack" ref={box} aria-label="Tax invoice">{heading}
    <p role="status"><b>{registered.test ? 'Accepted by ZRA’s test system.' : 'Registered with ZRA.'}</b> Receipt {registered.receiptNumber}, {when(registered.registeredAt)}. It prints on the customer’s copy.</p>
    {registered.test && <p className="muted">This was practice. It doesn’t count as a real tax invoice.</p>}
    {registered.taxDiffers && <p role="alert">ZRA worked out VAT of {registered.tax.toFixed(2)}, which is not the same as this invoice. Ask your accountant before you give it to the customer.</p>}
    {view.locked && <p className="muted">This invoice can’t be changed, credited or voided here any more. Ask your accountant how to correct it with ZRA.</p>}
    {registered.receiptUrl && <div className="connection-actions"><a className="button button-light" href={registered.receiptUrl} target="_blank" rel="noopener noreferrer">See it at ZRA</a></div>}
  </section>;
  if (!connection) return <section className="panel form-stack" ref={box} aria-label="Tax invoice">{heading}<p className="muted">Connect your DigiTax account to send this invoice to ZRA from here.</p><div className="connection-actions"><Link className="button button-light" to={settings}>Connect DigiTax</Link></div></section>;
  if (waiting) return <section className="panel form-stack" ref={box} aria-label="Tax invoice">{heading}
    <p role="status"><b>Sent. Waiting for ZRA’s receipt.</b> {waits >= STOP_WAITING_AFTER ? 'This is taking longer than usual. You can leave this page; it carries on by itself.' : 'This usually takes less than a minute.'} Don’t give the customer a tax invoice until it arrives.</p>
    {connection.problem && <p role="alert">{connection.problem}</p>}
    {waits >= STOP_WAITING_AFTER && <div className="connection-actions"><button type="button" className="button button-light" onClick={() => { setWaits(0); void load(); }}>Check again</button></div>}
  </section>;

  const typedTpin = tpin ?? view.customer.tpin ?? '', typedRate = rate ?? (view.exchangeRate ? String(view.exchangeRate) : ''), missing = view.lines.filter(line => !line.ready).length;
  const send = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setProblem('');
    try {
      const next = await sendTaxInvoice(invoiceId, { ...(view.customer.canEdit && tpin !== null ? { tpin: tpin.trim() } : {}), ...(view.needsExchangeRate ? { exchangeRate: Number(typedRate) } : {}) });
      setWaits(0); take(next); toast.success('Sent. Waiting for ZRA.');
    } catch (error) { if (live.current) setProblem(said(error)); }
    finally { if (live.current) setBusy(false); }
  };
  return <section className="panel form-stack" ref={box} aria-label="Tax invoice">{heading}
    {connection.test && <p className="muted">DigiTax is connected to a test business, so this is practice and doesn’t count with ZRA.</p>}
    {view.problem && <p role="alert">{view.problem}</p>}
    {connection.needsKey && <><p role="alert">{connection.problem}</p>{view.canConnect && <div className="connection-actions"><Link className="button button-dark" to={settings}>Fix DigiTax</Link></div>}</>}
    {view.blocked ? <p className="muted">{view.blocked}</p> : <>
      <ul className="tax-lines">{view.lines.map(line => <LineDetails key={line.lineNumber + ':' + line.classCode + line.vat + line.unit + line.origin} line={line} view={view} save={async details => take(await saveTaxLine(invoiceId, line.lineNumber, details))}/>)}</ul>
      {view.canSend && <form className="form-stack" onSubmit={event => void send(event)}>
        <label className="field-wrap"><span className="field-label">{view.customer.name}’s TPIN (businesses need it to claim VAT)</span><input className="field" inputMode="numeric" pattern="\d{10}" title="A TPIN has 10 digits" value={typedTpin} disabled={!view.customer.canEdit} onChange={event => setTpin(event.target.value.replace(/\D/g, '').slice(0, 10))}/>
          <small className="muted">{view.customer.canEdit ? 'Leave it empty for a customer without one. It is kept with the customer.' : 'Someone who can edit customers can add it.'}</small></label>
        {view.needsExchangeRate && <label className="field-wrap"><span className="field-label">Kwacha for one {view.needsExchangeRate} today</span><input className="field" type="number" min="0.0001" step="any" required value={typedRate} onChange={event => setRate(event.target.value)}/></label>}
        {problem && <p role="alert">{problem}</p>}
        <div className="connection-actions"><button className="button button-dark" disabled={busy || missing > 0 || connection.needsKey}>{busy ? 'Sending…' : view.status === 'NEEDS_ATTENTION' ? 'Send again' : 'Send to ZRA'}</button></div>
        {missing > 0 && <p className="muted">{missing === 1 ? 'One line needs details first.' : missing + ' lines need details first.'}</p>}
      </form>}
    </>}
  </section>;
}
