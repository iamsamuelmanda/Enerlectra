import { visitPartsStillInStock } from '../services/repairHandoffs.js';
import { soldQuantities } from '../services/soldGoods.js';
import { marketPurchaseOutcome } from '../services/marketPurchaseOutcome.js';
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';

// Stock: products, locations, levels, serial-numbered units and the movement ledger (migration 238).
type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MOVEMENT_TYPES = ['RECEIVE','TRANSFER','ISSUE','RETURN','ADJUST_IN','ADJUST_OUT','WRITE_OFF'];
const LOCATION_TYPES = ['WAREHOUSE','SHOP','VEHICLE','SITE_STORE','OTHER'];
const MOVEMENT_ERRORS_LIST: [string, number, string][] = [
  ['QUOTE_HOLD_STOCK_RESERVED',409,'Release the quote hold before issuing or adjusting this stock'],
  ['QUOTE_INSTALL_DENIED',403,'Recording installed equipment needs stock and job access'],
  ['QUOTE_INSTALL_NOT_FROM_QUOTE',409,'This installation was not handed over from a quote'],
  ['QUOTE_INSTALL_NOT_ACCEPTED',409,'The quote has no open invoice, so its equipment can’t be installed from here'],
  ['QUOTE_INSTALL_TARGET_MISMATCH',409,'This installation is closed or has no site'],
  ['QUOTE_INSTALL_ALREADY_RECORDED',409,'This installation’s equipment was already recorded from another location'],
  ['QUOTE_INSTALL_ALREADY_DELIVERED',409,'Some of this equipment was already taken out of stock for the invoice'],
  ['QUOTE_INSTALL_INVOICE_MISMATCH',409,'The invoice lines no longer match the quote. Check the invoice before installing.'],
  ['QUOTE_INSTALL_NOT_FOUND',404,'Installation not found'],
  ['QUOTE_INSTALL_EQUIPMENT_INVALID',422,'Choose the stock location and the serial numbers'],
  ['STOCK_NOT_ENOUGH', 409, 'There is not enough stock at that location'],
  ['STOCK_SERIALS_REQUIRED', 422, 'Enter one serial number for each unit'],
  ['STOCK_SERIALS_NOT_TRACKED', 422, 'This product does not use serial numbers'],
  ['STOCK_SERIAL_ALREADY_HELD', 409, 'One of these serial numbers is already in your stock'],
  ['STOCK_SERIAL_ALREADY_INSTALLED', 409, 'One of these serial numbers is already registered as equipment'],
  ['STOCK_SERIAL_NOT_AT_LOCATION', 409, 'One of these serial numbers is not in stock at that location'],
  ['STOCK_SERIAL_NOT_OUT', 409, 'One of these serial numbers was not issued or installed'],
  ['STOCK_REFERENCE_REQUIRED', 422, 'Say which job, customer or site this stock is for'],
  ['STOCK_REFERENCE_INVALID', 422, 'That job or customer was not found'],
  ['STOCK_REASON_REQUIRED', 422, 'Give a reason for this correction'],
  ['STOCK_LOCATION_REQUIRED', 422, 'Choose where the stock comes from and goes to'],
  ['STOCK_LOCATION_INVALID', 422, 'Choose an active stock location'],
  ['STOCK_SITE_INVALID', 422, 'Choose an active site'],
  ['STOCK_PRODUCT_NOT_FOUND', 404, 'Product not found'],
  ['STOCK_PRODUCT_ARCHIVED', 409, 'This product is archived'],
  ['STOCK_QUANTITY_INVALID', 422, 'Enter a quantity above zero'],
  ['STOCK_MOVEMENT_TYPE_INVALID', 422, 'Choose what happened to the stock'],
  ['STOCK_REQUEST_CONFLICT', 409, 'This movement was already recorded with different details'],
  ['STOCK_AUTHORITY_REQUIRED', 403, 'Recording stock needs stock access'],
  ['STOCK_CAPABILITY_REQUIRED', 409, 'Turn on Stock to record stock'],
  ['STOCK_MOVEMENT_INVALID', 422, 'Check the movement details'],
  ['PURCHASING_AUTHORITY_REQUIRED', 403, 'Ordering needs purchasing access'],
  ['MARKET_OFFER_NOT_FOUND',404,'Sign in with the email used for the verified Market request.'],
  ['MARKET_OFFER_STALE',409,'The supplier offer is no longer current. Check Market for a newer response.'],
  ['MARKET_OFFER_TERMS_INVALID',422,'The exact quantity, delivered total or delivery date must be confirmed before preparing a purchase.'],
  ['MARKET_OFFER_USED',409,'This offer already has a purchase order. Review the existing order instead.'],
  ['MARKET_OFFER_SUPPLIER_MISMATCH',422,'Choose the supplier contact with the email used for this offer.'],
  ['MARKET_COST_AUTHORITY_REQUIRED',403,'Purchasing and evidence access are required to record actual landed cost.'],
  ['MARKET_COST_INVALID',422,'Check amount, currency, document reference and explicit confirmation.'],
  ['MARKET_COST_ORDER_NOT_FOUND',404,'Market purchase order not found.'],
  ['MARKET_COST_SCOPE_NOT_RECEIVED',409,'Receive the full original equipment quantity in the original quote currency first.'],
  ['MARKET_COST_DOCUMENT_REQUIRED',422,'Choose an uploaded source document from this business.'],
  ['MARKET_COST_RECORD_CONFLICT',409,'This recording reference was already used.'],
  ['MARKET_COST_STALE',409,'Actual cost evidence was updated. Review the current record before correcting it.'],
  ['MARKET_OFFER_CONFIRM_REQUIRED',422,'Review and confirm the equipment and supplier offer first.'],
  ['PURCHASE_SUPPLIER_INVALID', 422, 'Choose a supplier from your contacts'],
  ['PURCHASE_LINES_REQUIRED', 422, 'Add at least one product line'],
  ['PURCHASE_LINE_INVALID', 422, 'Each line needs an active product, a quantity above zero and a cost'],
  ['PURCHASE_ORDER_NOT_DRAFT', 409, 'Only a draft order can be changed'],
  ['PURCHASE_ORDER_NOT_FOUND', 404, 'Purchase order not found'],
  ['PURCHASE_ORDER_STATUS_INVALID', 409, 'This order cannot move to that status'],
  ['PURCHASE_REASON_REQUIRED', 422, 'Give a reason of at least 3 characters'],
  ['PURCHASE_ORDER_NOT_ORDERED', 409, 'Mark the order as ordered before receiving against it'],
  ['PURCHASE_OVER_RECEIPT', 409, 'That is more than is still outstanding on the order'],
  ['PURCHASE_RECEIPT_INVALID', 422, 'Check the receipt details'],
  ['STOCK_COUNT_ALREADY_OPEN', 409, 'A count is already open for this location'],
  ['STOCK_COUNT_NOT_FOUND', 404, 'Stock count not found'],
  ['STOCK_COUNT_NOT_OPEN', 409, 'This count is no longer open'],
  ['STOCK_COUNT_INCOMPLETE', 422, 'Count every product on the list before submitting'],
  ['STOCK_COUNT_NOT_SUBMITTED', 409, 'Submit the count before approving it'],
  ['STOCK_COUNT_SECOND_PERSON_REQUIRED', 403, 'Someone other than the counter must approve this count'],
  ['STOCK_COUNT_STALE', 409, 'Stock moved at this location since the count was submitted. Cancel it and count again.'],
  ['STOCK_COUNT_INVALID', 422, 'Check the count details'],
  ['STOCK_NOT_ENOUGH_FAULTY', 409, 'There are not that many faulty units at this location'],
  ['STOCK_SERIAL_NOT_FAULTY_HERE', 409, 'That serial number is not a faulty unit at this location'],
  ['STOCK_SWAP_FAULTY_NOT_INSTALLED', 409, 'That serial number is not with a customer. Check it, or record the return in Stock'],
  ['STOCK_SWAP_INVALID', 422, 'Choose a serial-tracked product, the faulty and replacement serial numbers and the locations'],
];
// Longest code first, so STOCK_NOT_ENOUGH_FAULTY is not read as STOCK_NOT_ENOUGH.
const MOVEMENT_ERRORS = [...MOVEMENT_ERRORS_LIST].sort((a, b) => b[0].length - a[0].length);

function text(value: unknown, max: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : trimmed ? undefined : null;
}
function amount(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1e12 ? Math.round(n * 1000) / 1000 : undefined;
}

export function createStockRouter(db: SupabaseClient): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);
  const resolve = (req: Request) => resolver.resolve({
    accessToken: (req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
    organizationId: req.header('x-organization-id') || undefined,
    correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
    requestId: req.header('x-request-id') || crypto.randomUUID(),
    source: 'api', sourceIp: req.ip ?? null, userAgent: req.get('user-agent') ?? null,
  });
  const fail = (res: Response, error: unknown, fallback: string) => {
    if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
    if (error && typeof error === 'object' && (error as any).code === '23505') return res.status(409).json({ error: 'That name or SKU is already used', code: 'STOCK_DUPLICATE' });
    return res.status(500).json({ error: fallback, code: 'STOCK_OPERATION_FAILED' });
  };
  function gate(t: Tenant, mode: 'read' | 'write', res: Response) {
    if (!t.operatingContext.capabilities.includes('STOCK')) { res.status(409).json({ error: 'Turn on Stock to use it', code: 'CAPABILITY_NOT_ENABLED' }); return false; }
    const permission = mode === 'read' ? 'stock.read' : 'stock.write';
    if (!t.permissions.includes(permission)) { res.status(403).json({ error: 'Your role cannot ' + (mode === 'read' ? 'see' : 'change') + ' stock', code: 'MISSING_PERMISSION', permission }); return false; }
    return true;
  }
  const audit = (t: Tenant, action: string, type: string, id: string, metadata: Record<string, unknown>) => recordAudit(db, {
    organizationId: t.organizationId, actorId: t.actorId, action, resourceType: type, resourceId: id, outcome: 'SUCCESS',
    correlationId: t.correlationId, requestId: t.requestId, source: t.source, sourceIp: t.sourceIp, userAgent: t.userAgent, metadata,
  });

  // Everything the Stock screen needs: products with totals by location, locations, and what is running low.
  router.get('/summary', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
      let products: any = db.from('stock_products').select('id,sku,name,category,unit,tracks_serials,reorder_level,unit_cost,sale_price,currency,status,updated_at')
        .eq('organization_id', t.organizationId).order('name', { ascending: true }).limit(200);
      if (search) { const safe = search.replace(/[,%()\\*]/g, ' '); products = products.or(`name.ilike.%${safe}%,sku.ilike.%${safe}%`); }
      const [productResult, locationResult] = await Promise.all([
        products,
        db.from('stock_locations').select('id,name,location_type,site_id,status').eq('organization_id', t.organizationId).order('name', { ascending: true }),
      ]);
      if (productResult.error) throw productResult.error;
      if (locationResult.error) throw locationResult.error;
      const ids = (productResult.data ?? []).map((p: any) => p.id);
      const levels = ids.length ? await db.from('stock_levels').select('product_id,location_id,quantity,faulty_quantity').eq('organization_id', t.organizationId).in('product_id', ids) : { data: [], error: null };
      if (levels.error) throw levels.error;
      const sold = await soldQuantities(db, t);
      const byProduct = new Map<string, { locationId: string; quantity: number }[]>();
      for (const level of (levels.data ?? []) as any[]) {
        const list = byProduct.get(level.product_id) ?? [];
        if (Number(level.quantity) > 0) list.push({ locationId: level.location_id, quantity: Number(level.quantity) });
        byProduct.set(level.product_id, list);
      }
      const rows = (productResult.data ?? []).map((p: any) => {
        const atLocations = byProduct.get(p.id) ?? [];
        const onHand = atLocations.reduce((sum, item) => sum + item.quantity, 0);
        return { ...p, onHand, sold: sold.get(p.id) ?? 0, hasStockLedger: byProduct.has(p.id), levels: atLocations, low: p.status === 'ACTIVE' && Number(p.reorder_level) > 0 && onHand <= Number(p.reorder_level) };
      });
      return res.json({ products: rows, locations: locationResult.data ?? [], faulty: (levels.data ?? []).filter((l: any) => Number(l.faulty_quantity) > 0).map((l: any) => ({ productId: l.product_id, locationId: l.location_id, quantity: Number(l.faulty_quantity) })), lowStock: rows.filter((p: any) => p.low).length,
        canWrite: t.permissions.includes('stock.write'), organizationId: t.organizationId });
    } catch (error) { return fail(res, error, 'Could not load stock'); }
  });

  router.get('/quote-availability',async(req,res)=>{try{
    const t=await resolve(req);if(!gate(t,'read',res))return;
    if(!t.operatingContext.capabilities.includes('SALES')||!t.permissions.includes('sales.read'))return res.status(403).json({code:'MISSING_PERMISSION',error:'Sales access is required'});
    const products=typeof req.query.products==='string'?[...new Set(req.query.products.split(',').filter(Boolean))]:[];
    if(!products.length||products.length>200||products.some(id=>!UUID.test(id)))return res.status(422).json({code:'QUOTE_HOLD_INVALID',error:'Choose valid stock items'});
    const {data,error}=await db.rpc('quote_stock_availability',{p_org:t.organizationId,p_products:products});
    if(error)throw error;
    return res.json({levels:data??[],canReserve:t.permissions.includes('stock.write')});
  }catch(error){return fail(res,error,'Could not check stock available for quotes');}});
  router.get('/quote-holds/:quoteId',async(req,res)=>{try{
    const t=await resolve(req);if(!gate(t,'read',res))return;
    if(!t.operatingContext.capabilities.includes('SALES')||!t.permissions.includes('sales.read'))return res.status(403).json({code:'MISSING_PERMISSION',error:'Sales access is required'});
    if(!UUID.test(req.params.quoteId))return res.status(422).json({code:'QUOTE_HOLD_INVALID',error:'Choose a quote'});
    const {data,error}=await db.from('quote_stock_holds').select('id,product_id,location_id,quantity,expires_at,released_at,invalidated_at')
      .eq('organization_id',t.organizationId).eq('quote_id',req.params.quoteId).order('created_at',{ascending:false}).limit(100);
    if(error)throw error;
    return res.json({holds:data??[],canReserve:t.permissions.includes('stock.write')});
  }catch(error){return fail(res,error,'Could not load stock holds');}});
  router.post('/quote-holds',async(req,res)=>{try{
    const t=await resolve(req);if(!gate(t,'write',res))return;
    if(!t.operatingContext.capabilities.includes('SALES')||!t.permissions.includes('sales.read'))return res.status(403).json({code:'MISSING_PERMISSION',error:'Sales access is required'});
    const b=req.body;
    if(!b||Object.keys(b).some(key=>!['id','quoteId','productId','locationId','quantity'].includes(key))||
       [b.id,b.quoteId,b.productId,b.locationId].some(value=>typeof value!=='string'||!UUID.test(value))||
       typeof b.quantity!=='number'||!Number.isFinite(b.quantity)||b.quantity<=0)
      return res.status(422).json({code:'QUOTE_HOLD_INVALID',error:'Choose a quote, item, stock location and quantity'});
    const {data,error}=await db.rpc('reserve_quote_stock',{p_org:t.organizationId,p_actor:t.actorId,p_id:b.id,p_quote:b.quoteId,p_product:b.productId,p_location:b.locationId,p_quantity:b.quantity});
    if(error){if(String(error.message).includes('QUOTE_HOLD_'))return res.status(409).json({code:'QUOTE_HOLD_REFUSED',error:'Cannot hold this quantity. Check the remaining quantity on the quote and the stock available at that location.'});throw error;}
    return res.json({hold:data});
  }catch(error){return fail(res,error,'Could not reserve quote stock');}});
  router.post('/quote-holds/:holdId/release',async(req,res)=>{try{
    const t=await resolve(req);if(!gate(t,'write',res))return;
    if(!t.operatingContext.capabilities.includes('SALES')||!t.permissions.includes('sales.read'))return res.status(403).json({code:'MISSING_PERMISSION',error:'Sales access is required'});
    const b=req.body;
    if(!UUID.test(req.params.holdId)||!b||Object.keys(b).some(key=>key!=='reason')||typeof b.reason!=='string'||!b.reason.trim()||b.reason.length>500)
      return res.status(422).json({code:'QUOTE_HOLD_INVALID',error:'Give a reason for releasing the stock'});
    const {data,error}=await db.rpc('release_quote_stock',{p_org:t.organizationId,p_actor:t.actorId,p_hold:req.params.holdId,p_reason:b.reason.trim()});
    if(error){if(String(error.message).includes('QUOTE_HOLD_NOT_FOUND'))return res.status(404).json({code:'QUOTE_HOLD_NOT_FOUND',error:'Stock hold not found'});throw error;}
    return res.json({hold:data});
  }catch(error){return fail(res,error,'Could not release quote stock');}});

  router.post('/products', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const optional = <T,>(value: unknown, read: (v: unknown) => T | null | undefined) => value === undefined ? null : read(value);
      const sku = text(b.sku, 64), name = text(b.name, 200), category = optional(b.category, v => text(v, 80)), unit = optional(b.unit, v => text(v, 20));
      const reorder = optional(b.reorderLevel, amount), cost = optional(b.unitCost, amount), price = optional(b.salePrice, amount);
      if (!sku || !name) return res.status(422).json({ error: 'Enter a SKU and a product name', code: 'STOCK_PRODUCT_INVALID' });
      if (category === undefined || unit === undefined || reorder === undefined || cost === undefined || price === undefined || (b.tracksSerials !== undefined && typeof b.tracksSerials !== 'boolean'))
        return res.status(422).json({ error: 'Check the product details', code: 'STOCK_PRODUCT_INVALID' });
      const { data, error } = await db.from('stock_products').insert({
        organization_id: t.organizationId, sku, name, category, unit: unit || 'each', tracks_serials: b.tracksSerials === true,
        reorder_level: reorder ?? 0, unit_cost: cost, sale_price: price, created_by_actor_id: t.actorId,
      }).select('id,sku,name,category,unit,tracks_serials,reorder_level,unit_cost,sale_price,currency,status').single();
      if (error) throw error;
      await audit(t, 'STOCK_PRODUCT_CREATED', 'stock_product', data.id, { sku });
      return res.status(201).json({ product: data });
    } catch (error) { return fail(res, error, 'Could not save this product'); }
  });

  router.patch('/products/:productId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      if (!UUID.test(req.params.productId)) return res.status(422).json({ error: 'Product not found', code: 'STOCK_PRODUCT_INVALID' });
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      if (Object.keys(b).some(key => !['name','category','unit','reorderLevel','unitCost','salePrice','status'].includes(key)))
        return res.status(422).json({ error: 'Check the product details', code: 'STOCK_PRODUCT_INVALID' });
      const update: Record<string, unknown> = {};
      const map: [string, string, unknown][] = [['name','name',text(b.name,200)],['category','category',text(b.category,80)],['unit','unit',text(b.unit,20)],
        ['reorderLevel','reorder_level',amount(b.reorderLevel)],['unitCost','unit_cost',amount(b.unitCost)],['salePrice','sale_price',amount(b.salePrice)]];
      for (const [key, column, value] of map) if (b[key] !== undefined) {
        if (value === undefined || (['name','unit','reorder_level'].includes(column) && value === null)) return res.status(422).json({ error: 'Check the product details', code: 'STOCK_PRODUCT_INVALID' });
        update[column] = value;
      }
      if (b.status !== undefined) { if (!['ACTIVE','ARCHIVED'].includes(b.status)) return res.status(422).json({ error: 'Check the product details', code: 'STOCK_PRODUCT_INVALID' }); update.status = b.status; }
      if (!Object.keys(update).length) return res.status(422).json({ error: 'Nothing to change', code: 'STOCK_PRODUCT_INVALID' });
      update.updated_at = new Date().toISOString();
      const { data, error } = await db.from('stock_products').update(update).eq('organization_id', t.organizationId).eq('id', req.params.productId)
        .select('id,sku,name,category,unit,tracks_serials,reorder_level,unit_cost,sale_price,currency,status').maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Product not found', code: 'STOCK_PRODUCT_NOT_FOUND' });
      await audit(t, 'STOCK_PRODUCT_UPDATED', 'stock_product', data.id, { changedFields: Object.keys(update) });
      return res.json({ product: data });
    } catch (error) { return fail(res, error, 'Could not update this product'); }
  });

  router.post('/locations', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const name = text(b.name, 120), type = b.locationType ?? 'WAREHOUSE', siteId = b.siteId ?? null;
      if (!name || !LOCATION_TYPES.includes(type) || (siteId !== null && (typeof siteId !== 'string' || !UUID.test(siteId))))
        return res.status(422).json({ error: 'Enter a location name and type', code: 'STOCK_LOCATION_INVALID' });
      if (siteId) {
        const site = await db.from('sites').select('id').eq('organization_id', t.organizationId).eq('id', siteId).maybeSingle();
        if (site.error) throw site.error;
        if (!site.data) return res.status(422).json({ error: 'Choose a site in this organisation', code: 'STOCK_LOCATION_INVALID' });
      }
      const { data, error } = await db.from('stock_locations').insert({ organization_id: t.organizationId, name, location_type: type, site_id: siteId })
        .select('id,name,location_type,site_id,status').single();
      if (error) throw error;
      await audit(t, 'STOCK_LOCATION_CREATED', 'stock_location', data.id, { locationType: type });
      return res.status(201).json({ location: data });
    } catch (error) { return fail(res, error, 'Could not save this location'); }
  });

  router.get('/movements', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const productId = typeof req.query.productId === 'string' && UUID.test(req.query.productId) ? req.query.productId : null;
      let query: any = db.from('stock_movements').select('id,product_id,movement_type,quantity,from_location_id,to_location_id,serial_numbers,unit_condition,reference_type,reference_id,reference_text,customer_id,site_id,note,recorded_by_actor_id,created_at')
        .eq('organization_id', t.organizationId).order('created_at', { ascending: false }).limit(100);
      if (productId) query = query.eq('product_id', productId);
      const { data, error } = await query;
      if (error) throw error;
      return res.json({ movements: data ?? [] });
    } catch (error) { return fail(res, error, 'Could not load stock movements'); }
  });

  // Find a serial-numbered unit: where it is, or which equipment it became.
  router.get('/units', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const serial = typeof req.query.serial === 'string' ? req.query.serial.trim().slice(0, 120) : '';
      if (!serial) return res.status(422).json({ error: 'Enter a serial number', code: 'STOCK_SERIAL_REQUIRED' });
      const { data, error } = await db.from('stock_units').select('id,product_id,serial_number,status,location_id,asset_id,last_movement_id,updated_at')
        .eq('organization_id', t.organizationId).ilike('serial_number', serial.replace(/[%_\\]/g, ch => '\\' + ch)).limit(20);
      if (error) throw error;
      return res.json({ units: data ?? [] });
    } catch (error) { return fail(res, error, 'Could not look up this serial number'); }
  });

  // Installing an accepted quote's equipment (migration 277). Product, quantity, customer, site and invoice
  // line come from the quote; the person picks the stock location and the serial numbers that went in.
  const installPath='/installations/:installationId/quote-equipment';
  const canInstall=(t:Tenant)=>t.operatingContext.capabilities.includes('INSTALLATION')&&t.permissions.includes('work.execute');
  router.get(installPath,async(req,res)=>{try{
    res.set('Cache-Control','private, no-store');
    const t=await resolve(req);if(!gate(t,'read',res))return;
    if(!canInstall(t)||!UUID.test(req.params.installationId))return res.json({enabled:false});
    const handoff=await db.from('native_quote_installation_handoffs').select('quote_id,confirmed_equipment')
      .eq('organization_id',t.organizationId).eq('installation_id',req.params.installationId).maybeSingle();
    if(handoff.error)throw handoff.error;if(!handoff.data)return res.json({enabled:false});
    const done=await db.from('quote_installation_deliveries').select('location_id,asset_ids,installed_at')
      .eq('organization_id',t.organizationId).eq('installation_id',req.params.installationId).maybeSingle();
    if(done.error)throw done.error;
    const equipment=(Array.isArray(handoff.data.confirmed_equipment)?handoff.data.confirmed_equipment:[]) as {lineNumber:number;productId:string;description:string;quantity:number}[];
    const productIds=[...new Set(equipment.map(item=>item.productId))];
    const [products,locations,holds,units]=await Promise.all([
      db.from('stock_products').select('id,tracks_serials,unit').eq('organization_id',t.organizationId).in('id',productIds),
      db.from('stock_locations').select('id,name').eq('organization_id',t.organizationId).eq('status','ACTIVE').order('name',{ascending:true}),
      db.from('quote_stock_holds').select('product_id,location_id,quantity').eq('organization_id',t.organizationId).eq('quote_id',handoff.data.quote_id).is('released_at',null).is('invalidated_at',null),
      db.from('stock_units').select('product_id,location_id,serial_number').eq('organization_id',t.organizationId).eq('status','IN_STOCK').in('product_id',productIds).order('serial_number',{ascending:true}).limit(500),
    ]);
    for(const result of [products,locations,holds,units])if(result.error)throw result.error;
    const tracks=new Map<string,boolean>((products.data??[]).map((row:any)=>[String(row.id),Boolean(row.tracks_serials)] as [string,boolean]));
    return res.json({enabled:true,canWrite:t.permissions.includes('stock.write'),
      installed:done.data?{locationId:done.data.location_id,assetIds:done.data.asset_ids,at:done.data.installed_at}:null,
      lines:equipment.map(item=>({...item,tracksSerials:tracks.get(item.productId)??false,
        // In-stock serials to pick from, by location, so serial numbers are chosen rather than typed.
        serialsInStock:(units.data??[]).filter((unit:any)=>unit.product_id===item.productId).map((unit:any)=>({locationId:unit.location_id,serialNumber:unit.serial_number}))})),
      locations:locations.data??[],
      // Where this quote's own stock is held: that location is the natural one to install from.
      heldAt:[...new Set((holds.data??[]).map((hold:any)=>hold.location_id))]});
  }catch(error){return fail(res,error,'Could not load the quote’s equipment');}});
  router.post(installPath,async(req,res)=>{try{
    const t=await resolve(req);if(!gate(t,'write',res))return;
    if(!canInstall(t))return res.status(403).json({error:'Recording installed equipment needs stock and job access',code:'QUOTE_INSTALL_DENIED'});
    const b=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body:null;
    const serials=b?.serials;
    const serialsOk=serials===undefined||(serials&&typeof serials==='object'&&!Array.isArray(serials)&&Object.keys(serials).length<=100&&
      Object.entries(serials).every(([line,list])=>/^[1-9][0-9]{0,2}$/.test(line)&&Array.isArray(list)&&list.length>=1&&list.length<=500&&
        list.every(item=>typeof item==='string'&&item.trim().length>=1&&item.trim().length<=120)));
    if(!UUID.test(req.params.installationId)||!b||Object.keys(b).some(key=>!['locationId','serials'].includes(key))||typeof b.locationId!=='string'||!UUID.test(b.locationId)||!serialsOk)
      return res.status(422).json({error:'Choose the stock location and the serial numbers',code:'QUOTE_INSTALL_EQUIPMENT_INVALID'});
    const payload:Record<string,unknown>={locationId:b.locationId};
    if(serials)payload.serials=Object.fromEntries(Object.entries(serials as Record<string,string[]>).map(([line,list])=>[line,list.map(item=>item.trim())]));
    const {data,error}=await db.rpc('install_quote_equipment',{p_org:t.organizationId,p_actor:t.actorId,p_installation:req.params.installationId,p_payload:payload});
    if(error){
      const message=String(error.message??'');
      const hit=MOVEMENT_ERRORS.find(([code])=>message.includes(code));
      if(hit)return res.status(hit[1]).json({error:hit[2],code:hit[0]});
      throw error;
    }
    await audit(t,'STOCK_QUOTE_EQUIPMENT_INSTALLED','installation_order',req.params.installationId,{deliveryId:data.deliveryId,assets:(data.assetIds??[]).length,duplicate:data.duplicate});
    return res.status(data.duplicate?200:201).json(data);
  }catch(error){return fail(res,error,'Could not record the installed equipment');}});

  router.post('/movements', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
      if (!b || typeof b.id !== 'string' || !UUID.test(b.id) || !MOVEMENT_TYPES.includes(b.movementType) || typeof b.productId !== 'string' || !UUID.test(b.productId))
        return res.status(422).json({ error: 'Check the movement details', code: 'STOCK_MOVEMENT_INVALID' });
      const { id, ...payload } = b;
      const { data, error } = await db.rpc('record_stock_movement', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_movement_id: id, p_payload: payload });
      if (error) {
        const message = String(error.message ?? '');
        const hit = MOVEMENT_ERRORS.find(([code]) => message.includes(code));
        if (hit) return res.status(hit[1]).json({ error: hit[2], code: hit[0] });
        throw error;
      }
      await audit(t, 'STOCK_MOVEMENT_RECORDED', 'stock_movement', data.id, { movementType: data.movement_type, productId: data.product_id, quantity: data.quantity });
      return res.status(201).json({ movement: data });
    } catch (error) { return fail(res, error, 'Could not record this movement'); }
  });

  // Buying, counting and after-sales (migration 242). Each write goes through one database function.
  const forward = (path: string, fn: string, mode: 'stock' | 'purchasing', shape: (req: Request) => Record<string, unknown> | null, action: string, fallback: string, extraPermission?:string) =>
    router.post(path, async (req, res) => {
      try {
        const t = await resolve(req);
        if (!t.operatingContext.capabilities.includes('STOCK')) return res.status(409).json({ error: 'Turn on Stock to use it', code: 'CAPABILITY_NOT_ENABLED' });
        const permission = mode === 'stock' ? 'stock.write' : 'purchasing.write';
        if (!t.permissions.includes(permission)) return res.status(403).json({ error: mode === 'stock' ? 'Your role cannot change stock' : 'Ordering needs purchasing access', code: 'MISSING_PERMISSION', permission });
        if(extraPermission&&!t.permissions.includes(extraPermission))return res.status(403).json({error:'Your role cannot read the source evidence',code:'MISSING_PERMISSION',permission:extraPermission});
        const args = shape(req);
        if (!args) return res.status(422).json({ error: 'Check the details', code: 'STOCK_REQUEST_INVALID' });
        const { data, error } = await db.rpc(fn, { p_organization_id: t.organizationId, p_actor_id: t.actorId, ...args });
        if (error) { const hit = MOVEMENT_ERRORS.find(([code]) => String(error.message ?? '').includes(code)); if (hit) return res.status(hit[1]).json({ error: hit[2], code: hit[0] }); throw error; }
        await audit(t, action, 'stock', String((data as any)?.id ?? Object.values(args)[0]), {});
        return res.status(201).json({ result: data ?? null });
      } catch (error) { return fail(res, error, fallback); }
    });
  const obj = (req: Request) => req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, any> : null;
  const withId = (idKey: string) => (req: Request) => { const b = obj(req); if (!b || typeof b.id !== 'string' || !UUID.test(b.id)) return null; const { id, ...payload } = b; return { [idKey]: id, p_payload: payload }; };
  const pathId = (idKey: string, param: string, extra?: (b: Record<string, any>) => Record<string, unknown> | null) => (req: Request) => {
    if (!UUID.test(String(req.params[param]))) return null;
    const more = extra ? extra(obj(req) ?? {}) : {};
    return more ? { [idKey]: req.params[param], ...more } : null;
  };
  router.get('/market-offers/:offerId',async(req,res)=>{
    try{
      const t=await resolve(req);
      if(!t.operatingContext.capabilities.includes('STOCK'))return res.status(409).json({error:'Turn on Stock to use it'});
      if(!t.permissions.includes('purchasing.write'))return res.status(403).json({error:'Ordering needs purchasing access'});
      if(!UUID.test(req.params.offerId))return res.status(404).json({error:'Market offer not found'});
      const {data,error}=await db.rpc('read_market_offer_for_purchase',{p_organization_id:t.organizationId,p_actor_id:t.actorId,p_offer_id:req.params.offerId});
      if(error)throw error;
      res.set('Cache-Control','no-store');return res.json({offer:data,organizationId:t.organizationId});
    }catch(error){
      // The RPC deliberately conceals offers from a different verified buyer.
      // Return the same safe domain refusals as the purchase-order route.
      if(error && typeof error==='object'){const hit=MOVEMENT_ERRORS.find(([code])=>String((error as {message?:unknown}).message??'').includes(code));if(hit)return res.status(hit[1]).json({error:hit[2],code:hit[0]});}
      return fail(res,error,'Could not load this Market offer');
    }
  });
  forward('/market-offers/:offerId/purchase-order','prepare_market_offer_purchase','purchasing',req=>{
    const b=obj(req);if(!b||!UUID.test(req.params.offerId)||Object.keys(b).some(k=>!['id','supplierId','productId','confirmed','expectedVersion'].includes(k))
      ||!UUID.test(String(b.id??''))||!UUID.test(String(b.supplierId??''))||!UUID.test(String(b.productId??''))||b.confirmed!==true||typeof b.expectedVersion!=='string'||! /^[a-f0-9]{32}$/.test(b.expectedVersion))return null;
    return {p_offer_id:req.params.offerId,p_order_id:b.id,p_supplier_id:b.supplierId,p_product_id:b.productId,p_confirmed:true,p_expected_version:b.expectedVersion};
  },'MARKET_OFFER_PURCHASE_PREPARED','Could not prepare this Market purchase');
  forward('/purchase-orders/:orderId/market-cost','record_market_purchase_cost_evidence','purchasing',req=>{
    const b=obj(req);if(!b||!UUID.test(String(req.params.orderId))||Object.keys(b).some(k=>!['id','documentId','actualTotal','currency','reference','confirmed','supersedesId','correctionReason'].includes(k))
    ||!UUID.test(String(b.id??''))||!UUID.test(String(b.documentId??''))||typeof b.actualTotal!=='number'||!Number.isFinite(b.actualTotal)||b.actualTotal<=0||b.actualTotal>999999999999.99
    ||typeof b.currency!=='string'||!/^[A-Z]{3}$/.test(b.currency)||typeof b.reference!=='string'||b.reference.trim().length<3||b.reference.length>200||b.confirmed!==true
    ||(b.supersedesId!==undefined&&!UUID.test(String(b.supersedesId)))||(b.correctionReason!==undefined&&(typeof b.correctionReason!=='string'||b.correctionReason.trim().length<3||b.correctionReason.length>400)))return null;
    return {p_order_id:req.params.orderId,p_record_id:b.id,p_document_id:b.documentId,p_actual_total:b.actualTotal,p_currency:b.currency,p_reference:b.reference,p_confirmed:true,p_supersedes_id:b.supersedesId??null,p_correction_reason:b.correctionReason??null};
  },'MARKET_PURCHASE_COST_RECORDED','Could not record the actual landed cost','observation.read');
  forward('/purchase-orders', 'save_purchase_order', 'purchasing', withId('p_order_id'), 'PURCHASE_ORDER_SAVED', 'Could not save this order');
  forward('/purchase-orders/:orderId/status', 'set_purchase_order_status', 'purchasing', pathId('p_order_id', 'orderId', b => ['ORDERED','DRAFT','CANCELLED','CLOSED'].includes(b.status) && (b.reason === undefined || typeof b.reason === 'string') ? { p_status: b.status, p_reason: b.reason ?? null } : null), 'PURCHASE_ORDER_STATUS_CHANGED', 'Could not update this order');
  forward('/purchase-orders/:orderId/receipts', 'receive_purchase_order', 'stock', req => { const b = obj(req); if (!b || typeof b.id !== 'string' || !UUID.test(b.id) || !UUID.test(String(req.params.orderId))) return null; const { id, ...payload } = b; return { p_receipt_id: id, p_payload: { ...payload, purchaseOrderId: req.params.orderId } }; }, 'PURCHASE_ORDER_RECEIVED', 'Could not receive against this order');
  forward('/counts', 'start_stock_count', 'stock', withId('p_count_id'), 'STOCK_COUNT_STARTED', 'Could not start this count');
  forward('/counts/:countId/lines', 'record_stock_count_line', 'stock', pathId('p_count_id', 'countId', b => ({ p_payload: b })), 'STOCK_COUNT_LINE_RECORDED', 'Could not record this count');
  forward('/counts/:countId/submit', 'submit_stock_count', 'stock', pathId('p_count_id', 'countId'), 'STOCK_COUNT_SUBMITTED', 'Could not submit this count');
  forward('/counts/:countId/approve', 'approve_stock_count', 'stock', pathId('p_count_id', 'countId'), 'STOCK_COUNT_APPROVED', 'Could not approve this count');
  forward('/counts/:countId/cancel', 'cancel_stock_count', 'stock', pathId('p_count_id', 'countId'), 'STOCK_COUNT_CANCELLED', 'Could not cancel this count');
  forward('/faulty', 'record_faulty_stock_outcome', 'stock', withId('p_movement_id'), 'STOCK_FAULTY_OUTCOME', 'Could not record what happened to the faulty stock');
  forward('/swaps', 'swap_stock_unit', 'stock', withId('p_swap_id'), 'STOCK_UNIT_SWAPPED', 'Could not swap this unit');

  // What a finished visit used that stock still counts, ready to check in the form that takes it out.
  router.get('/visit-parts/:visitId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      if (!UUID.test(req.params.visitId)) return res.status(404).json({ error: 'Visit not found' });
      const [visit] = await visitPartsStillInStock(db, t.organizationId, { visitId: req.params.visitId });
      res.set('Cache-Control', 'private, no-store');
      if (!visit) return res.json({ visit: null });
      const [units, replaced] = await Promise.all([
        db.from('stock_units').select('product_id,serial_number,location_id').eq('organization_id', t.organizationId).eq('status', 'IN_STOCK').in('product_id', visit.parts.map(part => part.productId)).limit(1000),
        visit.assetId ? db.from('stock_units').select('product_id,serial_number').eq('organization_id', t.organizationId).eq('asset_id', visit.assetId).eq('status', 'INSTALLED').maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      if (units.error) throw units.error;
      if (replaced.error) throw replaced.error;
      const held = (part: { productId: string; serialNumber: string | null }) => (units.data ?? []).find((unit: any) => unit.product_id === part.productId && unit.serial_number.toLowerCase() === part.serialNumber?.toLowerCase()) as any;
      return res.json({ visit: { ...visit, parts: visit.parts.map(part => ({ ...part, serialNumber: held(part)?.serial_number ?? part.serialNumber, locationId: held(part)?.location_id ?? null,
        // The unit this one took the place of, when it is the same product and still recorded at the site.
        replacesSerial: part.tracksSerials && replaced.data?.product_id === part.productId && replaced.data.serial_number !== held(part)?.serial_number ? replaced.data.serial_number : null })) } });
    } catch (error) { return fail(res, error, 'Could not load the parts used on this visit'); }
  });
  router.get('/purchase-orders', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!t.operatingContext.capabilities.includes('STOCK')) return res.status(409).json({ error: 'Turn on Stock to use it', code: 'CAPABILITY_NOT_ENABLED' });
      if (!t.permissions.includes('purchasing.read') && !t.permissions.includes('stock.read')) return res.status(403).json({ error: 'Your role cannot see purchase orders', code: 'MISSING_PERMISSION' });
      const orders = await db.from('purchase_orders').select('id,po_number,supplier_party_id,status,expected_on,currency,notes,total,ordered_at,closed_reason,updated_at')
        .eq('organization_id', t.organizationId).order('updated_at', { ascending: false }).limit(100);
      if (orders.error) throw orders.error;
      const ids = (orders.data ?? []).map((o: any) => o.id);
      const [lines, suppliers] = await Promise.all([
        ids.length ? db.from('purchase_order_lines').select('purchase_order_id,line_number,product_id,quantity_ordered,quantity_received,unit_cost').eq('organization_id', t.organizationId).in('purchase_order_id', ids) : Promise.resolve({ data: [], error: null }),
        ids.length ? db.from('parties').select('id,display_name').eq('organization_id', t.organizationId).in('id', [...new Set((orders.data ?? []).map((o: any) => o.supplier_party_id))]) : Promise.resolve({ data: [], error: null }),
      ]);
      if ((lines as any).error) throw (lines as any).error;
      if ((suppliers as any).error) throw (suppliers as any).error;
      const names = new Map(((suppliers as any).data ?? []).map((p: any) => [p.id, p.display_name]));
      const origins=ids.length?await db.from('market_offer_purchase_origins').select('purchase_order_id,offer_snapshot').eq('organization_id',t.organizationId).in('purchase_order_id',ids):{data:[],error:null};
      if(origins.error)throw origins.error;
      const linked=(origins.data??[]).map((o:any)=>o.purchase_order_id);
      const canReadCost=t.permissions.includes('observation.read')&&(t.permissions.includes('purchasing.read')||t.permissions.includes('purchasing.write'));
      const [receipts,costs]=await Promise.all([
        linked.length?db.from('purchase_receipts').select('purchase_order_id,created_at').eq('organization_id',t.organizationId).in('purchase_order_id',linked):Promise.resolve({data:[],error:null}),
        linked.length&&canReadCost?db.from('market_purchase_cost_evidence').select('id,purchase_order_id,actual_total,currency,recorded_at,reference,evidence_document_id').eq('organization_id',t.organizationId).in('purchase_order_id',linked).order('recorded_at',{ascending:false}).order('id',{ascending:false}):Promise.resolve({data:[],error:null})
      ]);
      if(receipts.error)throw receipts.error;if(costs.error)throw costs.error;
      return res.json({ orders: (orders.data ?? []).map((o: any) => {
        const orderLines=((lines as any).data??[]).filter((l:any)=>l.purchase_order_id===o.id).sort((a:any,b:any)=>a.line_number-b.line_number);
        const origin=(origins.data??[]).find((r:any)=>r.purchase_order_id===o.id);
        const latestCost=(costs.data??[]).find((r:any)=>r.purchase_order_id===o.id)??null;
        return {...o,supplierName:names.get(o.supplier_party_id)??null,lines:orderLines,
          ...(origin?{marketOutcome:marketPurchaseOutcome(o,orderLines,origin,(receipts.data??[]).filter((r:any)=>r.purchase_order_id===o.id),latestCost,canReadCost,canReadCost&&t.permissions.includes('purchasing.write'))}:{})};
      }),
        canOrder: t.permissions.includes('purchasing.write'), canReceive: t.permissions.includes('stock.write') });
    } catch (error) { return fail(res, error, 'Could not load purchase orders'); }
  });

  // Counts are blind while open: the system quantity is only shown once the count is submitted.
  router.get('/counts', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const counts = await db.from('stock_counts').select('id,count_number,location_id,status,note,started_by_actor_id,submitted_by_actor_id,submitted_at,approved_by_actor_id,approved_at,created_at')
        .eq('organization_id', t.organizationId).order('created_at', { ascending: false }).limit(50);
      if (counts.error) throw counts.error;
      const ids = (counts.data ?? []).map((c: any) => c.id);
      const lines = ids.length ? await db.from('stock_count_lines').select('stock_count_id,product_id,counted_quantity,counted_serials,system_quantity,variance').eq('organization_id', t.organizationId).in('stock_count_id', ids) : { data: [], error: null };
      if (lines.error) throw lines.error;
      return res.json({ counts: (counts.data ?? []).map((c: any) => ({ ...c, mine: c.submitted_by_actor_id === t.actorId,
        lines: (lines.data ?? []).filter((l: any) => l.stock_count_id === c.id).map((l: any) => c.status === 'OPEN' ? { product_id: l.product_id, counted_quantity: l.counted_quantity, counted_serials: l.counted_serials } : l) })) });
    } catch (error) { return fail(res, error, 'Could not load stock counts'); }
  });

  // Spreadsheet import: products plus opening stock. Re-running the same import never receives twice:
  // each row's movement id is derived from the import id and row number.
  router.post('/import', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'write', res)) return;
      const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
      if (!b || typeof b.importId !== 'string' || !UUID.test(b.importId) || !Array.isArray(b.rows) || b.rows.length < 1 || b.rows.length > 500)
        return res.status(422).json({ error: 'Choose a spreadsheet with between 1 and 500 rows', code: 'STOCK_IMPORT_INVALID' });
      const [productRows, locationRows] = await Promise.all([
        db.from('stock_products').select('id,sku,tracks_serials').eq('organization_id', t.organizationId).limit(5000),
        db.from('stock_locations').select('id,name,status').eq('organization_id', t.organizationId).limit(1000),
      ]);
      if (productRows.error) throw productRows.error;
      if (locationRows.error) throw locationRows.error;
      const products = new Map((productRows.data ?? []).map((p: any) => [String(p.sku).trim().toLowerCase(), p]));
      const locations = new Map((locationRows.data ?? []).map((l: any) => [String(l.name).trim().toLowerCase(), l]));
      const results: { row: number; sku: string; product: 'created' | 'existing' | 'failed'; received?: number; kept?: boolean; error?: string }[] = [];
      const receivedNow = new Set<string>();
      for (const [index, raw] of (b.rows as any[]).entries()) {
        const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        const sku = text(row.sku, 64), name = text(row.name, 200);
        const result: (typeof results)[number] = { row: index + 1, sku: typeof sku === 'string' ? sku : '', product: 'failed' };
        results.push(result);
        try {
          if (!sku) { result.error = 'SKU is missing or longer than 64 characters'; continue; }
          let product: any = products.get(sku.toLowerCase());
          if (product) result.product = 'existing';
          else {
            if (!name) { result.error = 'Name is missing'; continue; }
            const category = row.category === undefined ? null : text(row.category, 80), unit = row.unit === undefined ? null : text(row.unit, 20);
            const reorder = row.reorderLevel === undefined ? null : amount(row.reorderLevel), cost = row.unitCost === undefined ? null : amount(row.unitCost), price = row.salePrice === undefined ? null : amount(row.salePrice);
            if (category === undefined || unit === undefined || reorder === undefined || cost === undefined || price === undefined) { result.error = 'Check the category, unit, reorder level and prices'; continue; }
            const { data, error } = await db.from('stock_products').insert({ organization_id: t.organizationId, sku, name, category, unit: unit || 'each',
              tracks_serials: row.tracksSerials === true, reorder_level: reorder ?? 0, unit_cost: cost, sale_price: price, created_by_actor_id: t.actorId })
              .select('id,sku,tracks_serials').single();
            if (error) throw error;
            product = data; products.set(sku.toLowerCase(), data); result.product = 'created';
          }
          const quantity = row.quantity === undefined || row.quantity === null || row.quantity === '' ? 0 : Number(row.quantity);
          if (!Number.isFinite(quantity) || quantity < 0) { result.error = 'Quantity must be zero or more'; continue; }
          if (quantity === 0) continue;
          const locationName = text(row.location, 120);
          if (!locationName) { result.error = 'Say which location holds this stock'; continue; }
          let location: any = locations.get(locationName.toLowerCase());
          if (!location) {
            const { data, error } = await db.from('stock_locations').insert({ organization_id: t.organizationId, name: locationName, location_type: 'WAREHOUSE' }).select('id,name,status').single();
            if (error) throw error;
            location = data; locations.set(locationName.toLowerCase(), data);
          }
          // A sheet is often updated and brought in again. Stock already counted at this location has moved
          // since, so its count here stays as it is instead of being added a second time.
          const place = product.id + ':' + location.id;
          if (result.product === 'existing' && !receivedNow.has(place)) {
            const { data: level, error: levelError } = await db.from('stock_levels').select('product_id').eq('organization_id', t.organizationId)
              .eq('product_id', product.id).eq('location_id', location.id).maybeSingle();
            if (levelError) throw levelError;
            if (level) { result.kept = true; continue; }
          }
          const serials = Array.isArray(row.serialNumbers) ? row.serialNumbers.filter((s: unknown) => typeof s === 'string' && s.trim()) : [];
          const digest = crypto.createHash('sha256').update(t.organizationId + ':' + b.importId + ':' + index).digest('hex');
          const movementId = [digest.slice(0, 8), digest.slice(8, 12), '5' + digest.slice(13, 16), ((parseInt(digest[16], 16) & 3) | 8).toString(16) + digest.slice(17, 20), digest.slice(20, 32)].join('-');
          const { error } = await db.rpc('record_stock_movement', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_movement_id: movementId,
            p_payload: { productId: product.id, movementType: 'RECEIVE', quantity, toLocationId: location.id, note: 'Opening stock from spreadsheet import', ...(serials.length ? { serialNumbers: serials } : {}) } });
          if (error) {
            const hit = MOVEMENT_ERRORS.find(([code]) => String(error.message ?? '').includes(code));
            result.error = hit ? hit[2] : 'Could not record the opening stock';
            continue;
          }
          receivedNow.add(place);
          result.received = quantity;
        } catch (rowError) {
          result.error = (rowError as any)?.code === '23505' ? 'This SKU or location name is already used' : 'Could not save this row';
        }
      }
      await audit(t, 'STOCK_IMPORTED', 'stock_import', b.importId, { rows: results.length, failed: results.filter(r => r.error).length });
      return res.json({ results, imported: results.filter(r => !r.error).length, failed: results.filter(r => r.error).length });
    } catch (error) { return fail(res, error, 'Could not import this spreadsheet'); }
  });

  return router;
}
