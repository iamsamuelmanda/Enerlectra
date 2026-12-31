import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';
import { readVatChanges, standardVat, vatChoices, zambiaDay, zeroRatingReviewedAfter } from '../services/vatRates.js';

// Quotes and invoices (migration 240). Every invoice is collected through Collections.
type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
import { quoteCustomerReplies } from '../services/quoteCustomerReplies.js';

const QUOTE_COLUMNS = 'id,quote_number,customer_id,prospect_party_id,site_id,status,valid_until,currency,notes,subtotal,tax_total,total,sent_at,accepted_at,accepted_by_name,acceptance_reference,closed_reason,created_at,updated_at';
const CREDIT_COLUMNS = 'id,credit_number,invoice_id,customer_id,reason,subtotal,tax_total,total,reduced_balance,refund_due,refund_status,refund_reference,refunded_at,created_at';
const INVOICE_COLUMNS = 'id,invoice_number,customer_id,site_id,quote_id,status,issue_date,due_date,currency,notes,subtotal,tax_total,total,collection_obligation_id,void_reason,created_at,updated_at';
const ERRORS_LIST: [string, number, string][] = [
  ['QUOTE_INSTALL_DENIED',403,'Installation access is required'],
  ['QUOTE_INSTALL_DISABLED',409,'Turn on Installations first'],
  ['QUOTE_INSTALL_NOT_ACCEPTED',409,'Only the current accepted quote with an open invoice can be handed off'],
  ['QUOTE_INSTALL_SITE_MISMATCH',422,'Confirm the installation site for this customer and quote'],
  ['QUOTE_INSTALL_EQUIPMENT_REQUIRED',422,'Select the quoted equipment for the installation'],
  ['QUOTE_INSTALL_ALREADY_LINKED',409,'This quote is already linked to an installation. Open the linked order.'],
  ['QUOTE_INSTALL_TARGET_MISMATCH',409,'The existing installation does not match this customer and site or already has a quote'],
  ['QUOTE_REVIEW_ALREADY_DECIDED', 409, 'The customer already responded to this quote version.'],
  ['QUOTE_REVIEW_UNAVAILABLE', 409, 'This quote review no longer matches the current quote.'],
  ['SALES_CAPABILITY_REQUIRED', 409, 'Turn on Quotes & invoices to use them'],
  ['SALES_AUTHORITY_REQUIRED', 403, 'Your role cannot change quotes or invoices'],
  ['SALES_REQUEST_CONFLICT', 409, 'This was already recorded with different details'],
  ['SALES_CUSTOMER_INVALID', 422, 'Choose an active customer'],
  ['SALES_QUOTE_RECIPIENT_REQUIRED',422,'Choose either a saved prospect or a customer'],
  ['SALES_PROSPECT_INVALID',422,'Choose an active prospect in this business'],
  ['SALES_PROSPECT_AUTHORITY_REQUIRED',403,'Your role cannot access prospect records'],
  ['SALES_ENQUIRY_AUTHORITY_REQUIRED',403,'Your role cannot access conversations'],
  ['SALES_ENQUIRY_INVALID',422,'The enquiry does not match this quote recipient'],
  ['CONTACT_CUSTOMER_AUTHORITY_REQUIRED',403,'A teammate with customer and contact access must confirm this prospect became a customer'],
  ['SALES_SITE_INVALID', 422, 'Choose an active site for this customer'],
  ['SALES_PRODUCT_INVALID', 422, 'Choose a product from your stock list'],
  ['SALES_LINES_REQUIRED', 422, 'Add at least one line with a price'],
  ['SALES_LINE_INVALID', 422, 'Each line needs a description, a quantity above zero, a price and a VAT rate from 0 to 100'],
  ['SALES_VAT_RATE_CHANGED', 409, 'The standard VAT rate has changed. The new rate is filled in now: check the total, then save again.'],
  ['SALES_QUOTE_VAT_CHANGED', 409, 'VAT has changed since this quote. Move it back to draft, check the VAT and save it, then send it again so the customer agrees to the new total.'],
  ['SALES_QUOTE_NOT_DRAFT', 409, 'Only a draft quote can be changed. Move it back to draft first.'],
  ['SALES_QUOTE_NOT_FOUND', 404, 'Quote not found'],
  ['SALES_QUOTE_STATUS_INVALID', 409, 'This quote cannot move to that status'],
  ['SALES_QUOTE_EXPIRED', 409, 'This quote has expired. Copy it into a new quote.'],
  ['SALES_ACCEPTED_BY_REQUIRED', 422, 'Say who accepted the quote'],
  ['SALES_DUE_DATE_INVALID', 422, 'Choose a due date from today onwards'],
  ['SALES_TOTAL_INVALID', 422, 'An invoice must be for more than zero'],
  ['SALES_INVOICE_NOT_FOUND', 404, 'Invoice not found'],
  ['SALES_INVOICE_HAS_PAYMENTS', 409, 'Payments are recorded against this invoice, so it cannot be voided'],
  ['SALES_TAX_REGISTERED', 409, 'ZRA has this tax invoice, or is about to, so it can’t be voided. It needs a ZRA credit note, which isn’t available here yet.'],
  ['SALES_TAX_CREDIT_UNAVAILABLE', 409, 'ZRA has this tax invoice, or is about to. Its credit note must be registered with ZRA too, which isn’t available here yet.'],
  ['SALES_REASON_REQUIRED', 422, 'Give a reason of at least 3 characters'],
  ['SALES_QUOTE_INVALID', 422, 'Check the quote details'],
  ['SALES_INVOICE_INVALID', 422, 'Check the invoice details'],
  ['SALES_ACCEPTANCE_INVALID', 422, 'Check the acceptance details'],
  ['SALES_INVOICE_VOID', 409, 'This invoice is void'],
  ['SALES_LINE_NOT_STOCK', 422, 'Only lines for stock products can be delivered'],
  ['SALES_OVER_DELIVERY', 409, 'That is more than is still to be delivered on this line'],
  ['SALES_OVER_CREDIT', 409, 'That is more than is still uncredited on this line'],
  ['SALES_CREDIT_NOT_FOUND', 404, 'Credit note not found'],
  ['SALES_NO_REFUND_DUE', 409, 'No refund is due on this credit note'],
  ['SALES_REFUND_REFERENCE_REQUIRED', 422, 'Enter the refund payment reference'],
  ['SALES_DELIVERY_INVALID', 422, 'Choose the location the goods leave from'],
  ['SALES_CREDIT_INVALID', 422, 'Check the credit note details'],
  ['STOCK_AUTHORITY_REQUIRED', 403, 'Moving goods in or out of stock needs stock access'],
  ['STOCK_NOT_ENOUGH', 409, 'There is not enough stock at that location'],
  ['STOCK_SERIALS_REQUIRED', 422, 'Enter one serial number for each unit'],
  ['STOCK_SERIAL_NOT_AT_LOCATION', 409, 'One of these serial numbers is not in stock at that location'],
  ['STOCK_SERIAL_NOT_OUT', 409, 'One of these serial numbers was not delivered'],
  ['STOCK_CAPABILITY_REQUIRED', 409, 'Turn on Stock to move goods'],
];
// Longest code first, so STOCK_NOT_ENOUGH_FAULTY is not read as STOCK_NOT_ENOUGH.
const ERRORS = [...ERRORS_LIST].sort((a, b) => b[0].length - a[0].length);
const body = (req: Request): Record<string, any> | null => req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;

export function createSalesRouter(db: SupabaseClient): Router {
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
    const message = String((error as any)?.message ?? '');
    const hit = ERRORS.find(([code]) => message.includes(code));
    if (hit) return res.status(hit[1]).json({ error: hit[2], code: hit[0] });
    return res.status(500).json({ error: fallback, code: 'SALES_OPERATION_FAILED' });
  };
  function gate(t: Tenant, mode: 'read' | 'write', res: Response) {
    if (!t.operatingContext.capabilities.includes('SALES')) { res.status(409).json({ error: 'Turn on Quotes & invoices to use them', code: 'CAPABILITY_NOT_ENABLED' }); return false; }
    const permission = mode === 'read' ? 'sales.read' : 'sales.write';
    if (!t.permissions.includes(permission)) { res.status(403).json({ error: 'Your role cannot ' + (mode === 'read' ? 'see' : 'change') + ' quotes or invoices', code: 'MISSING_PERMISSION', permission }); return false; }
    return true;
  }
  const audit = (t: Tenant, action: string, type: string, id: string, metadata: Record<string, unknown>) => recordAudit(db, {
    organizationId: t.organizationId, actorId: t.actorId, action, resourceType: type, resourceId: id, outcome: 'SUCCESS',
    correlationId: t.correlationId, requestId: t.requestId, source: t.source, sourceIp: t.sourceIp, userAgent: t.userAgent, metadata,
  });
  const rpc = async (name: string, args: Record<string, unknown>) => { const { data, error } = await db.rpc(name, args); if (error) throw error; return data; };
  const customerNames = async (t: Tenant, ids: string[]) => {
    if (!ids.length || !t.permissions.includes('customer.read')) return new Map<string, string>();
    const { data, error } = await db.from('customers').select('id,name').eq('organization_id', t.organizationId).in('id', ids);
    if (error) throw error;
    return new Map((data ?? []).map((c: any) => [c.id, c.name]));
  };
  const prospectNames = async (t: Tenant, ids: string[]) => {
    if (!ids.length || !t.permissions.includes('relationship.read')) return new Map<string,string>();
    const {data,error} = await db.from('parties').select('id,display_name').eq('organization_id',t.organizationId).in('id',ids);
    if(error) throw error;
    return new Map((data??[]).map((party:any)=>[party.id,party.display_name]));
  };
  // Paid and outstanding come from the invoice's collection obligation, the single record of payment.
  const withPayment = async (t: Tenant, invoices: any[]) => {
    const ids = invoices.map(i => i.collection_obligation_id);
    const obligations = ids.length ? await db.from('collection_obligations').select('id,amount_due,amount_allocated,status,due_at').eq('organization_id', t.organizationId).in('id', ids) : { data: [], error: null };
    if (obligations.error) throw obligations.error;
    const byId = new Map((obligations.data ?? []).map((o: any) => [o.id, o]));
    const today = new Date().toISOString().slice(0, 10);
    return invoices.map(i => {
      const o: any = byId.get(i.collection_obligation_id);
      const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100), total = cents(i.total);
      // A credit note lowers what the obligation asks for; one that credits everything still unpaid cancels it.
      const due = i.status === 'VOID' || o?.status === 'CANCELLED' ? 0 : o ? Math.min(total, cents(o.amount_due)) : total;
      const paid = Number(o?.amount_allocated ?? 0), outstanding = Math.max(0, due - cents(paid)) / 100;
      const credited = i.status === 'VOID' ? 0 : (total - due) / 100;
      const paymentStatus = i.status === 'VOID' ? 'VOID' : outstanding === 0 ? (paid === 0 && credited > 0 ? 'CREDITED' : 'PAID') : paid > 0 ? 'PART_PAID' : i.due_date < today ? 'OVERDUE' : 'UNPAID';
      return { ...i, paid, credited, outstanding, paymentStatus, collectionStatus: o?.status ?? null };
    });
  };
  const lines = async (t: Tenant, kind: 'QUOTE' | 'INVOICE', id: string) => {
    const { data, error } = await db.from('sales_document_lines').select('line_number,product_id,description,quantity,unit_price,tax_rate,line_subtotal,line_tax,vat_category,quantity_delivered,quantity_credited,quantity_restocked')
      .eq('organization_id', t.organizationId).eq('document_kind', kind).eq('document_id', id).order('line_number', { ascending: true });
    if (error) throw error;
    return data ?? [];
  };

  /** Today's VAT, and the type each product was last given, so nobody picks "zero-rated" again on every sale. */
  const vatToday = async (t: Tenant) => {
    const day = zambiaDay(new Date()), changes = await readVatChanges(db), standard = standardVat(changes, day).rate, review = zeroRatingReviewedAfter(changes, day);
    const { data, error } = await db.from('tax_item_details').select('product_id,vat_category,updated_at').eq('organization_id', t.organizationId).not('product_id', 'is', null).neq('vat_category', 'A').limit(1000);
    if (error) throw error;
    return { standard, choices: vatChoices(standard), products: Object.fromEntries((data ?? []).filter((row: any) => row.vat_category !== 'C3' || review === null || Date.parse(row.updated_at) >= review).map((row: any) => [row.product_id, row.vat_category])) };
  };

  router.get('/summary', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const [quotes, invoices, vat] = await Promise.all([
        db.from('quotes').select(QUOTE_COLUMNS).eq('organization_id', t.organizationId).order('updated_at', { ascending: false }).limit(200),
        db.from('invoices').select(INVOICE_COLUMNS).eq('organization_id', t.organizationId).order('created_at', { ascending: false }).limit(200),
        vatToday(t),
      ]);
      if (quotes.error) throw quotes.error;
      if (invoices.error) throw invoices.error;
      const names = await customerNames(t, [...new Set([...(quotes.data ?? []), ...(invoices.data ?? [])].map((d: any) => d.customer_id).filter((id:any)=>typeof id==='string'&&UUID.test(id)))]);
      const prospects=await prospectNames(t,[...new Set((quotes.data??[]).map((q:any)=>q.prospect_party_id).filter((id:any)=>typeof id==='string'&&UUID.test(id)))]);
      const [invoiceRows, replies] = await Promise.all([withPayment(t, invoices.data ?? []), quoteCustomerReplies(db, t.organizationId, quotes.data ?? [])]);
      return res.json({
        quotes: (quotes.data ?? []).map((q: any) => ({ ...q, customerReply: replies.get(q.id)?.decision ?? null, customerName: names.get(q.customer_id) ?? null, prospectName: prospects.get(q.prospect_party_id) ?? null })),
        invoices: invoiceRows.map((i: any) => ({ ...i, customerName: names.get(i.customer_id) ?? null })),
        outstanding: invoiceRows.reduce((sum: number, i: any) => sum + i.outstanding, 0),
        refundsDue: await (async () => { const r = await db.from('credit_notes').select('id,credit_number,invoice_id,customer_id,refund_due').eq('organization_id', t.organizationId).eq('refund_status', 'DUE'); if (r.error) throw r.error; return r.data ?? []; })(),
        canWrite: t.permissions.includes('sales.write'), vat,
      });
    } catch (error) { return fail(res, error, 'Could not load quotes and invoices'); }
  });

  const canHandoff=(t:Tenant)=>t.operatingContext.capabilities.includes('INSTALLATION')&&
    ['site.read','customer.read','work.execute'].every(permission=>t.permissions.includes(permission));
  router.get('/quotes/:quoteId/installation-handoff',async(req,res)=>{
    try{
      res.set('Cache-Control','private, no-store');
      const t=await resolve(req);if(!gate(t,'read',res))return;
      if(!canHandoff(t))return res.json({enabled:false});
      if(!UUID.test(req.params.quoteId))return res.status(404).json({error:'Quote not found'});
      const q=await db.from('quotes').select('id,status,site_id,customer_id').eq('organization_id',t.organizationId).eq('id',req.params.quoteId).maybeSingle();
      if(q.error)throw q.error;if(!q.data||q.data.status!=='ACCEPTED')return res.json({enabled:false});
      const linked=await db.from('native_quote_installation_handoffs').select('installation_id').eq('organization_id',t.organizationId).eq('quote_id',req.params.quoteId).maybeSingle();
      if(linked.error)throw linked.error;
      const issued=await db.from('invoices').select('id,currency,collection_obligation_id')
       .eq('organization_id',t.organizationId).eq('quote_id',req.params.quoteId).eq('status','ISSUED').maybeSingle();
      if(issued.error)throw issued.error;
      let payment:null|{currency:string;applied:number;outstanding:number;status:string}=null;
      if(issued.data){
       const balance=await db.from('collection_obligations').select('customer_id,currency,amount_due,amount_allocated,status')
        .eq('organization_id',t.organizationId).eq('id',issued.data.collection_obligation_id).maybeSingle();
       if(balance.error)throw balance.error;
       if(balance.data?.customer_id===q.data.customer_id&&balance.data.currency===issued.data.currency){
        const due=Number(balance.data.amount_due),applied=Number(balance.data.amount_allocated);
        if(Number.isFinite(due)&&Number.isFinite(applied)&&due>=0&&applied>=0&&applied<=due)
         payment={currency:balance.data.currency,applied,outstanding:(Math.round(due*100)-Math.round(applied*100))/100,status:balance.data.status};
       }
      }
      const checkSite=typeof req.query.siteId==='string'?req.query.siteId:q.data.site_id;
      if(!checkSite)return res.json({enabled:true,installationId:linked.data?.installation_id??null,installations:[],payment});
      if(!UUID.test(checkSite)||q.data.site_id&&checkSite!==q.data.site_id)return res.status(422).json({error:'Choose the site shown on the quote'});
      const rows=await db.from('installation_orders').select('id,title,status').eq('organization_id',t.organizationId).eq('customer_id',q.data.customer_id)
        .eq('site_id',checkSite).in('status',['OPEN','PLANNED','SCHEDULED','IN_PROGRESS','ON_HOLD']).order('created_at',{ascending:false}).limit(30);
      if(rows.error)throw rows.error;
      return res.json({enabled:true,installationId:linked.data?.installation_id??null,installations:rows.data??[],payment});
    }catch(error){return fail(res,error,'Could not check the installation handoff');}
  });
  router.post('/quotes/:quoteId/installation-handoff',async(req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'write',res))return;
      if(!canHandoff(t))return res.status(403).json({error:'Installation access is required'});
      const b=body(req);
      if(!UUID.test(req.params.quoteId)||!b||Object.keys(b).some(key=>!['expectedVersion','siteId','installationId','lineNumbers'].includes(key))||
         typeof b.expectedVersion!=='string'||b.expectedVersion.length>35||!Number.isFinite(Date.parse(b.expectedVersion))||
         typeof b.siteId!=='string'||!UUID.test(b.siteId)||
         (b.installationId!=null&&(typeof b.installationId!=='string'||!UUID.test(b.installationId)))||
         !Array.isArray(b.lineNumbers)||b.lineNumbers.length<1||b.lineNumbers.length>100||
         b.lineNumbers.some(line=>!Number.isInteger(line)||line<1||line>200))
        return res.status(422).json({error:'Confirm the site and choose the equipment from this quote'});
      const result=await rpc('handoff_native_quote_to_installation',{p_org:t.organizationId,p_actor:t.actorId,p_quote:req.params.quoteId,
        p_version:b.expectedVersion,p_site:b.siteId,p_existing:b.installationId??null,p_lines:b.lineNumbers});
      await audit(t,'sales.quote.installation_handoff','quote',req.params.quoteId,{installationId:result.installationId,duplicate:result.duplicate});
      return res.status(result.duplicate?200:201).json(result);
    }catch(error){return fail(res,error,'Could not hand off this quote to Installation');}
  });

  router.get('/quotes/:quoteId/customer-review', async (req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'read',res))return;
      if(!UUID.test(req.params.quoteId))return res.status(404).json({error:'Quote not found'});
      res.set('Cache-Control','private, no-store');
      const result=await db.from('quote_customer_review_links').select('id,quote_version,created_at,expires_at,revoked_at,decision,decided_at,decided_by_name,finalized_invoice_id')
        .eq('organization_id',t.organizationId).eq('quote_id',req.params.quoteId).order('created_at',{ascending:false}).limit(30);
      if(result.error)throw result.error;
      return res.json({reviews:result.data??[]});
    }catch(error){return fail(res,error,'Could not load customer decisions');}
  });
  router.post('/quotes/:quoteId/customer-review',async(req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'write',res))return;
      const b=body(req);
      if(!UUID.test(req.params.quoteId)||!b||Object.keys(b).some(key=>key!=='expectedVersion')||
       typeof b.expectedVersion!=='string'||b.expectedVersion.length>35||!Number.isFinite(Date.parse(b.expectedVersion)))
        return res.status(422).json({error:'Reload and review the current quote before sharing'});
      const token=crypto.randomBytes(32).toString('base64url');
      const data=await rpc('issue_quote_customer_review',{p_org:t.organizationId,p_actor:t.actorId,p_quote:req.params.quoteId,
        p_version:b.expectedVersion,p_token_hash:crypto.createHash('sha256').update(token).digest('hex')});
      res.set('Cache-Control','private, no-store');
      return res.status(201).json({review:data,token});
    }catch(error){return fail(res,error,'Could not create the customer review link');}
  });
  router.post('/quotes/:quoteId/customer-review/:linkId/revoke',async(req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'write',res))return;
      if(!UUID.test(req.params.quoteId)||!UUID.test(req.params.linkId)||Object.keys(body(req)??{}).length)
        return res.status(422).json({error:'Choose a customer review link'});
      await rpc('revoke_quote_customer_review',{p_org:t.organizationId,p_actor:t.actorId,p_quote:req.params.quoteId,p_link:req.params.linkId});
      return res.json({revoked:true});
    }catch(error){return fail(res,error,'Could not revoke the review link');}
  });
  router.post('/quotes/:quoteId/customer-review/:linkId/finalize',async(req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'write',res))return;
      if(!t.operatingContext.capabilities.includes('COLLECTIONS'))return res.status(409).json({error:'Turn on Collections to raise the invoice'});
      const b=body(req);
      if(!UUID.test(req.params.quoteId)||!UUID.test(req.params.linkId)||!b||Object.keys(b).some(key=>key!=='dueDate')||
        (b.dueDate!=null&&(typeof b.dueDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate))))
        return res.status(422).json({error:'Check the approval and invoice due date'});
      const invoice=await rpc('finalize_quote_customer_review',{p_org:t.organizationId,p_actor:t.actorId,p_quote:req.params.quoteId,p_link:req.params.linkId,p_due:b.dueDate??null});
      await audit(t,'sales.quote.customer_review_finalized','quote',req.params.quoteId,{invoiceId:invoice.id});
      return res.json({invoice});
    }catch(error){return fail(res,error,'Could not raise an invoice from the customer approval');}
  });

  const enquiryContext=async(t:Tenant,messageId:string,customerId:string|null,prospectId:string|null)=>{
    if(!t.permissions.includes('communication.read'))return null;
    const enquiry=await rpc('read_quote_enquiry',{p_org:t.organizationId,p_actor:t.actorId,p_message:messageId,p_customer:customerId,p_prospect:prospectId});
    if(!enquiry)return null;
    // Which conversation it belongs to, so staff can answer from the quote itself.
    const {data:source,error}=await db.from('communication_messages').select('connection_id,contact_id').eq('organization_id',t.organizationId).eq('id',messageId).maybeSingle();
    if(error)throw error;
    return {...(enquiry as Record<string,unknown>),connectionId:source?.connection_id??null,contactId:source?.contact_id??null};
  };
  router.get('/quote-enquiry/:messageId',async(req,res)=>{
    try{
      const t=await resolve(req);if(!gate(t,'write',res))return;
      const customer=typeof req.query.customerId==='string'?req.query.customerId:null;
      const prospect=typeof req.query.prospectId==='string'?req.query.prospectId:null;
      if(!UUID.test(req.params.messageId)||!!customer===!!prospect||(customer&&!UUID.test(customer))||(prospect&&!UUID.test(prospect)))return res.status(422).json({error:'Choose the original enquiry recipient'});
      if(!t.permissions.includes('communication.read'))return res.status(403).json({error:'Your role cannot access conversations'});
      const enquiry=await enquiryContext(t,req.params.messageId,customer,prospect);
      if(!enquiry)return res.status(404).json({error:'Enquiry not found for this recipient'});
      return res.json({enquiry,organizationId:t.organizationId});
    }catch(error){return fail(res,error,'Could not load the original enquiry');}
  });

  router.get('/quotes/:quoteId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      if (!UUID.test(req.params.quoteId)) return res.status(404).json({ error: 'Quote not found', code: 'SALES_QUOTE_NOT_FOUND' });
      const { data, error } = await db.from('quotes').select(`${QUOTE_COLUMNS},source_enquiry_message_id` as const).eq('organization_id', t.organizationId).eq('id', req.params.quoteId).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Quote not found', code: 'SALES_QUOTE_NOT_FOUND' });
      const names=await prospectNames(t,data.prospect_party_id?[data.prospect_party_id]:[]);
      const {source_enquiry_message_id:source,...quote}=data;
      const enquiry=source?await enquiryContext(t,source,data.customer_id??null,data.prospect_party_id??null):null;
      return res.json({ quote: {...quote,prospectName:names.get(data.prospect_party_id)??null}, lines: await lines(t, 'QUOTE', data.id), enquiry });
    } catch (error) { return fail(res, error, 'Could not load this quote'); }
  });

  router.get('/invoices/:invoiceId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      if (!UUID.test(req.params.invoiceId)) return res.status(404).json({ error: 'Invoice not found', code: 'SALES_INVOICE_NOT_FOUND' });
      const { data, error } = await db.from('invoices').select(INVOICE_COLUMNS).eq('organization_id', t.organizationId).eq('id', req.params.invoiceId).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Invoice not found', code: 'SALES_INVOICE_NOT_FOUND' });
      const [invoice] = await withPayment(t, [data]);
      const credits = await db.from('credit_notes').select(CREDIT_COLUMNS).eq('organization_id', t.organizationId).eq('invoice_id', data.id).order('created_at', { ascending: true });
      if (credits.error) throw credits.error;
      return res.json({ invoice, lines: await lines(t, 'INVOICE', data.id), creditNotes: credits.data ?? [] });
    } catch (error) { return fail(res, error, 'Could not load this invoice'); }
  });

  const write = (path: string, handler: (t: Tenant, req: Request) => Promise<{ status: number; json: Record<string, unknown>; audit: [string, string, string, Record<string, unknown>] }>, fallback: string) =>
    router.post(path, async (req, res) => {
      try {
        const t = await resolve(req);
        if (!gate(t, 'write', res)) return;
        const result = await handler(t, req);
        if (result.status < 300) await audit(t, ...result.audit);
        return res.status(result.status).json(result.json);
      } catch (error) { return fail(res, error, fallback); }
    });
  const invalid = (code: string) => ({ status: 422, json: { error: ERRORS.find(([c]) => c === code)?.[2] ?? 'Check the details', code }, audit: ['', '', '', {}] as [string, string, string, Record<string, unknown>] });

  write('/quotes', async (t, req) => {
    const b = body(req);
    if (!b || typeof b.id !== 'string' || !UUID.test(b.id)) return invalid('SALES_QUOTE_INVALID');
    if(b.prospectPartyId!==undefined){
      if(typeof b.prospectPartyId!=='string'||!UUID.test(b.prospectPartyId)||b.customerId)return invalid('SALES_QUOTE_RECIPIENT_REQUIRED');
      if(!t.permissions.includes('relationship.read'))throw new Error('SALES_PROSPECT_AUTHORITY_REQUIRED');
    }
    if(b.sourceEnquiryMessageId!==undefined){
      if(typeof b.sourceEnquiryMessageId!=='string'||!UUID.test(b.sourceEnquiryMessageId))return invalid('SALES_ENQUIRY_INVALID');
      if(!t.permissions.includes('communication.read'))throw new Error('SALES_ENQUIRY_AUTHORITY_REQUIRED');
    }
    const { id, ...payload } = b;
    const quote = await rpc('save_quote', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_quote_id: id, p_payload: payload });
    return { status: 201, json: { quote }, audit: ['SALES_QUOTE_SAVED', 'quote', quote.id, { total: quote.total }] };
  }, 'Could not save this quote');

  write('/quotes/:quoteId/status', async (t, req) => {
    const b = body(req) ?? {};
    if (!UUID.test(req.params.quoteId) || !['SENT','DECLINED','EXPIRED','CANCELLED','DRAFT'].includes(b.status) || (b.reason !== undefined && typeof b.reason !== 'string')) return invalid('SALES_QUOTE_STATUS_INVALID');
    const quote = await rpc('set_quote_status', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_quote_id: req.params.quoteId, p_status: b.status, p_reason: b.reason ?? null });
    return { status: 200, json: { quote }, audit: ['SALES_QUOTE_STATUS_CHANGED', 'quote', quote.id, { status: b.status }] };
  }, 'Could not update this quote');

  write('/quotes/:quoteId/accept', async (t, req) => {
    const b = body(req);
    if (!UUID.test(req.params.quoteId) || !b || typeof b.invoiceId !== 'string' || !UUID.test(b.invoiceId)) return invalid('SALES_ACCEPTANCE_INVALID');
    const { invoiceId, ...payload } = b;
    const invoice = await rpc('accept_quote', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_quote_id: req.params.quoteId, p_invoice_id: invoiceId, p_payload: payload });
    return { status: 201, json: { invoice }, audit: ['SALES_QUOTE_ACCEPTED', 'invoice', invoice.id, { quoteId: req.params.quoteId }] };
  }, 'Could not accept this quote');

  write('/invoices', async (t, req) => {
    const b = body(req);
    if (!b || typeof b.id !== 'string' || !UUID.test(b.id)) return invalid('SALES_INVOICE_INVALID');
    const { id, ...payload } = b;
    const invoice = await rpc('create_invoice', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_invoice_id: id, p_payload: payload });
    return { status: 201, json: { invoice }, audit: ['SALES_INVOICE_RAISED', 'invoice', invoice.id, { total: invoice.total }] };
  }, 'Could not raise this invoice');

  write('/invoices/:invoiceId/void', async (t, req) => {
    const b = body(req) ?? {};
    if (!UUID.test(req.params.invoiceId) || typeof b.reason !== 'string') return invalid('SALES_REASON_REQUIRED');
    const invoice = await rpc('void_invoice', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_invoice_id: req.params.invoiceId, p_reason: b.reason });
    return { status: 200, json: { invoice }, audit: ['SALES_INVOICE_VOIDED', 'invoice', invoice.id, {}] };
  }, 'Could not void this invoice');

  write('/invoices/:invoiceId/deliveries', async (t, req) => {
    const b = body(req);
    if (!UUID.test(req.params.invoiceId) || !b || typeof b.id !== 'string' || !UUID.test(b.id)) return invalid('SALES_DELIVERY_INVALID');
    const { id, ...payload } = b;
    const invoice = await rpc('deliver_invoice', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_delivery_id: id, p_payload: { ...payload, invoiceId: req.params.invoiceId } });
    return { status: 201, json: { invoice }, audit: ['SALES_INVOICE_DELIVERED', 'invoice', invoice.id, {}] };
  }, 'Could not deliver these goods');

  write('/invoices/:invoiceId/credit-notes', async (t, req) => {
    const b = body(req);
    if (!UUID.test(req.params.invoiceId) || !b || typeof b.id !== 'string' || !UUID.test(b.id)) return invalid('SALES_CREDIT_INVALID');
    const { id, ...payload } = b;
    const creditNote = await rpc('create_credit_note', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_credit_id: id, p_payload: { ...payload, invoiceId: req.params.invoiceId } });
    return { status: 201, json: { creditNote }, audit: ['SALES_CREDIT_NOTE_RAISED', 'credit_note', creditNote.id, { total: creditNote.total }] };
  }, 'Could not raise this credit note');

  write('/credit-notes/:creditId/refund', async (t, req) => {
    const b = body(req) ?? {};
    if (!UUID.test(req.params.creditId) || typeof b.reference !== 'string') return invalid('SALES_REFUND_REFERENCE_REQUIRED');
    const creditNote = await rpc('record_credit_refund', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_credit_id: req.params.creditId, p_reference: b.reference });
    return { status: 200, json: { creditNote }, audit: ['SALES_REFUND_RECORDED', 'credit_note', creditNote.id, {}] };
  }, 'Could not record this refund');

  return router;
}
