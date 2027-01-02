import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiGet,apiPost,getActiveOrganizationId,type ApiWriteScope } from '@/lib/api';
import { supabase } from '@/lib/supabase';
import SupplierBills from './SupplierBills';
import { getQuoteStockAvailability } from './QuoteStockHolds';
import toast from 'react-hot-toast';
import {
  changeStockCount, createParty, createPartyRelationship, getQuote, getMarketPurchaseOffer, prepareMarketPurchaseOffer, listParties, listPurchaseOrders, listStockCounts, receivePurchaseOrder, recordMarketPurchaseCost, recordFaultyOutcome, recordStockCountLine,
  savePurchaseOrder, setPurchaseOrderStatus, startStockCount, swapStockUnit,
  type Party, type PurchaseOrder, type VisitStockParts, type VisitStockPart, type MarketPurchaseOffer, type StockCount, type StockLocation, type StockProduct,
} from '@/lib/operational-api';

// Buying, stock-taking and faulty stock are separate jobs (migration 242):
// ordering needs purchasing access, receiving and counting need stock access,
// and a count is approved by someone other than the counter.
const orderStatus: Record<string, string> = { DRAFT: 'Draft', ORDERED: 'Ordered', PARTLY_RECEIVED: 'Partly received', RECEIVED: 'Received', CLOSED: 'Closed short', CANCELLED: 'Cancelled' };
const arrivalLabel:Record<string,string>={SCOPE_CHANGED:'Purchase quantity or currency changed; cannot compare the original promise.',NOT_COMPLETE:'Waiting for the full stock receipt.',RECEIPT_DATE_UNVERIFIED:'Full receipt date could not be established.',RECEIPT_RECORDED_ON_TIME:'Full stock receipt was recorded on or before the promised date.',RECEIPT_RECORDED_LATE:'Full stock receipt was recorded after the promised date.'};
type CostDoc={id:string;original_filename:string;sha256:string|null;status:string;uploaded_at:string|null};
type CostForm={order:PurchaseOrder;id:string;documentId:string;amount:string;reference:string;correctionReason:string;confirmed:boolean};
const countStatus: Record<string, string> = { OPEN: 'Counting', SUBMITTED: 'Waiting for approval', APPROVED: 'Approved', CANCELLED: 'Cancelled' };
const serialsOf = (text: string) => text.split(/[\n,;]/).map(item => item.trim()).filter(Boolean);
type Props = { permissions: string[]; products: StockProduct[]; locations: StockLocation[]; faulty: { productId: string; locationId: string; quantity: number }[]; visitSwap?: { visit: VisitStockParts; part: VisitStockPart } | null; onChanged: () => void };

export default function StockOperations({ permissions, products, locations, faulty, visitSwap = null, onChanged }: Props) {
  const fromVisit = visitSwap?.visit;
  const canOrder = permissions.includes('purchasing.write'), canStock = permissions.includes('stock.write');
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [counts, setCounts] = useState<StockCount[]>([]);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [supplierList, setSupplierList] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [newSupplier, setNewSupplier] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const productName = (id: string) => products.find(product => product.id === id)?.name || 'Product';
  const locationName = (id: string) => locations.find(location => location.id === id)?.name || 'Location';
  const activeLocations = locations.filter(location => location.status === 'ACTIVE');
  const loadSuppliers = useCallback(async () => {
    if (!canOrder || !permissions.includes('relationship.read')) { setSupplierList('ready'); return; }
    setSupplierList(current => current === 'ready' ? current : 'loading');
    try {
      const results = await Promise.all([listParties(), listParties('', '', 'SUPPLIER')]);
      setSuppliers([...new Map(results.flatMap(result => result.parties || []).map(party => [party.id, party])).values()]); setSupplierList('ready');
    } catch { setSupplierList(current => current === 'ready' ? current : 'failed'); }
  }, [canOrder, permissions]);
  const load = useCallback(async () => {
    setError('');
    // Side by side: the order form waits for the supplier list, so it should not also wait for orders and counts.
    const suppliersLoaded = loadSuppliers();
    try {
      const [orderResult, countResult] = await Promise.all([
        permissions.includes('purchasing.read') || permissions.includes('stock.read') ? listPurchaseOrders() : Promise.resolve({ orders: [] as PurchaseOrder[] }),
        listStockCounts(),
      ]);
      setOrders(orderResult.orders); setCounts(countResult.counts); setLoaded(true);
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'Could not load buying and counts'); }
    await suppliersLoaded;
  }, [loadSuppliers, permissions]);
  useEffect(() => { void load(); }, [load]);
  const run = async <Saved,>(work: () => Promise<Saved>, success: string | ((saved: Saved) => string), after?: () => void) => {
    setBusy(true);
    try { const saved = await work(); toast.success(typeof success === 'string' ? success : success(saved)); after?.(); await load(); onChanged(); }
    catch (runError) { toast.error(runError instanceof Error ? runError.message : 'Could not save'); }
    finally { setBusy(false); }
  };

  // New purchase order
  const [supplierId, setSupplierId] = useState(''); const [expectedOn, setExpectedOn] = useState('');
  const [poLines, setPoLines] = useState([{ productId: '', quantity: '', unitCost: '' }]);
  const [orderRequest, setOrderRequest] = useState(() => crypto.randomUUID());
  const [orderNotes, setOrderNotes] = useState('');
  const [params, setParams] = useSearchParams();
  const fromQuote = params.get('fromQuote');
  const organizationId = getActiveOrganizationId();
  const orderDetails = useRef<HTMLDetailsElement>(null);
  const canReadQuote = permissions.includes('sales.read');
  const [sourceQuote, setSourceQuote] = useState<{id: string; number: string; organizationId: ReturnType<typeof getActiveOrganizationId>} | null>(null);
  const [quoteReviewStatus, setQuoteReviewStatus] = useState('');
  const marketOfferId=params.get('marketOffer');
  const [marketOffer,setMarketOffer]=useState<MarketPurchaseOffer|null>(null);
  const [marketError,setMarketError]=useState('');
  const [marketProduct,setMarketProduct]=useState('');
  const [marketSupplier,setMarketSupplier]=useState('');
  const [marketConfirmed,setMarketConfirmed]=useState(false);
  const [marketRequest,setMarketRequest]=useState(()=>crypto.randomUUID());
  const [marketScope,setMarketScope]=useState<ApiWriteScope|null>(null);
  useEffect(()=>{
    setMarketOffer(null);setMarketError('');setMarketProduct('');setMarketSupplier('');setMarketConfirmed(false);setMarketRequest(crypto.randomUUID());setMarketScope(null);
    if(!marketOfferId||!canOrder)return;
    let active=true;setMarketError('Checking the supplier offer…');
    void (async()=>{
      const {data}=await supabase.auth.getSession();
      if(!data.session?.user.id||!organizationId)throw new Error('Sign in to the business that will purchase the equipment.');
      const scope={userId:data.session.user.id,organizationId};
      const result=await getMarketPurchaseOffer(marketOfferId,scope);
      if(!active||result.organizationId!==organizationId||getActiveOrganizationId()!==organizationId)return;
      setMarketOffer(result.offer);setMarketScope(scope);setMarketError('');
    })().catch(err=>{if(active)setMarketError(err instanceof Error?err.message:'Could not load the Market offer');});
    return()=>{active=false;};
  },[marketOfferId,canOrder,organizationId]);
  // Suppliers, and contacts saved without any role. Customers and other known roles are left out.
  // One already chosen, such as a Market supplier, stays visible.
  const isSupplier = (party: Party) => {
    const roles = (party.relationships ?? []).filter(link => link.status === 'ACTIVE');
    return roles.length === 0 || roles.some(link => link.type?.key === 'SUPPLIER');
  };
  const supplierChoices = suppliers.filter(party => isSupplier(party) || party.id === supplierId);
  const canAddSupplier = permissions.includes('relationship.write');
  const addSupplier = () => run(async () => {
    const { party } = await createParty({ partyKind: 'ORGANIZATION', displayName: newSupplier.trim() });
    await createPartyRelationship(party.id, { relationshipType: 'SUPPLIER' });
    await load();
    setSupplierId(party.id); setNewSupplier('');
  }, 'Supplier added.');
  // A product running low opens the order form with the last supplier and price, and enough to deliver what is sold and be clear of the reorder level.
  const orderProduct = params.get('orderProduct');
  useEffect(() => {
    if (!orderProduct || !loaded || !products.length) return;
    const product = products.find(item => item.id === orderProduct && item.status === 'ACTIVE');
    if (product && canOrder) {
      const last = orders.find(order => order.status !== 'CANCELLED' && order.lines.some(line => line.product_id === product.id));
      const coming = orders.filter(order => ['DRAFT', 'ORDERED', 'PARTLY_RECEIVED'].includes(order.status)).flatMap(order => order.lines).filter(line => line.product_id === product.id)
        .reduce((sum, line) => sum + Math.max(0, Number(line.quantity_ordered) - Number(line.quantity_received || 0)), 0);
      const quantity = Math.max(1, Math.ceil(Number((2 * Number(product.reorder_level || 0) + Number(product.sold || 0) - Number(product.onHand) - coming).toFixed(3))));
      setSupplierId(last?.supplier_party_id ?? ''); setSourceQuote(null);
      setPoLines([{ productId: product.id, quantity: String(quantity), unitCost: String(last?.lines.find(line => line.product_id === product.id)?.unit_cost ?? product.unit_cost ?? '') }]);
      if (orderDetails.current) { orderDetails.current.open = true; orderDetails.current.scrollIntoView({ block: 'center' }); }
    }
    setParams(current => { const next = new URLSearchParams(current); next.delete('orderProduct'); return next; }, { replace: true });
  }, [orderProduct, loaded, products]); // eslint-disable-line react-hooks/exhaustive-deps
  const linkedOrder = params.get('purchaseOrderId');
  useEffect(() => {
    if (!linkedOrder || !loaded || !products.length) return;
    const order = orders.find(item => item.id === linkedOrder);
    if (order) {
      if (canStock && ['ORDERED', 'PARTLY_RECEIVED'].includes(order.status)) {
        setReceiving(order); setReceiveSerials({}); setReceiptRequest(crypto.randomUUID());
        if (activeLocations.length === 1) setReceiveLocation(activeLocations[0].id);
        setReceiveQty(Object.fromEntries(order.lines.filter(line => !products.find(product => product.id === line.product_id)?.tracks_serials)
          .map(line => [line.line_number, String(Number(line.quantity_ordered) - Number(line.quantity_received))])));
      }
      window.requestAnimationFrame(() => (document.getElementById('receive-order') ?? document.getElementById('purchase-order-' + order.id))?.scrollIntoView({ block: 'center' }));
    }
    setParams(current => { const next = new URLSearchParams(current); next.delete('purchaseOrderId'); return next; }, { replace: true });
  }, [linkedOrder, loaded, products]); // eslint-disable-line react-hooks/exhaustive-deps
  // A technician fitted a new unit in place of a faulty one: both sides of the swap are filled in.
  const swapDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!visitSwap) return;
    setSwap({ productId: visitSwap.part.productId, faultySerial: visitSwap.part.replacesSerial ?? '', replacementSerial: visitSwap.part.serialNumber ?? '',
      fromLocationId: visitSwap.part.locationId ?? '', returnLocationId: visitSwap.part.locationId ?? '' });
    if (swapDetails.current) { swapDetails.current.open = true; swapDetails.current.scrollIntoView({ block: 'center' }); }
  }, [visitSwap]);
  const validMarketSuppliers=marketOffer?suppliers.filter(p=>p.email?.trim().toLowerCase()===marketOffer.supplierEmail.trim().toLowerCase()):[];
  const clearMarket=()=>setParams(current=>{const next=new URLSearchParams(current);next.delete('marketOffer');return next;},{replace:true});

  const [preparing, setPreparing] = useState(false);
  useEffect(() => {
    if (!fromQuote || !canOrder || !canReadQuote) return;
    let active = true;
    setPreparing(true);
    setSourceQuote(null);
    setPoLines([{productId:'',quantity:'',unitCost:''}]);
    setQuoteReviewStatus('Checking the saved quote and current stock…');
    void (async () => {
      try {
        const { quote, lines } = await getQuote(fromQuote);
        if (quote.status !== 'DRAFT') throw new Error('Only a saved draft quote can be used to prepare a shortage order here. Review stock held for sent or accepted quotes first.');
        const required = new Map<string, number>();
        for (const line of lines) {
          const quantity = Number(line.quantity);
          if (line.product_id && Number.isFinite(quantity) && quantity > 0) required.set(line.product_id, (required.get(line.product_id) ?? 0) + quantity);
        }
        const availability = await getQuoteStockAvailability([...required.keys()]);
        const proposed: typeof poLines = [];
        let unknown = 0;
        for (const [productId, quantity] of required) {
          const levels = availability.levels.filter(level => level.product_id === productId);
          const valid = levels.length > 0 && levels.every(level => level.available != null && String(level.available).trim() !== '' && Number.isFinite(Number(level.available)) && Number(level.available) >= 0
            && Number.isFinite(Date.parse(level.checked_at)) && Date.now() - Date.parse(level.checked_at) <= 10 * 60_000);
          if (!valid) { unknown++; continue; }
          const available = levels.reduce((sum, level) => sum + Number(level.available), 0);
          const shortage = Math.round(Math.max(0, quantity - available) * 1000) / 1000;
          if (shortage > 0) proposed.push({ productId, quantity: String(shortage), unitCost: '' });
        }
        if (!active || getActiveOrganizationId() !== organizationId) return;
        if (!proposed.length) {
          setQuoteReviewStatus(unknown ? 'No confirmed shortage could be calculated. Some stock readings are missing or stale; check stock before ordering.' : 'No shortage found in the current stock readings.');
          return;
        }
        setSourceQuote({id: quote.id, number: quote.quote_number, organizationId});
        setPoLines(proposed);
        setSupplierId(''); setExpectedOn(''); setOrderNotes('');
        setQuoteReviewStatus('Shortages from ' + quote.quote_number + ' are ready to review. Choose a supplier and confirm their cost and expected delivery before saving a draft.' + (unknown ? ' Items with missing or stale stock were not added.' : ''));
        if (orderDetails.current) { orderDetails.current.open = true; orderDetails.current.scrollIntoView({block:'start'}); }
      } catch (err) {
        if (active) setQuoteReviewStatus(err instanceof Error ? err.message : 'Could not prepare shortages from the quote.');
      } finally { if (active) setPreparing(false); }
    })();
    return () => { active = false; };
  }, [fromQuote, canOrder, organizationId, canReadQuote]);

  // Actual Market outcomes use the existing document store, not a second file or expense ledger.
  const [costForm,setCostForm]=useState<CostForm|null>(null);
  const [costScope,setCostScope]=useState<ApiWriteScope|null>(null);
  const [costDocs,setCostDocs]=useState<CostDoc[]>([]);
  const [costLoading,setCostLoading]=useState(false);
  const [costUploading,setCostUploading]=useState(false);
  useEffect(()=>{setCostForm(null);setCostScope(null);setCostDocs([]);},[organizationId]);
  const eligibleDocs=(docs:CostDoc[])=>docs.filter(d=>d.uploaded_at&&d.sha256&&['STORED','EXTRACTION_QUEUED','EXTRACTED','REVIEW_REQUIRED','APPROVED'].includes(d.status));
  async function openCost(order:PurchaseOrder){
    if(!order.marketOutcome?.canRecordCost||!organizationId)return;
    setCostLoading(true);
    try{
      const {data}=await supabase.auth.getSession();if(!data.session?.user.id||getActiveOrganizationId()!==organizationId)throw new Error('Sign in to the correct business.');
      const scope={userId:data.session.user.id,organizationId};
      const r=await apiGet<{documents:CostDoc[];organizationId:string}>('/evidence/documents',scope);
      if(r.organizationId!==organizationId||getActiveOrganizationId()!==organizationId)return;
      const actual=order.marketOutcome.actualCost;
      setCostDocs(eligibleDocs(r.documents));setCostScope(scope);
      setCostForm({order,id:crypto.randomUUID(),documentId:actual?.evidenceDocumentId??'',amount:actual?String(actual.total):'',reference:actual?.reference??'',correctionReason:'',confirmed:false});
    }catch(e){toast.error(e instanceof Error?e.message:'Could not open cost evidence');}finally{setCostLoading(false);}
  }
  async function uploadCostDoc(file:File){
    if(!costScope||!costForm||getActiveOrganizationId()!==costScope.organizationId)return;
    const scope=costScope,orderId=costForm.order.id;
    setCostUploading(true);
    try{
      if(file.size<1||file.size>20*1024*1024)throw new Error('Choose a document from 1 byte to 20 MB.');
      const mime=file.type||(/\.pdf$/i.test(file.name)?'application/pdf':/\.png$/i.test(file.name)?'image/png':/\.jpe?g$/i.test(file.name)?'image/jpeg':'');
      if(!['application/pdf','image/png','image/jpeg'].includes(mime))throw new Error('Choose a PDF, JPG or PNG document.');
      const intent=await apiPost<{documentId:string;path:string;token:string;bucket:string}>('/evidence/documents/upload-intents',{filename:file.name,mimeType:mime,byteSize:file.size},scope);
      if(getActiveOrganizationId()!==scope.organizationId)throw new Error('Business changed. Review the source again.');
      const {error:uploadError}=await supabase.storage.from(intent.bucket).uploadToSignedUrl(intent.path,intent.token,file,{contentType:mime,upsert:false});
      if(uploadError)throw uploadError;
      await apiPost('/evidence/documents/'+encodeURIComponent(intent.documentId)+'/complete',{},scope);
      const r=await apiGet<{documents:CostDoc[];organizationId:string}>('/evidence/documents',scope);
      if(r.organizationId!==scope.organizationId||getActiveOrganizationId()!==scope.organizationId)return;
      const docs=eligibleDocs(r.documents);setCostDocs(docs);
      setCostForm(f=>f?.order.id===orderId?{...f,documentId:docs.some(d=>d.id===intent.documentId)?intent.documentId:'',confirmed:false}:f);
      toast.success('Source document uploaded. Review the total before recording.');
    }catch(e){toast.error(e instanceof Error?e.message:'Could not upload source document');}finally{setCostUploading(false);}
  }
  // Receiving
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null); const [receiveLocation, setReceiveLocation] = useState('');
  const [receiveQty, setReceiveQty] = useState<Record<number, string>>({}); const [receiveSerials, setReceiveSerials] = useState<Record<number, string>>({});
  const [supplierReference, setSupplierReference] = useState(''); const [receiptRequest, setReceiptRequest] = useState(() => crypto.randomUUID());
  const [closeReason, setCloseReason] = useState('');
  // Counting
  const [countLocation, setCountLocation] = useState(''); const [countInput, setCountInput] = useState<Record<string, string>>({}); const [extraProduct, setExtraProduct] = useState('');
  // Faulty and swaps
  const [faultyKey, setFaultyKey] = useState(''); const [outcome, setOutcome] = useState<'REPAIRED' | 'RETURNED_TO_SUPPLIER' | 'SCRAPPED'>('REPAIRED');
  const [faultyQty, setFaultyQty] = useState(''); const [faultySerials, setFaultySerials] = useState(''); const [faultyNote, setFaultyNote] = useState(''); const [faultySupplier, setFaultySupplier] = useState('');
  const [swap, setSwap] = useState({ productId: '', faultySerial: '', replacementSerial: '', fromLocationId: '', returnLocationId: '' });
  const [swapRequest, setSwapRequest] = useState(() => crypto.randomUUID());

  const openCount = counts.find(count => count.status === 'OPEN' || count.status === 'SUBMITTED');
  const faultyChoice = faulty.find(item => item.productId + ':' + item.locationId === faultyKey);
  const faultyProduct = products.find(product => product.id === faultyChoice?.productId);

  return <div className="form-stack" data-stock-operations>
    {error && <div className="notice" role="alert"><p>{error}</p><button className="button button-light" type="button" onClick={() => void load()}>Try again</button></div>}

    <section className="native-capability-section">
      <header><div><div className="eyebrow">PROCUREMENT</div><h2>Buying from suppliers</h2></div><span className="muted">{orders.filter(order => ['ORDERED', 'PARTLY_RECEIVED'].includes(order.status)).length} on order</span></header>
      <p className="muted">{canOrder ? 'Order from a supplier, then receive the goods here when they arrive.' : 'Receive goods here when they arrive. Someone who can buy for the business places the orders.'}</p>
      {orders.length === 0 ? <p className="muted">No purchase orders yet.</p> : <div className="native-record-list">{orders.map(order => <article key={order.id} id={'purchase-order-' + order.id} style={{ flexWrap: 'wrap' }}>
        <div className="native-record-copy" style={{ flex: '1 1 240px', minWidth: 0 }}><b>{order.po_number} · {order.supplierName || 'Supplier'}</b>
          <small>{orderStatus[order.status]} · {Number(order.total) > 0 ? order.currency + ' ' + Number(order.total).toLocaleString() : 'no price yet'}{order.expected_on ? ' · expected ' + new Date(order.expected_on).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''}</small>
          <small>{order.lines.map(line => productName(line.product_id) + ' ' + Number(line.quantity_received) + '/' + Number(line.quantity_ordered)).join(' · ')}</small>
          {order.notes && <small>{order.notes}</small>}
          {order.closed_reason && <small>{order.closed_reason}</small>}
          {order.marketOutcome && <div className="form-stack" style={{gap:'.25rem',marginTop:'.5rem'}}>
            <b>Market purchase outcome</b>
            <small>{arrivalLabel[order.marketOutcome.arrivalStatus]}</small>
            <small>Supplier promised {order.marketOutcome.expectedDeliveryOn??'an unverified date'}{order.marketOutcome.recordedReceiptOn?' · stock receipt recorded '+order.marketOutcome.recordedReceiptOn:''}. Receipt time is the recorded stock event, not independently verified arrival.</small>
            {order.marketOutcome.quotedDeliveredTotal!==null&&<small>Original supplier quote: {order.marketOutcome.currency} {Number(order.marketOutcome.quotedDeliveredTotal).toLocaleString()}</small>}
            {order.marketOutcome.actualCost?<small>Actual landed total recorded by staff: {order.marketOutcome.actualCost.currency} {order.marketOutcome.actualCost.total.toLocaleString()}{order.marketOutcome.actualCost.variance!==null?' · '+(order.marketOutcome.actualCost.variance>0?'over':order.marketOutcome.actualCost.variance<0?'under':'at')+' original quote '+Math.abs(order.marketOutcome.actualCost.variance).toLocaleString():''}. Source reference: {order.marketOutcome.actualCost.reference}. Not provider-verified or posted to accounts.</small>:order.marketOutcome.canReadCost?<small>Actual landed cost has not been supported by a recorded source document.</small>:null}
          </div>}
          </div>
        <div className="button-row" style={{ flexWrap: 'wrap' }}>
          {order.marketOutcome?.canRecordCost&&<button type="button" className="button button-light" disabled={busy||costLoading} onClick={()=>void openCost(order)}>{order.marketOutcome.actualCost?'Correct actual cost record':'Record actual landed cost'}</button>}
          {canOrder && order.status === 'DRAFT' && <button className="button button-light" type="button" disabled={busy} onClick={() => void run(() => setPurchaseOrderStatus(order.id, { status: 'ORDERED' }), order.po_number + ' marked as ordered.')}>Mark as ordered</button>}
          {canStock && ['ORDERED', 'PARTLY_RECEIVED'].includes(order.status) && <button className="button button-dark" type="button" onClick={() => { setReceiving(order); setReceiveQty({}); setReceiveSerials({}); setReceiptRequest(crypto.randomUUID()); }}>Receive goods</button>}
          {canOrder && ['DRAFT', 'ORDERED'].includes(order.status) && !order.lines.some(line => Number(line.quantity_received) > 0) && <button className="button button-light" type="button" disabled={busy || closeReason.trim().length < 3} title="Give a reason below first" onClick={() => void run(() => setPurchaseOrderStatus(order.id, { status: 'CANCELLED', reason: closeReason }), 'Order cancelled.')}>Cancel</button>}
          {canOrder && order.status === 'PARTLY_RECEIVED' && <button className="button button-light" type="button" disabled={busy || closeReason.trim().length < 3} title="Give a reason below first" onClick={() => void run(() => setPurchaseOrderStatus(order.id, { status: 'CLOSED', reason: closeReason }), 'Order closed short.')}>Close short</button>}
        </div>
      </article>)}</div>}
      {permissions.includes('purchasing.read') && loaded && <SupplierBills orders={orders} products={products}/>}
      {canOrder && orders.some(order => ['DRAFT', 'ORDERED', 'PARTLY_RECEIVED'].includes(order.status)) && <label className="field-wrap"><span className="field-label">Reason for cancelling or closing short</span><input className="field" value={closeReason} onChange={event => setCloseReason(event.target.value)} placeholder="e.g. Supplier short-shipped 8 panels"/></label>}

      {costForm&&costScope&&<form className="panel form-stack" onSubmit={event=>{
        event.preventDefault();const f=costForm,scope=costScope;const outcome=f.order.marketOutcome;
        if(!outcome||!outcome.currency||getActiveOrganizationId()!==scope.organizationId||!f.confirmed||!f.documentId||!f.reference.trim())return;
        void run(()=>recordMarketPurchaseCost(f.order.id,{id:f.id,documentId:f.documentId,actualTotal:Number(f.amount),currency:outcome.currency!,reference:f.reference.trim(),confirmed:true,
        ...(outcome.actualCost?{supersedesId:outcome.actualCost.id,correctionReason:f.correctionReason.trim()}:{})},scope),'Actual landed cost recorded from the source document.',()=>setCostForm(null));
      }}>
        <h3>{costForm.order.marketOutcome?.actualCost?'Correct':'Record'} actual landed cost for {costForm.order.po_number}</h3>
        <p className="muted">Use the actual consolidated supplier invoice, transport and clearing evidence for the full original goods. Enter the total in the original quote currency; any conversion must be documented. This records evidence only, not an accounting entry.</p>
        <label className="field-wrap"><span className="field-label">Actual total ({costForm.order.marketOutcome?.currency}) *</span><input className="field" type="number" min=".01" max="999999999999.99" step=".01" inputMode="decimal" required value={costForm.amount} onChange={e=>setCostForm(f=>f?{...f,amount:e.target.value,confirmed:false}:f)}/></label>
        <label className="field-wrap"><span className="field-label">Source document *</span><select className="field" required value={costForm.documentId} onChange={e=>setCostForm(f=>f?{...f,documentId:e.target.value,confirmed:false}:f)}><option value="">Choose the actual cost evidence</option>{costDocs.map(d=><option key={d.id} value={d.id}>{d.original_filename}</option>)}</select></label>
        {permissions.includes('observation.write')&&<label className="field-wrap"><span className="field-label">Upload source evidence if needed</span><input className="field" type="file" accept=".pdf,.png,.jpg,.jpeg" disabled={costUploading} onChange={e=>{const file=e.target.files?.[0];if(file)void uploadCostDoc(file);}}/></label>}
        {costUploading&&<p role="status">Uploading source evidence…</p>}
        <label className="field-wrap"><span className="field-label">Invoice, shipment or ledger reference *</span><input className="field" required maxLength={200} minLength={3} value={costForm.reference} onChange={e=>setCostForm(f=>f?{...f,reference:e.target.value,confirmed:false}:f)}/></label>
        {costForm.order.marketOutcome?.actualCost&&<label className="field-wrap"><span className="field-label">Reason for correction *</span><input className="field" required minLength={3} maxLength={400} value={costForm.correctionReason} onChange={e=>setCostForm(f=>f?{...f,correctionReason:e.target.value,confirmed:false}:f)}/></label>}
        <label className="check-row"><input type="checkbox" checked={costForm.confirmed} onChange={e=>setCostForm(f=>f?{...f,confirmed:e.target.checked}:f)}/> I reviewed the source, including all actual landed charges for the same goods and quantity.</label>
        <div className="button-row"><button type="submit" className="button button-dark" disabled={busy||costUploading||!costForm.confirmed||!costForm.documentId}>Save actual cost evidence</button><button type="button" className="button button-light" onClick={()=>setCostForm(null)}>Cancel</button></div>
      </form>}

      {receiving && <form id="receive-order" className="panel form-stack" onSubmit={event => { event.preventDefault(); void run(() => receivePurchaseOrder(receiving.id, { id: receiptRequest, locationId: receiveLocation, ...(supplierReference.trim() ? { supplierReference: supplierReference.trim() } : {}),
        lines: receiving.lines.filter(line => Number(receiveQty[line.line_number] || 0) > 0 || serialsOf(receiveSerials[line.line_number] || '').length).map(line => {
          const tracks = products.find(product => product.id === line.product_id)?.tracks_serials; const serials = serialsOf(receiveSerials[line.line_number] || '');
          return { lineNumber: line.line_number, quantity: tracks ? serials.length : Number(receiveQty[line.line_number]), ...(tracks ? { serialNumbers: serials } : {}) }; }) }),
        'Goods received into stock.', () => setReceiving(null)); }}>
        <h3>Receive against {receiving.po_number}</h3>
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">Into *</span><select className="field" required value={receiveLocation} onChange={event => setReceiveLocation(event.target.value)}><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Supplier delivery note</span><input className="field" value={supplierReference} onChange={event => setSupplierReference(event.target.value)}/></label>
        </div>
        {receiving.lines.map(line => { const outstanding = Number(line.quantity_ordered) - Number(line.quantity_received); const tracks = products.find(product => product.id === line.product_id)?.tracks_serials;
          return outstanding > 0 && <label key={line.line_number} className="field-wrap"><span className="field-label">{productName(line.product_id)} · {outstanding} outstanding{tracks ? ' · serial numbers, one per line' : ''}</span>
            {tracks ? <textarea className="field" rows={2} value={receiveSerials[line.line_number] || ''} onChange={event => setReceiveSerials(current => ({ ...current, [line.line_number]: event.target.value }))}/>
              : <input className="field" type="number" min="0" max={outstanding} step="any" value={receiveQty[line.line_number] || ''} onChange={event => setReceiveQty(current => ({ ...current, [line.line_number]: event.target.value }))}/>}</label>; })}
        <div className="button-row"><button className="button button-dark" disabled={busy}>Receive into stock</button><button className="button button-light" type="button" onClick={() => setReceiving(null)}>Close</button></div>
      </form>}


      {marketOfferId&&<section className="panel form-stack" aria-label="Market supplier offer">
        <div className="button-row"><h3>Supplier offer from Market</h3><button type="button" className="button button-light" onClick={clearMarket}>Close offer</button></div>
        {!canOrder&&<p>Purchasing access is required to use this offer.</p>}
        {marketError&&<p role="status">{marketError}</p>}
        {marketOffer&&<><p><strong>{marketOffer.supplierName}</strong> · {marketOffer.quantity} × {marketOffer.requestedModel}</p>
          <p><strong>{marketOffer.currency} {Number(marketOffer.deliveredTotal).toLocaleString()}</strong> delivered to {marketOffer.destination} by {marketOffer.deliveryDate}.</p>
          <small className="muted">Supplier-stated, not reserved. {marketOffer.validUntil?'Valid until '+marketOffer.validUntil:'No expiry stated; confirm before ordering.'}</small>
          <details><summary>Supplier evidence</summary><p>{marketOffer.quantityEvidence}</p><p>{marketOffer.priceEvidence}</p><p>{marketOffer.deliveryEvidence}</p></details>
          {marketOffer.existingOrderId?<p>This offer already has a purchase order. Review it in the orders list above.</p>:<form className="form-stack" onSubmit={event=>{
            event.preventDefault();if(!marketScope||marketScope.organizationId!==getActiveOrganizationId()||!marketConfirmed||!marketSupplier||!marketProduct)return;
            void run(()=>prepareMarketPurchaseOffer(marketOffer.offerId,{id:marketRequest,supplierId:marketSupplier,productId:marketProduct,confirmed:true,expectedVersion:marketOffer.version},marketScope),'Draft purchase order saved. Nothing was ordered or received.',clearMarket);
          }}>
            <label className="field-wrap"><span className="field-label">Matching supplier *</span><select className="field" required value={marketSupplier} onChange={e=>{setMarketSupplier(e.target.value);setMarketConfirmed(false);}}><option value="">Choose the supplier</option>{validMarketSuppliers.map(p=><option key={p.id} value={p.id}>{p.display_name}</option>)}</select></label>
            {validMarketSuppliers.length===0&&<small className="muted">Add or update the supplier contact using {marketOffer.supplierEmail} first.</small>}
            <label className="field-wrap"><span className="field-label">Matching stock product *</span><select className="field" required value={marketProduct} onChange={e=>{setMarketProduct(e.target.value);setMarketConfirmed(false);}}><option value="">Choose the exact equipment</option>{products.filter(p=>p.status==='ACTIVE').map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label><input type="checkbox" checked={marketConfirmed} onChange={e=>setMarketConfirmed(e.target.checked)}/> I checked the model, supplier, exact quantity and delivered price against the offer and want to save them in this business.</label>
            <button className="button button-dark" disabled={busy||!marketSupplier||!marketProduct||!marketConfirmed}>Save purchase draft</button>
          </form>}
        </>}
      </section>}
      {quoteReviewStatus && <p className="muted" role="status">{quoteReviewStatus}</p>}
      {canOrder && <details ref={orderDetails}><summary>New purchase order</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); if (sourceQuote && sourceQuote.organizationId !== getActiveOrganizationId()) { toast.error('The workspace changed. Review the quote again.'); return; } const notes = [sourceQuote ? 'Prepared from quote ' + sourceQuote.number + ' (' + sourceQuote.id + ')' : '', orderNotes.trim()].filter(Boolean).join('\n');
        void run(() => savePurchaseOrder({ id: orderRequest, supplierId, ...(expectedOn ? { expectedOn } : {}), ...(notes ? {notes} : {}),
        lines: poLines.map(line => ({ productId: line.productId, quantity: Number(line.quantity), unitCost: Number(line.unitCost || 0) })) }), 'Draft order saved. Mark it as ordered when it is sent.',
        () => { setOrderRequest(crypto.randomUUID()); setPoLines([{ productId: '', quantity: '', unitCost: '' }]); setOrderNotes(''); setSourceQuote(null); setQuoteReviewStatus(''); setParams(current => { const next = new URLSearchParams(current); next.delete('fromQuote'); return next; }, {replace:true}); }); }}>
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">Supplier *</span><select className="field" required value={supplierId} onChange={event => setSupplierId(event.target.value)}><option value="">{supplierList === 'loading' ? 'Loading suppliers…' : 'Choose a supplier'}</option>{supplierId && !supplierChoices.some(party => party.id === supplierId) && <option value={supplierId}>{supplierList === 'loading' ? 'Loading suppliers…' : 'Supplier on the last order'}</option>}{supplierChoices.map(party => <option key={party.id} value={party.id}>{party.display_name}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Expected delivery</span><input className="field" type="date" required={Boolean(sourceQuote)} value={expectedOn} onChange={event => setExpectedOn(event.target.value)}/></label>
        </div>
        {supplierList === 'failed' && <p role="alert">Suppliers could not be loaded. <button className="button button-light" type="button" onClick={() => void loadSuppliers()}>Try again</button></p>}
        {canAddSupplier ? <div className="two-fields">
          <label className="field-wrap"><span className="field-label">New supplier (optional)</span><input className="field" maxLength={160} value={newSupplier} onChange={event => setNewSupplier(event.target.value)} placeholder="Business name"/></label>
          <div className="field-wrap"><button className="button button-light" type="button" disabled={busy || !newSupplier.trim()} onClick={() => void addSupplier()}>Add supplier</button></div>
        </div> : supplierList === 'ready' && supplierChoices.length === 0 && <small className="muted">No suppliers yet. Ask a colleague who manages contacts to add one.</small>}
        {poLines.map((line, index) => <div key={index} className="two-fields">
          <label className="field-wrap"><span className="field-label">Product *</span><select className="field" required value={line.productId} onChange={event => setPoLines(current => current.map((item, i) => i === index ? { ...item, productId: event.target.value, unitCost: item.unitCost || String(products.find(product => product.id === event.target.value)?.unit_cost ?? '') } : item))}><option value="">Choose</option>{products.filter(product => product.status === 'ACTIVE').map(product => <option key={product.id} value={product.id}>{product.name} ({product.sku})</option>)}</select></label>
          <div className="two-fields"><label className="field-wrap"><span className="field-label">Quantity *</span><input className="field" type="number" min="0" step="any" required value={line.quantity} onChange={event => setPoLines(current => current.map((item, i) => i === index ? { ...item, quantity: event.target.value } : item))}/></label>
            <label className="field-wrap"><span className="field-label">Unit cost</span><input className="field" type="number" min="0" step="0.01" required={Boolean(sourceQuote)} value={line.unitCost} onChange={event => setPoLines(current => current.map((item, i) => i === index ? { ...item, unitCost: event.target.value } : item))}/></label></div>
        </div>)}
        <label className="field-wrap"><span className="field-label">Supplier quotation or order reference</span><textarea className="field" rows={2} maxLength={1700} value={orderNotes} onChange={event => setOrderNotes(event.target.value)}/></label>
        <div className="button-row"><button className="button button-light" type="button" onClick={() => setPoLines(current => [...current, { productId: '', quantity: '', unitCost: '' }])}>Add a line</button><button className="button button-dark" disabled={busy || preparing}>Save draft order</button></div>
      </form></details>}
    </section>

    <section className="native-capability-section">
      <header><div><div className="eyebrow">STOCK-TAKING</div><h2>Stock counts</h2></div></header>
      <p className="muted">Count what is on the shelf without seeing the system figure. Someone other than the counter approves, and the differences are recorded as corrections.</p>
      {openCount ? <div className="panel form-stack">
        <h3>{openCount.count_number} · {locationName(openCount.location_id)} · {countStatus[openCount.status]}</h3>
        {openCount.status === 'OPEN' && canStock && <>
          {openCount.lines.map(line => { const product = products.find(item => item.id === line.product_id); const key = line.product_id;
            return <div key={key} className="two-fields">
              <span><b>{productName(line.product_id)}</b><br/><small className="muted">{line.counted_quantity === null ? 'Not counted yet' : 'Counted: ' + Number(line.counted_quantity)}</small></span>
              <div className="button-row">{product?.tracks_serials
                ? <textarea className="field" rows={2} aria-label={'Serial numbers counted for ' + productName(key)} placeholder="Scan or type each serial number" value={countInput[key] ?? (line.counted_serials || []).join('\n')} onChange={event => setCountInput(current => ({ ...current, [key]: event.target.value }))}/>
                : <input className="field" type="number" min="0" step="any" aria-label={'Quantity counted for ' + productName(key)} value={countInput[key] ?? (line.counted_quantity === null ? '' : String(Number(line.counted_quantity)))} onChange={event => setCountInput(current => ({ ...current, [key]: event.target.value }))}/>}
                <button className="button button-light" type="button" disabled={busy || countInput[key] === undefined} onClick={() => void run(() => recordStockCountLine(openCount.id, product?.tracks_serials ? { productId: key, serialNumbers: serialsOf(countInput[key]) } : { productId: key, countedQuantity: Number(countInput[key]) }), 'Count saved.', () => setCountInput(current => { const next = { ...current }; delete next[key]; return next; }))}>Save</button></div>
            </div>; })}
          <div className="two-fields"><label className="field-wrap"><span className="field-label">Found something not on the list?</span><select className="field" value={extraProduct} onChange={event => setExtraProduct(event.target.value)}><option value="">Choose a product</option>{products.filter(product => !openCount.lines.some(line => line.product_id === product.id)).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
            <button className="button button-light" type="button" disabled={!extraProduct || busy} onClick={() => void run(() => recordStockCountLine(openCount.id, products.find(product => product.id === extraProduct)?.tracks_serials ? { productId: extraProduct, serialNumbers: [] } : { productId: extraProduct, countedQuantity: 0 }), 'Added to the count. Enter what you found.', () => setExtraProduct(''))}>Add to count</button></div>
          <div className="button-row"><button className="button button-dark" type="button" disabled={busy || openCount.lines.some(line => line.counted_quantity === null)} onClick={() => void run(() => changeStockCount(openCount.id, 'submit'), 'Count submitted for approval.')}>Submit count</button>
            <button className="button button-light" type="button" disabled={busy} onClick={() => void run(() => changeStockCount(openCount.id, 'cancel'), 'Count cancelled.')}>Cancel count</button></div>
        </>}
        {openCount.status === 'SUBMITTED' && <>
          <div className="native-record-list">{openCount.lines.map(line => <article key={line.product_id}><div className="native-record-copy"><b>{productName(line.product_id)}</b><small>Counted {Number(line.counted_quantity)} · system {Number(line.system_quantity)} · {Number(line.variance) === 0 ? 'no difference' : (Number(line.variance) > 0 ? '+' : '') + Number(line.variance)}</small></div></article>)}</div>
          {openCount.mine && <p className="muted">You submitted this count, so someone else approves it (unless self-approval is allowed for a one-person business in Settings → Approvals).</p>}
          {canStock && <div className="button-row"><button className="button button-dark" type="button" disabled={busy} onClick={() => void run(() => changeStockCount(openCount.id, 'approve'), 'Count approved. Differences recorded.')}>Approve and correct stock</button>
            <button className="button button-light" type="button" disabled={busy} onClick={() => void run(() => changeStockCount(openCount.id, 'cancel'), 'Count cancelled.')}>Cancel count</button></div>}
        </>}
      </div> : canStock && <div className="two-fields"><label className="field-wrap"><span className="field-label">Count a location</span><select className="field" value={countLocation} onChange={event => setCountLocation(event.target.value)}><option value="">Choose a location</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
        <button className="button button-dark" type="button" disabled={!countLocation || busy} onClick={() => void run(() => startStockCount({ id: crypto.randomUUID(), locationId: countLocation }), 'Count started.')}>Start count</button></div>}
      {counts.filter(count => ['APPROVED', 'CANCELLED'].includes(count.status)).slice(0, 5).map(count => <p key={count.id} className="muted">{count.count_number} · {locationName(count.location_id)} · {countStatus[count.status]}{count.approved_at ? ' ' + new Date(count.approved_at).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}) : ''} · {count.lines.filter(line => Number(line.variance) !== 0).length} differences</p>)}
    </section>

    <section className="native-capability-section">
      <header><div><div className="eyebrow">AFTER-SALES</div><h2>Faulty stock and swaps</h2></div><span className="muted">{faulty.reduce((sum, item) => sum + item.quantity, 0)} faulty</span></header>
      {faulty.length === 0 ? <p className="muted">No faulty stock. Faulty returns from customers or swaps appear here until they are repaired, sent back to the supplier or scrapped.</p>
        : <div className="native-record-list">{faulty.map(item => <article key={item.productId + item.locationId}><div className="native-record-copy"><b>{productName(item.productId)}</b><small>{item.quantity} faulty at {locationName(item.locationId)}</small></div></article>)}</div>}
      {canStock && faulty.length > 0 && <form className="panel form-stack" onSubmit={event => { event.preventDefault(); if (!faultyChoice) return; void run(() => recordFaultyOutcome({ id: crypto.randomUUID(), productId: faultyChoice.productId, locationId: faultyChoice.locationId, outcome,
        ...(faultyProduct?.tracks_serials ? { serialNumbers: serialsOf(faultySerials) } : { quantity: Number(faultyQty) }), ...(faultyNote.trim() ? { note: faultyNote.trim() } : {}), ...(outcome === 'RETURNED_TO_SUPPLIER' && faultySupplier ? { supplierId: faultySupplier } : {}) }),
        outcome === 'REPAIRED' ? 'Back in usable stock.' : outcome === 'SCRAPPED' ? 'Scrapped.' : 'Recorded as returned to the supplier.', () => { setFaultyQty(''); setFaultySerials(''); setFaultyNote(''); }); }}>
        <h3>What happened to faulty stock</h3>
        <div className="two-fields">
          <label className="field-wrap"><span className="field-label">Faulty stock *</span><select className="field" required value={faultyKey} onChange={event => setFaultyKey(event.target.value)}><option value="">Choose</option>{faulty.map(item => <option key={item.productId + ':' + item.locationId} value={item.productId + ':' + item.locationId}>{productName(item.productId)} at {locationName(item.locationId)}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Outcome *</span><select className="field" value={outcome} onChange={event => setOutcome(event.target.value as typeof outcome)}><option value="REPAIRED">Repaired, back into stock</option><option value="RETURNED_TO_SUPPLIER">Returned to the supplier</option><option value="SCRAPPED">Scrapped</option></select></label>
        </div>
        {faultyProduct?.tracks_serials ? <label className="field-wrap"><span className="field-label">Serial numbers *</span><textarea className="field" rows={2} required value={faultySerials} onChange={event => setFaultySerials(event.target.value)}/></label>
          : <label className="field-wrap"><span className="field-label">Quantity *</span><input className="field" type="number" min="0" step="any" required value={faultyQty} onChange={event => setFaultyQty(event.target.value)}/></label>}
        {outcome === 'RETURNED_TO_SUPPLIER' && supplierChoices.length > 0 && <label className="field-wrap"><span className="field-label">Supplier</span><select className="field" value={faultySupplier} onChange={event => setFaultySupplier(event.target.value)}><option value="">Not recorded</option>{supplierChoices.map(party => <option key={party.id} value={party.id}>{party.display_name}</option>)}</select></label>}
        <label className="field-wrap"><span className="field-label">{outcome === 'SCRAPPED' ? 'Reason *' : 'Note (RMA or repair reference)'}</span><input className="field" required={outcome === 'SCRAPPED'} value={faultyNote} onChange={event => setFaultyNote(event.target.value)}/></label>
        <button className="button button-dark" disabled={busy}>Record outcome</button>
      </form>}
      {canStock && products.some(product => product.tracks_serials) && <details ref={swapDetails}><summary>Swap a faulty unit</summary><form className="panel form-stack" onSubmit={event => { event.preventDefault(); void run(() => swapStockUnit({ id: swapRequest, ...swap, ...(fromVisit?.warrantyClaimId ? { warrantyClaimId: fromVisit.warrantyClaimId } : fromVisit?.supportCaseId ? { supportCaseId: fromVisit.supportCaseId } : {}) }), saved => saved.result.replacementAssetId ? 'Swapped. The replacement is registered at the site and the faulty unit is back in store.' : 'Swapped. The replacement is with the customer and the faulty unit is back in store.', () => { setSwapRequest(crypto.randomUUID()); setSwap(current => ({ ...current, faultySerial: '', replacementSerial: '' })); }); }}>
        {fromVisit && <p className="notice" role="status">Filled in from the visit report for {fromVisit.title}. Check the serial numbers, then save.</p>}
        <p className="muted">For a warranty or support replacement: the faulty unit comes back as faulty stock and the replacement goes to the same customer or site.</p>
        <label className="field-wrap"><span className="field-label">Product *</span><select className="field" required value={swap.productId} onChange={event => setSwap(current => ({ ...current, productId: event.target.value }))}><option value="">Choose</option>{products.filter(product => product.tracks_serials).map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select></label>
        <div className="two-fields"><label className="field-wrap"><span className="field-label">Faulty serial number *</span><input className="field" required value={swap.faultySerial} onChange={event => setSwap(current => ({ ...current, faultySerial: event.target.value }))}/></label>
          <label className="field-wrap"><span className="field-label">Replacement serial number *</span><input className="field" required value={swap.replacementSerial} onChange={event => setSwap(current => ({ ...current, replacementSerial: event.target.value }))}/></label></div>
        <div className="two-fields"><label className="field-wrap"><span className="field-label">Replacement taken from *</span><select className="field" required value={swap.fromLocationId} onChange={event => setSwap(current => ({ ...current, fromLocationId: event.target.value }))}><option value="">Choose</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
          <label className="field-wrap"><span className="field-label">Faulty unit goes to *</span><select className="field" required value={swap.returnLocationId} onChange={event => setSwap(current => ({ ...current, returnLocationId: event.target.value }))}><option value="">Choose</option>{activeLocations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label></div>
        <button className="button button-dark" disabled={busy}>Swap unit</button>
      </form></details>}
    </section>
  </div>;
}
