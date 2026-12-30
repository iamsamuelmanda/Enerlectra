import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, Boxes, MapPin, Search } from 'lucide-react';
import {
  createStockLocation, createStockProduct, findStockUnits, getStockSummary, getVisitStockParts, importStock, listStockMovements, recordStockMovement,
  type Site, type StockImportResult, type StockLocation, type StockMovement, type StockMovementType, type StockProduct, type StockUnit, type VisitStockParts,
} from '@/lib/operational-api';
import StockOperations from './StockOperations';
import { parseStockCsv, stockHeadings, stockImportId, type StockImportOptions, type StockSheet } from '@/lib/stock-import-csv';
import { openSpreadsheet } from '@/lib/open-spreadsheet';

// Stock: what you hold, where it is, and every movement (migration 238).
const movementLabels: Record<StockMovementType, string> = {
  RECEIVE: 'Receive from a supplier', TRANSFER: 'Move between locations', ISSUE: 'Issue to a job or customer',
  RETURN: 'Return into stock', ADJUST_IN: 'Count correction: add', ADJUST_OUT: 'Count correction: remove', WRITE_OFF: 'Write off',
};
const pastLabels: Record<StockMovementType, string> = {
  RECEIVE: 'Received', TRANSFER: 'Moved', ISSUE: 'Issued', RETURN: 'Returned', ADJUST_IN: 'Count added', ADJUST_OUT: 'Count removed', WRITE_OFF: 'Written off',
};
const locationTypeLabels: Record<string, string> = { WAREHOUSE: 'Warehouse', SHOP: 'Shop', VEHICLE: 'Vehicle', SITE_STORE: 'Site store', OTHER: 'Other' };
const unitStatusLabels: Record<string, string> = { IN_STOCK: 'In stock', ISSUED: 'Issued', INSTALLED: 'Installed', FAULTY: 'Faulty, kept apart', WRITTEN_OFF: 'Written off' };
const referenceLabels: Record<string, string> = { SUPPLIER: 'Supplier or delivery note', CUSTOMER: 'Customer', OTHER: 'Other reference' };

function Field({ label, value, onChange, type = 'text', required = false, placeholder }: { label: string; value: string; onChange: (v: string) => void; type?: string; required?: boolean; placeholder?: string }) {
  return <label className="field-wrap"><span className="field-label">{label}{required ? ' *' : ''}</span><input className="field" type={type} value={value} required={required} placeholder={placeholder} onChange={event => onChange(event.target.value)} step={type === 'number' ? 'any' : undefined} min={type === 'number' ? 0 : undefined}/></label>;
}
const quantityText = (value: number | string, unit: string) => Number(value).toLocaleString() + (unit && unit !== 'each' ? ' ' + unit : '');

export default function StockWorkspace({ permissions, sites, customers }: { permissions: string[]; sites: Site[]; customers: { id: string; name: string }[] }) {
  const [products, setProducts] = useState<StockProduct[]>([]);
  const [locations, setLocations] = useState<StockLocation[]>([]);
  const [faulty, setFaulty] = useState<{ productId: string; locationId: string; quantity: number }[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [selectedProductId, setSelectedProductId] = useState('');
  // New product
  const [sku, setSku] = useState(''); const [name, setName] = useState(''); const [category, setCategory] = useState(''); const [unit, setUnit] = useState('each');
  const [tracksSerials, setTracksSerials] = useState(false); const [reorderLevel, setReorderLevel] = useState(''); const [unitCost, setUnitCost] = useState(''); const [salePrice, setSalePrice] = useState('');
  // New location
  const [locationName, setLocationName] = useState(''); const [locationType, setLocationType] = useState('WAREHOUSE');
  // Movement
  const [movementType, setMovementType] = useState<StockMovementType>('RECEIVE');
  const [movementProduct, setMovementProduct] = useState(''); const [quantity, setQuantity] = useState('');
  const [fromLocation, setFromLocation] = useState(''); const [toLocation, setToLocation] = useState('');
  const [serials, setSerials] = useState(''); const [condition, setCondition] = useState<'GOOD' | 'FAULTY'>('GOOD');
  const [referenceType, setReferenceType] = useState(''); const [referenceId, setReferenceId] = useState(''); const [referenceText, setReferenceText] = useState('');
  const [installSite, setInstallSite] = useState(''); const [note, setNote] = useState('');
  const [movementId, setMovementId] = useState(() => crypto.randomUUID());
  // Serial lookup
  const [serialSearch, setSerialSearch] = useState(''); const [units, setUnits] = useState<StockUnit[] | null>(null);
  // Spreadsheet import
  const [sheet, setSheet] = useState<StockSheet & { fileName: string; sheetName?: string; source: string; options: StockImportOptions } | null>(null);
  const [importResults, setImportResults] = useState<StockImportResult[] | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const count = (what: 'created' | 'kept' | 'failed') => (importResults ?? []).filter(item => what === 'failed' ? item.error : what === 'kept' ? item.kept : item.product === 'created' && !item.error).length;

  const load = useCallback(async (searchText = query) => {
    setBusy(true); setError('');
    try {
      const [summary, history] = await Promise.all([getStockSummary(searchText), listStockMovements()]);
      setProducts(summary.products); setLocations(summary.locations); setFaulty(summary.faulty || []); setCanWrite(summary.canWrite && permissions.includes('stock.write')); setMovements(history.movements);
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'We couldn’t load your stock. Try again.'); }
    finally { setBusy(false); }
  }, [permissions, query]);
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A finished visit that used parts: each one opens in the form that takes it out, already filled in.
  const [routeParams, setRouteParams] = useSearchParams();
  const partsVisit = routeParams.get('partsVisit');
  const [visitParts, setVisitParts] = useState<VisitStockParts | null>(null);
  const loadVisitParts = useCallback(async (visitId: string) => {
    try {
      const { visit } = await getVisitStockParts(visitId);
      setVisitParts(visit);
      if (!visit) setRouteParams(current => { const next = new URLSearchParams(current); next.delete('partsVisit'); return next; }, { replace: true });
    } catch (partsError) { toast.error(partsError instanceof Error ? partsError.message : 'Could not load the parts used on this visit'); }
  }, [setRouteParams]);
  useEffect(() => { if (partsVisit) void loadVisitParts(partsVisit); else setVisitParts(null); }, [partsVisit, loadVisitParts]);
  const nextPart = visitParts?.parts[0];
  const visitSwap = useMemo(() => visitParts && nextPart?.replacesSerial && nextPart.serialNumber ? { visit: visitParts, part: nextPart } : null, [visitParts, nextPart]);
  useEffect(() => {
    if (!visitParts || !nextPart || visitSwap || !canWrite || busy) return;
    const holding = products.find(product => product.id === nextPart.productId)?.levels.filter(level => level.quantity > 0) ?? [];
    setMovementType('ISSUE'); setMovementProduct(nextPart.productId); setMovementId(crypto.randomUUID());
    setQuantity(nextPart.tracksSerials ? '' : String(nextPart.quantity)); setSerials(nextPart.serialNumber ?? '');
    setFromLocation(nextPart.locationId ?? (holding.length === 1 ? holding[0].locationId : ''));
    setReferenceType('FIELD_VISIT'); setReferenceId(visitParts.visitId); setReferenceText('');
    setInstallSite(nextPart.tracksSerials ? visitParts.siteId ?? '' : '');
    window.requestAnimationFrame(() => document.getElementById('stock-movement-form')?.scrollIntoView({ block: 'start' }));
  }, [visitParts, nextPart, visitSwap, canWrite, busy, products]);

  const productById = useMemo(() => new Map(products.map(product => [product.id, product])), [products]);
  const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);
  const activeLocations = locations.filter(location => location.status === 'ACTIVE');
  const chosen = productById.get(movementProduct);
  const needsFrom = ['TRANSFER', 'ISSUE', 'ADJUST_OUT', 'WRITE_OFF'].includes(movementType);
  const needsTo = ['TRANSFER', 'RECEIVE', 'RETURN', 'ADJUST_IN'].includes(movementType);
  const needsReason = ['ADJUST_IN', 'ADJUST_OUT', 'WRITE_OFF'].includes(movementType);
  const serialList = serials.split(/[\n,]/).map(item => item.trim()).filter(Boolean);
  const lowStock = products.filter(product => product.low);

  const submitProduct = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true);
    try {
      await createStockProduct({ sku, name, category: category || null, unit: unit || 'each', tracksSerials, reorderLevel: reorderLevel === '' ? 0 : Number(reorderLevel), unitCost: unitCost === '' ? null : Number(unitCost), salePrice: salePrice === '' ? null : Number(salePrice) });
      toast.success(name + ' added.');
      setSku(''); setName(''); setCategory(''); setUnit('each'); setTracksSerials(false); setReorderLevel(''); setUnitCost(''); setSalePrice('');
      await load();
    } catch (saveError) { toast.error(saveError instanceof Error ? saveError.message : 'Could not save this product'); }
    finally { setSaving(false); }
  };
  const submitLocation = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true);
    try { await createStockLocation({ name: locationName, locationType }); toast.success(locationName + ' added.'); setLocationName(''); await load(); }
    catch (saveError) { toast.error(saveError instanceof Error ? saveError.message : 'Could not save this location'); }
    finally { setSaving(false); }
  };
  const submitMovement = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true);
    try {
      const reference = ['CUSTOMER', 'FIELD_VISIT'].includes(referenceType) ? { referenceType, referenceId } : referenceType ? { referenceType, referenceText } : {};
      await recordStockMovement({
        id: movementId, productId: movementProduct, movementType, quantity: chosen?.tracks_serials ? serialList.length : Number(quantity),
        ...(needsFrom ? { fromLocationId: fromLocation } : {}), ...(needsTo ? { toLocationId: toLocation } : {}),
        ...(chosen?.tracks_serials ? { serialNumbers: serialList } : {}), ...(movementType === 'RETURN' ? { condition } : {}),
        ...reference, ...(movementType === 'ISSUE' && installSite ? { installAtSiteId: installSite } : {}), ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast.success(pastLabels[movementType] + ' ' + (chosen?.name || 'stock') + '.');
      setMovementId(crypto.randomUUID()); setQuantity(''); setSerials(''); setNote(''); setReferenceText(''); setReferenceId(''); setInstallSite('');
      if (referenceType === 'FIELD_VISIT') { setReferenceType(''); setMovementProduct(''); await loadVisitParts(referenceId); }
      await load();
    } catch (saveError) { toast.error(saveError instanceof Error ? saveError.message : 'Could not record this movement'); }
    finally { setSaving(false); }
  };
  const chooseSheet = async (file: File | undefined) => {
    setImportResults(null);
    if (!file) { setSheet(null); return; }
    try {
      const [{ source, sheetName, rowNumbers }, held] = await Promise.all([openSpreadsheet(file, stockHeadings), getStockSummary('')]);
      const names = new Map(held.locations.map(location => [location.id, location.name]));
      const active = held.locations.filter(location => location.status === 'ACTIVE');
      const options: StockImportOptions = { rowNumbers, defaultLocation: active.length === 0 ? 'Main store' : active.length === 1 ? active[0].name : undefined,
        products: held.products.map(product => ({ sku: product.sku, name: product.name, countedAt: product.levels.map(level => names.get(level.locationId) ?? '') })) };
      setSheet({ fileName: file.name, sheetName, source, options, ...parseStockCsv(source, options) });
    } catch (parseError) { setSheet(null); toast.error(parseError instanceof Error ? parseError.message : 'Could not read this file'); }
  };
  const keepSheetAt = (defaultLocation: string) => setSheet(current => {
    if (!current) return current;
    const options = { ...current.options, defaultLocation: defaultLocation || undefined };
    return { ...current, options, ...parseStockCsv(current.source, options) };
  });
  const runImport = async () => {
    if (!sheet || sheet.problems.length || (sheet.needsLocation && !sheet.options.defaultLocation)) return;
    setSaving(true);
    try {
      const result = await importStock({ importId: await stockImportId(sheet.source), rows: sheet.rows.map(({ counted: _counted, ...row }) => row) });
      setImportResults(result.results); setSheet(null);
      if (result.failed) toast.error(result.failed + ' rows need attention. The others were imported.'); else toast.success('Your stock sheet is in.');
      await load();
    } catch (importError) { toast.error(importError instanceof Error ? importError.message : 'Could not import this spreadsheet'); }
    finally { setSaving(false); }
  };
  const lookUpSerial = async (event: FormEvent) => {
    event.preventDefault();
    try { setUnits((await findStockUnits(serialSearch.trim())).units); }
    catch (lookupError) { toast.error(lookupError instanceof Error ? lookupError.message : 'Could not look up this serial number'); }
  };

  return <div className="form-stack" data-stock-workspace>
    {error && <div className="notice" role="alert"><p>{error}</p><button className="button button-light" type="button" onClick={() => void load()}>Try again</button></div>}
    {lowStock.length > 0 && <div className="notice" role="status"><AlertTriangle size={16}/> <strong>{lowStock.length} {lowStock.length === 1 ? 'product is' : 'products are'} at or below the reorder level:</strong> {lowStock.map(product => product.name).join(', ')}</div>}

    <section className="native-capability-section">
      <header><div><div className="eyebrow">WHAT YOU HOLD</div><h2>Products</h2></div><span className="muted">{products.length} {query ? (products.length === 1 ? 'match' : 'matches') : products.length === 1 ? 'product' : 'products'}</span></header>
      <form className="button-row" role="search" aria-label="Products" onSubmit={event => { event.preventDefault(); setQuery(search.trim()); void load(search.trim()); }}>
        <Field label="Find a product by name or SKU" value={search} onChange={setSearch} placeholder="e.g. PV-450 or inverter"/>
        <button className="button button-dark" type="submit"><Search size={15}/> Search</button>
      </form>
      {busy && products.length === 0 ? <p className="muted" role="status">Loading stock…</p>
        : products.length === 0 ? <div className="form-stack"><p className="muted">{query ? 'No products match this search.' : 'No products yet. Bring in the stock sheet you already use, or add products one by one below.'}</p>{!query && canWrite && !importOpen && <div><button className="button button-dark" type="button" onClick={() => setImportOpen(true)}>Bring in a stock sheet</button></div>}</div>
        : <div className="native-record-list">{products.map(product => <article key={product.id} style={{ flexWrap: 'wrap' }}>
          <Boxes size={18}/>
          <div className="native-record-copy" style={{ flex: '1 1 220px', minWidth: 0 }}><b>{product.name}</b>
            <small>{product.sku}{product.category ? ' · ' + product.category : ''} · {quantityText(product.onHand, product.unit)} on hand{product.low ? ' · Running low' : ''}{product.tracks_serials ? ' · Serial numbers tracked' : ''}{product.status === 'ARCHIVED' ? ' · Archived' : ''}</small>
            {product.levels.length > 0 && <small>{product.levels.map(level => (locationById.get(level.locationId)?.name || 'Location') + ': ' + Number(level.quantity).toLocaleString()).join(' · ')}</small>}
          </div>
          <div className="button-row" style={{ flexWrap: 'wrap' }}><button className="button button-light" type="button" onClick={() => setSelectedProductId(current => current === product.id ? '' : product.id)}>{selectedProductId === product.id ? 'Hide movements' : 'Movements'}</button>
          {canWrite && <button className="button button-light" type="button" onClick={() => { setMovementProduct(product.id); document.getElementById('stock-movement-form')?.scrollIntoView({ behavior: 'smooth' }); }}>Record movement</button>}</div>
        </article>)}</div>}
      {selectedProductId && <div className="panel form-stack" aria-live="polite"><h3>Movements · {productById.get(selectedProductId)?.name}</h3>
        {movements.filter(item => item.product_id === selectedProductId).length === 0 ? <p className="muted">No movements recorded yet.</p>
          : <div className="native-record-list">{movements.filter(item => item.product_id === selectedProductId).map(item => <article key={item.id}><div className="native-record-copy">
            <b>{pastLabels[item.movement_type]} {quantityText(item.quantity, productById.get(item.product_id)?.unit || '')}{item.unit_condition === 'FAULTY' ? ' (faulty)' : ''}</b>
            <small>{item.from_location_id ? 'From ' + (locationById.get(item.from_location_id)?.name || 'a location') + ' ' : ''}{item.to_location_id ? 'to ' + (locationById.get(item.to_location_id)?.name || 'a location') + ' ' : ''}· {new Date(item.created_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}{item.reference_text ? ' · ' + item.reference_text : ''}{item.site_id ? ' · Installed at ' + (sites.find(site => site.id === item.site_id)?.name || 'a site') : ''}</small>
            {item.serial_numbers.length > 0 && <small>Serial numbers: {item.serial_numbers.join(', ')}</small>}
            {item.note && <small>{item.note}</small>}
          </div></article>)}</div>}
      </div>}
    </section>

    {canWrite && <details open={importOpen} onToggle={event => setImportOpen(event.currentTarget.open)}><summary>Import from a spreadsheet</summary><div className="panel form-stack">
      <p className="muted">Choose the stock sheet you already use. Enerlectra finds the products, prices and counts in it, and shows you before anything is saved.</p>
      <label className="field-wrap"><span className="field-label">Excel or CSV file</span><input className="field" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={event => void chooseSheet(event.target.files?.[0])}/></label>
      {sheet && <>
        <p><strong>{sheet.rows.length} {sheet.rows.length === 1 ? 'product' : 'products'}</strong> found in {sheet.fileName}{sheet.sheetName ? ', sheet ' + sheet.sheetName : ''}</p>
        {sheet.unknownColumns.length > 0 && <p className="muted">Not imported: {sheet.unknownColumns.join(', ')}</p>}
        {sheet.needsLocation && <label className="field-wrap"><span className="field-label">Where is this stock kept?</span><select className="field" value={sheet.options.defaultLocation ?? ''} onChange={event => keepSheetAt(event.target.value)}>
          {activeLocations.length === 0 ? <option value="Main store">Main store</option> : <><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.name}>{location.name}</option>)}</>}</select></label>}
        {sheet.alreadyCounted > 0 && <p className="muted">{sheet.alreadyCounted} {sheet.alreadyCounted === 1 ? 'product is' : 'products are'} already counted in Enerlectra. {sheet.alreadyCounted === 1 ? 'Its count stays' : 'Their counts stay'} as {sheet.alreadyCounted === 1 ? 'it is' : 'they are'}.</p>}
        {sheet.problems.length > 0 ? <div className="notice" role="alert"><ul>{sheet.problems.slice(0, 8).map(problem => <li key={problem}>{problem}</li>)}</ul><p>{sheet.problems.length > 8 ? '…and ' + (sheet.problems.length - 8) + ' more. ' : ''}Correct this in your sheet, then choose the file again. Nothing has been saved yet.</p></div>
          : <><div className="native-record-list">{sheet.rows.slice(0, 5).map((row, index) => <article key={index}><div className="native-record-copy"><b>{row.name || row.sku}</b><small>{row.counted ? 'Already counted here' : Number(row.quantity) > 0 ? row.quantity + (row.location ? ' at ' + row.location : ' in stock') : 'None in stock'}{row.serialNumbers ? ' · ' + row.serialNumbers.length + ' serial numbers' : ''}{row.salePrice ? ' · sells at ' + row.salePrice : ''}</small></div></article>)}</div>
            {sheet.rows.length > 5 && <p className="muted">…and {sheet.rows.length - 5} more</p>}</>}
        <button className="button button-dark" type="button" disabled={saving || sheet.problems.length > 0 || (sheet.needsLocation && !sheet.options.defaultLocation)} onClick={() => void runImport()}>{saving ? 'Importing…' : 'Import ' + sheet.rows.length + ' products'}</button>
      </>}
      {importResults && <div className="native-record-list" aria-live="polite">{importResults.filter(item => item.error).map(item => <article key={item.row}><div className="native-record-copy"><b>{item.sku || 'Row ' + item.row}</b><small>{item.error}</small></div></article>)}
        <p>{[count('created') + ' added', count('kept') ? count('kept') + ' kept the count already here' : '', count('failed') ? count('failed') + ' need attention' : ''].filter(Boolean).join(' · ')}</p></div>}
    </div></details>}

    <StockOperations permissions={permissions} products={products} locations={locations} faulty={faulty} visitSwap={visitSwap} onChanged={() => { void load(); if (partsVisit) void loadVisitParts(partsVisit); }}/>

    {canWrite && <section className="native-capability-section" id="stock-movement-form">
      <header><div><div className="eyebrow">EVERY CHANGE IS RECORDED</div><h2>Record a stock movement</h2></div></header>
      {products.length === 0 || activeLocations.length === 0 ? <p className="muted">Add at least one product and one location first.</p> :
      <form className="panel form-stack" onSubmit={submitMovement}>
        {visitParts && nextPart && !visitSwap && <p className="notice" role="status">Filled in from the visit report for {visitParts.title}{visitParts.parts.length > 1 ? ' (' + visitParts.parts.length + ' parts to go)' : ''}. Check it, then save.</p>}
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">What happened *</span><select className="field" value={movementType} onChange={event => setMovementType(event.target.value as StockMovementType)}>{(Object.keys(movementLabels) as StockMovementType[]).map(key => <option key={key} value={key}>{movementLabels[key]}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Product *</span><select className="field" required value={movementProduct} onChange={event => setMovementProduct(event.target.value)}><option value="">Choose a product</option>{products.filter(product => product.status === 'ACTIVE' || !['RECEIVE', 'ADJUST_IN'].includes(movementType)).map(product => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select></label>
        </div>
        <div className="two-fields">
          {needsFrom && <label className="field-wrap"><span className="field-label">From *</span><select className="field" required value={fromLocation} onChange={event => setFromLocation(event.target.value)}><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
          {needsTo && <label className="field-wrap"><span className="field-label">{movementType === 'TRANSFER' ? 'To *' : 'Into *'}</span><select className="field" required value={toLocation} onChange={event => setToLocation(event.target.value)}><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
        </div>
        {chosen?.tracks_serials
          ? <label className="field-wrap"><span className="field-label">Serial numbers * <small className="muted">(one per line; {serialList.length} entered)</small></span><textarea className="field" rows={3} required value={serials} onChange={event => setSerials(event.target.value)}/></label>
          : <Field label={'Quantity' + (chosen ? ' (' + chosen.unit + ')' : '')} type="number" value={quantity} onChange={setQuantity} required/>}
        {movementType === 'RETURN' && <label className="field-wrap"><span className="field-label">Condition</span><select className="field" value={condition} onChange={event => setCondition(event.target.value as 'GOOD' | 'FAULTY')}><option value="GOOD">Good, back into usable stock</option><option value="FAULTY">Faulty, keep apart</option></select></label>}
        {movementType === 'ISSUE' && chosen?.tracks_serials && <label className="field-wrap"><span className="field-label">Installed at a site (registers each unit as equipment)</span><select className="field" value={installSite} onChange={event => setInstallSite(event.target.value)}><option value="">Not installed yet</option>{sites.filter(site => site.status === 'ACTIVE').map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>}
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">{movementType === 'ISSUE' && !installSite ? 'For *' : 'Reference'}</span><select className="field" required={movementType === 'ISSUE' && !installSite} value={referenceType} onChange={event => setReferenceType(event.target.value)}><option value="">None</option>{referenceType === 'FIELD_VISIT' && <option value="FIELD_VISIT">Site visit{visitParts ? ': ' + visitParts.title : ''}</option>}{Object.entries(referenceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          {referenceType === 'CUSTOMER' ? <label className="field-wrap"><span className="field-label">Customer *</span><select className="field" required value={referenceId} onChange={event => setReferenceId(event.target.value)}><option value="">Choose a customer</option>{customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
            : referenceType && referenceType !== 'FIELD_VISIT' ? <Field label="Reference *" value={referenceText} onChange={setReferenceText} required placeholder="e.g. Delivery note 2291"/> : null}
        </div>
        <Field label={needsReason ? 'Reason *' : 'Note'} value={note} onChange={setNote} required={needsReason} placeholder={needsReason ? 'e.g. Counted 27 on the shelf; one cracked' : ''}/>
        <button className="button button-dark" disabled={saving || !movementProduct}>{saving ? 'Saving…' : 'Record movement'}</button>
      </form>}
    </section>}

    <section className="native-capability-section">
      <header><div><div className="eyebrow">TRACE A UNIT</div><h2>Find a serial number</h2></div></header>
      <form className="button-row" role="search" aria-label="Serial numbers" onSubmit={lookUpSerial}><Field label="Serial number" value={serialSearch} onChange={setSerialSearch} required/><button className="button button-dark" type="submit">Find</button></form>
      {units && (units.length === 0 ? <p className="muted">No unit with this serial number is in your stock records.</p> : <div className="native-record-list">{units.map(item => <article key={item.id}><div className="native-record-copy"><b>{item.serial_number} · {productById.get(item.product_id)?.name || 'Product'}</b><small>{unitStatusLabels[item.status] || item.status}{item.location_id ? ' at ' + (locationById.get(item.location_id)?.name || 'a location') : ''}{item.asset_id ? ' · Registered as equipment' : ''} · Updated {new Date(item.updated_at).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div></article>)}</div>)}
    </section>

    <section className="native-capability-section">
      <header><div><div className="eyebrow">WHERE STOCK IS KEPT</div><h2>Locations</h2></div><span className="muted">{locations.length}</span></header>
      {locations.length === 0 ? <p className="muted">No locations yet. Add a warehouse, shop or vehicle.</p> : <div className="native-record-list">{locations.map(location => <article key={location.id}><MapPin size={18}/><div className="native-record-copy"><b>{location.name}</b><small>{locationTypeLabels[location.location_type] || location.location_type}{location.status === 'ARCHIVED' ? ' · Archived' : ''}</small></div></article>)}</div>}
    </section>

    {canWrite && <div className="two-fields">
      <details><summary>Add a product</summary><form className="panel form-stack" onSubmit={submitProduct}>
        <div className="two-fields"><Field label="SKU" value={sku} onChange={setSku} required placeholder="e.g. PV-450"/><Field label="Name" value={name} onChange={setName} required placeholder="e.g. 450 W mono panel"/></div>
        <div className="two-fields"><Field label="Category" value={category} onChange={setCategory} placeholder="e.g. Solar panel"/><Field label="Unit" value={unit} onChange={setUnit}/></div>
        <div className="two-fields"><Field label="Reorder when at or below" type="number" value={reorderLevel} onChange={setReorderLevel}/><Field label="Unit cost (ZMW)" type="number" value={unitCost} onChange={setUnitCost}/></div>
        <Field label="Sale price (ZMW)" type="number" value={salePrice} onChange={setSalePrice}/>
        <label className="checkbox-row"><input type="checkbox" checked={tracksSerials} onChange={event => setTracksSerials(event.target.checked)}/> Each unit has a serial number (inverters, batteries, home systems)</label>
        <button className="button button-dark" disabled={saving}>Save product</button>
      </form></details>
      <details><summary>Add a location</summary><form className="panel form-stack" onSubmit={submitLocation}>
        <Field label="Name" value={locationName} onChange={setLocationName} required placeholder="e.g. Lusaka warehouse or Van 2"/>
        <label className="field-wrap"><span className="field-label">Type</span><select className="field" value={locationType} onChange={event => setLocationType(event.target.value)}>{Object.entries(locationTypeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <button className="button button-dark" disabled={saving}>Save location</button>
      </form></details>
    </div>}
  </div>;
}
