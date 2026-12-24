import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';

// Quotes and invoices (migration 240). Every invoice is collected through Collections.
type Tenant = Awaited<ReturnType<ReturnType<typeof createTenantContextResolver>['resolve']>>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const QUOTE_COLUMNS = 'id,quote_number,customer_id,site_id,status,valid_until,currency,notes,subtotal,tax_total,total,sent_at,accepted_at,accepted_by_name,acceptance_reference,closed_reason,created_at,updated_at';
const CREDIT_COLUMNS = 'id,credit_number,invoice_id,customer_id,reason,subtotal,tax_total,total,reduced_balance,refund_due,refund_status,refund_reference,refunded_at,created_at';
const INVOICE_COLUMNS = 'id,invoice_number,customer_id,site_id,quote_id,status,issue_date,due_date,currency,notes,subtotal,tax_total,total,collection_obligation_id,void_reason,created_at,updated_at';
const ERRORS_LIST: [string, number, string][] = [
  ['SALES_CAPABILITY_REQUIRED', 409, 'Turn on Quotes & invoices to use them'],
  ['SALES_AUTHORITY_REQUIRED', 403, 'Your role cannot change quotes or invoices'],
  ['SALES_REQUEST_CONFLICT', 409, 'This was already recorded with different details'],
  ['SALES_CUSTOMER_INVALID', 422, 'Choose an active customer'],
  ['SALES_SITE_INVALID', 422, 'Choose an active site for this customer'],
  ['SALES_PRODUCT_INVALID', 422, 'Choose a product from your stock list'],
  ['SALES_LINES_REQUIRED', 422, 'Add at least one line with a price'],
  ['SALES_LINE_INVALID', 422, 'Each line needs a description, a quantity above zero, a price and a VAT rate from 0 to 100'],
  ['SALES_QUOTE_NOT_DRAFT', 409, 'Only a draft quote can be changed. Move it back to draft first.'],
  ['SALES_QUOTE_NOT_FOUND', 404, 'Quote not found'],
  ['SALES_QUOTE_STATUS_INVALID', 409, 'This quote cannot move to that status'],
  ['SALES_QUOTE_EXPIRED', 409, 'This quote has expired. Copy it into a new quote.'],
  ['SALES_ACCEPTED_BY_REQUIRED', 422, 'Say who accepted the quote'],
  ['SALES_DUE_DATE_INVALID', 422, 'Choose a due date from today onwards'],
  ['SALES_TOTAL_INVALID', 422, 'An invoice must be for more than zero'],
  ['SALES_INVOICE_NOT_FOUND', 404, 'Invoice not found'],
  ['SALES_INVOICE_HAS_PAYMENTS', 409, 'Payments are recorded against this invoice, so it cannot be voided'],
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
  // Paid and outstanding come from the invoice's collection obligation, the single record of payment.
  const withPayment = async (t: Tenant, invoices: any[]) => {
    const ids = invoices.map(i => i.collection_obligation_id);
    const obligations = ids.length ? await db.from('collection_obligations').select('id,amount_due,amount_allocated,status,due_at').eq('organization_id', t.organizationId).in('id', ids) : { data: [], error: null };
    if (obligations.error) throw obligations.error;
    const byId = new Map((obligations.data ?? []).map((o: any) => [o.id, o]));
    const today = new Date().toISOString().slice(0, 10);
    return invoices.map(i => {
      const o: any = byId.get(i.collection_obligation_id);
      const paid = Number(o?.amount_allocated ?? 0), outstanding = i.status === 'VOID' ? 0 : Math.max(0, Number(i.total) - paid);
      const paymentStatus = i.status === 'VOID' ? 'VOID' : outstanding === 0 ? 'PAID' : paid > 0 ? 'PART_PAID' : i.due_date < today ? 'OVERDUE' : 'UNPAID';
      return { ...i, paid, outstanding, paymentStatus, collectionStatus: o?.status ?? null };
    });
  };
  const lines = async (t: Tenant, kind: 'QUOTE' | 'INVOICE', id: string) => {
    const { data, error } = await db.from('sales_document_lines').select('line_number,product_id,description,quantity,unit_price,tax_rate,line_subtotal,line_tax,quantity_delivered,quantity_credited,quantity_restocked')
      .eq('organization_id', t.organizationId).eq('document_kind', kind).eq('document_id', id).order('line_number', { ascending: true });
    if (error) throw error;
    return data ?? [];
  };

  router.get('/summary', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      const [quotes, invoices] = await Promise.all([
        db.from('quotes').select(QUOTE_COLUMNS).eq('organization_id', t.organizationId).order('updated_at', { ascending: false }).limit(200),
        db.from('invoices').select(INVOICE_COLUMNS).eq('organization_id', t.organizationId).order('created_at', { ascending: false }).limit(200),
      ]);
      if (quotes.error) throw quotes.error;
      if (invoices.error) throw invoices.error;
      const names = await customerNames(t, [...new Set([...(quotes.data ?? []), ...(invoices.data ?? [])].map((d: any) => d.customer_id))]);
      const invoiceRows = await withPayment(t, invoices.data ?? []);
      return res.json({
        quotes: (quotes.data ?? []).map((q: any) => ({ ...q, customerName: names.get(q.customer_id) ?? null })),
        invoices: invoiceRows.map((i: any) => ({ ...i, customerName: names.get(i.customer_id) ?? null })),
        outstanding: invoiceRows.reduce((sum: number, i: any) => sum + i.outstanding, 0),
        refundsDue: await (async () => { const r = await db.from('credit_notes').select('id,credit_number,invoice_id,customer_id,refund_due').eq('organization_id', t.organizationId).eq('refund_status', 'DUE'); if (r.error) throw r.error; return r.data ?? []; })(),
        canWrite: t.permissions.includes('sales.write'),
      });
    } catch (error) { return fail(res, error, 'Could not load quotes and invoices'); }
  });

  router.get('/quotes/:quoteId', async (req, res) => {
    try {
      const t = await resolve(req);
      if (!gate(t, 'read', res)) return;
      if (!UUID.test(req.params.quoteId)) return res.status(404).json({ error: 'Quote not found', code: 'SALES_QUOTE_NOT_FOUND' });
      const { data, error } = await db.from('quotes').select(QUOTE_COLUMNS).eq('organization_id', t.organizationId).eq('id', req.params.quoteId).maybeSingle();
      if (error) throw error;
      if (!data) return res.status(404).json({ error: 'Quote not found', code: 'SALES_QUOTE_NOT_FOUND' });
      return res.json({ quote: data, lines: await lines(t, 'QUOTE', data.id) });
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
