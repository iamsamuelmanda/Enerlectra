import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { recordAudit } from '../services/audit.js';
import { encryptConnectorCredentials } from '../services/integrationCredentialVault.js';
import { signalWork } from '../services/workSignal.js';
import { itemClass, searchItemClasses } from '../services/taxInvoices/classes.js';
import { digitax, TaxError, type TaxProvider } from '../services/taxInvoices/digitax.js';
import { liveTaxInvoicesAllowed, taxInvoicesEnabled, TAX_PROVIDER, TAX_WAKE } from '../services/taxInvoices/index.js';
import { descriptionKey, MOST_DAYS_OLD, unitFor, UNIT_CHOICES } from '../services/taxInvoices/plan.js';
import { readTaxSale } from '../services/taxInvoices/records.js';
import { readVatChanges, standardVat, vatChoices, zambiaDay } from '../services/vatRates.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

const connectionProblem = (code: string | null) => !code ? null
  : code === 'TAX_KEY_REFUSED' ? 'DigiTax stopped accepting the key. No tax invoices are going out until it is entered again.'
  : code === 'TAX_LIVE_OFF' ? 'This DigiTax key is not the one that was connected. Enter it again.'
  : 'DigiTax could not be reached just now. Enerlectra keeps trying by itself.';
const VAT_NOT_READY = 'VAT is changing, and it isn’t confirmed yet which rate DigiTax will charge on this invoice. It waits until then, so ZRA never gets the wrong VAT.';
/** What went wrong and what to do about it, for the person looking at the invoice. */
function invoiceProblem(code: string | null, details: Record<string, any>): string | null {
  if (!code) return null;
  if (code === 'TAX_NOT_ENOUGH_STOCK') {
    const short = Array.isArray(details.short) ? details.short : [];
    return short.length ? 'Not enough in stock: ' + short.map((row: any) => row.item + ' (' + row.have + ' in stock, ' + row.need + ' on this invoice)').join(', ') + '. ZRA only accepts goods you have received. Receive them in Stock, then send again.'
      : 'ZRA’s stock count is too low for this invoice. Check the goods in Stock, then send again.';
  }
  if (code === 'TAX_REFUSED_BY_ZRA') return 'ZRA did not accept this tax invoice and gave no reason. Check the details below, then send again. It goes under a new number, so nothing is counted twice.';
  if (code === 'TAX_DETAILS_REFUSED') return 'DigiTax did not accept the details' + (details.item ? ' for ' + details.item : '') + '.' + (details.said ? ' It said: “' + String(details.said).slice(0, 200) + '”.' : '') + ' Correct them, then send again.';
  if (code === 'TAX_INVOICE_CREDITED') return 'This invoice has a credit note, so it can’t be sent as a new tax invoice.';
  if (code === 'TAX_VAT_NOT_READY') return VAT_NOT_READY;
  if (code === 'TAX_NUMBER_USED') return 'DigiTax already has other invoices with this number. Contact support.';
  return 'Something changed since this was sent. Check the details below, then send again.';
}
const planProblem: Record<string, string> = {
  INVOICE_VOID: 'This invoice is void.',
  TOO_OLD: 'This invoice is more than ' + MOST_DAYS_OLD + ' days old. ZRA no longer takes it.',
  TOTAL_DIFFERENT: 'The lines do not add up to the invoice total, so it can’t be sent.',
  NO_PRICE: 'This line has no price. ZRA needs a price on every line.',
  VAT_RATE: 'ZRA only takes the standard VAT rate for the day of the invoice, or 0%. This line has another rate.',
  VAT_MIXED: 'The same item is on this invoice with two different VAT types. ZRA only takes one.',
  VAT_NOT_READY: VAT_NOT_READY,
  VAT_DIFFERENT: 'The VAT on this line does not match the VAT type chosen for it.',
};

export function createTaxInvoicesRouter(authDb: SupabaseClient, db: SupabaseClient, options: { provider?: (apiKey: string) => TaxProvider; now?: () => Date } = {}): Router {
  const router = Router();
  const now = options.now ?? (() => new Date());
  const resolver = createTenantContextResolver(authDb);
  const tenant = (req: Request) => resolver.resolve({
    accessToken: req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : '',
    organizationId: req.header('x-organization-id') || undefined,
    correlationId: req.header('x-correlation-id') || crypto.randomUUID(), requestId: req.header('x-request-id') || crypto.randomUUID(), source: 'api',
  });
  type Tenant = Awaited<ReturnType<typeof tenant>>;
  const run = (permission: string | string[], work: (t: Tenant, req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const t = await tenant(req);
      // An invoice page asks this for every business, so "not here" is an ordinary answer.
      if (!taxInvoicesEnabled(t.organizationId) && req.method === 'GET' && (req.params.invoiceId || req.path === '/bills')) return res.json({ organizationId: t.organizationId, available: false });
      if (!taxInvoicesEnabled(t.organizationId)) return res.status(404).json({ error: 'Not available', code: 'TAX_INVOICES_OFF' });
      const needed = [permission].flat();
      if (!needed.some(key => t.permissions.includes(key))) return res.status(403).json({ error: 'Your role cannot do this', code: 'MISSING_PERMISSION', permission: needed[0] });
      return await work(t, req, res);
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'That did not work. Try again.', code: 'TAX_INVOICE_FAILED' });
    }
  };
  const audit = (t: Tenant, action: string, resourceType: string, resourceId: string, metadata: Record<string, unknown>) => recordAudit(db, { organizationId: t.organizationId, actorId: t.actorId, action, resourceType, resourceId,
    outcome: 'SUCCESS', correlationId: t.correlationId, requestId: t.requestId, source: t.source, sourceIp: t.sourceIp, userAgent: t.userAgent, metadata });
  const connectionOf = async (organizationId: string) => {
    const { data, error } = await db.from('integration_connections').select('id,configuration,sync_status,last_error_code,last_sync_at').eq('organization_id', organizationId).eq('provider_key', TAX_PROVIDER)
      .eq('status', 'ACTIVE').order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    return data as null | { id: string; configuration: Record<string, any>; sync_status: string; last_error_code: string | null; last_sync_at: string | null };
  };
  const connectionView = (row: NonNullable<Awaited<ReturnType<typeof connectionOf>>>) => ({ id: row.id, taxPin: row.configuration?.account_label ?? null, test: row.configuration?.mode !== 'LIVE',
    needsKey: row.sync_status === 'ERROR', problem: connectionProblem(row.last_error_code) });

  router.get('/connection', run('organization.manage', async (t, _req, res) => {
    const connection = await connectionOf(t.organizationId);
    return res.json({ organizationId: t.organizationId, connection: connection ? connectionView(connection) : null });
  }));

  // Each business enters its own key. It is tried with DigiTax first and kept encrypted; it is never shown again.
  router.post('/connection', run('organization.manage', async (t, req, res) => {
    const body = req.body;
    if (!object(body) || !only(body, ['apiKey']) || typeof body.apiKey !== 'string' || !/^[\x21-\x7e]{8,500}$/.test(body.apiKey.trim())) return res.status(400).json({ error: 'Paste the whole key, exactly as DigiTax shows it.', code: 'TAX_KEY_INVALID' });
    const apiKey = body.apiKey.trim();
    let info;
    try { info = await (options.provider ?? digitax)(apiKey).info(); }
    catch (error) {
      const refused = error instanceof TaxError && error.code === 'TAX_KEY_REFUSED';
      return refused ? res.status(400).json({ error: 'DigiTax did not accept this key. Copy it again and try once more.', code: 'TAX_KEY_REFUSED' })
        : res.status(502).json({ error: 'Could not reach DigiTax. Try again in a few minutes.', code: 'TAX_UNAVAILABLE' });
    }
    if (!info.test && !liveTaxInvoicesAllowed(t.organizationId)) return res.status(409).json({ error: 'This key sends real tax invoices to ZRA. That is not switched on for this workspace yet. Use the key of a DigiTax test business for now.', code: 'TAX_LIVE_OFF' });
    const { data: rows, error: lookup } = await db.from('integration_connections').select('id,status,configuration').eq('organization_id', t.organizationId).eq('provider_key', TAX_PROVIDER).order('created_at', { ascending: false }).limit(20);
    if (lookup) throw lookup;
    const same = (rows ?? []).find((row: any) => row.configuration?.account_id === info.id), other = (rows ?? []).find((row: any) => row.status === 'ACTIVE' && row.id !== same?.id);
    if (other) return res.status(409).json({ error: 'Another DigiTax business is connected. Disconnect it first.', code: 'TAX_ACCOUNT_DIFFERENT' });
    const at = now().toISOString();
    const fields = { status: 'ACTIVE', auth_method: 'API_KEY', credential_ciphertext: encryptConnectorCredentials({ apiKey }), sync_status: 'CONNECTED', last_error_code: null, updated_at: at, display_name: 'DigiTax',
      access_scopes: { read: true, proposed_write: true, execute: false }, configuration: { connection_method: 'api_key', account_id: info.id, account_label: info.taxPin.slice(0, 20), mode: info.test ? 'TEST' : 'LIVE', authorized_at: same?.configuration?.authorized_at ?? at } };
    // The same DigiTax business coming back keeps its items and its registered invoices.
    const saved = same ? await db.from('integration_connections').update(fields).eq('organization_id', t.organizationId).eq('id', same.id).select('id').maybeSingle()
      : await db.from('integration_connections').insert({ organization_id: t.organizationId, connector_key: 'digitax-' + crypto.randomBytes(4).toString('hex'), provider_key: TAX_PROVIDER, data_categories: ['invoices'], field_mappings: {}, ...fields }).select('id').maybeSingle();
    if (saved.error || !saved.data) throw saved.error ?? new Error('TAX_CONNECTION_NOT_SAVED');
    const { error: due } = await db.from('tax_connection_runs').upsert({ connection_id: saved.data.id, organization_id: t.organizationId, next_run_at: at, failure_count: 0 }, { onConflict: 'connection_id' });
    if (due) throw due;
    await audit(t, 'TAX_ACCOUNT_CONNECTED', 'integration_connection', saved.data.id, { mode: info.test ? 'TEST' : 'LIVE' });
    signalWork(TAX_WAKE);
    return res.json({ connected: true, connectionId: saved.data.id, test: info.test, organizationId: t.organizationId });
  }));

  router.get('/product-types', run(['sales.write', 'purchasing.write'], async (_t, req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    const exact = /^\d{8}$/.test(query.trim()) ? await itemClass(query.trim()) : null;
    return res.json({ types: exact ? [exact] : await searchItemClasses(query) });
  }));

  async function view(t: Tenant, invoiceId: string) {
    const connection = await connectionOf(t.organizationId);
    const { data, error } = connection ? await db.from('tax_invoices').select('status,problem_code,problem_details,reference,exchange_rate,mode,sent_payload,receipt_number,receipt_signature,internal_data,receipt_url,taxable_amount,tax_amount,registered_at,created_at')
      .eq('organization_id', t.organizationId).eq('connection_id', connection.id).eq('invoice_id', invoiceId).maybeSingle()
      // Disconnecting does not take away a receipt ZRA already gave.
      : await db.from('tax_invoices').select('status,problem_code,problem_details,reference,exchange_rate,mode,sent_payload,receipt_number,receipt_signature,internal_data,receipt_url,taxable_amount,tax_amount,registered_at,created_at')
        .eq('organization_id', t.organizationId).eq('invoice_id', invoiceId).eq('status', 'REGISTERED').order('registered_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    const row = data as any, sale = await readTaxSale(db, t.organizationId, invoiceId, row?.exchange_rate ? Number(row.exchange_rate) : null, now(), connection?.configuration?.mode !== 'LIVE');
    if (!sale) return null;
    const { data: products, error: productError } = await db.from('stock_products').select('id,unit').eq('organization_id', t.organizationId).in('id', sale.lines.flatMap(line => line.product_id ? [line.product_id] : []));
    if (productError) throw productError;
    const problems = new Map(sale.plan.problems.flatMap(problem => 'lineNumber' in problem ? [[problem.lineNumber, problem.code] as const] : []));
    const registered = row?.status === 'REGISTERED' ? { receiptNumber: row.receipt_number, signature: row.receipt_signature, internalData: row.internal_data, receiptUrl: row.receipt_url, reference: row.reference, registeredAt: row.registered_at,
      taxable: Number(row.taxable_amount), tax: Number(row.tax_amount), test: row.mode === 'TEST', customerTpin: row.sent_payload?.customer_tpin ?? null,
      // ZRA works to four decimals and we work to the ngwee, so a line can differ by less than one ngwee.
      taxDiffers: Math.abs(Number(row.tax_amount) - sale.lines.reduce((sum, line) => sum + Number(line.line_tax), 0)) > 0.01 * sale.lines.length } : null;
    return {
      organizationId: t.organizationId, available: true,
      // ZRA has it, or may have it. Until credit notes can be sent, the invoice stays as it is.
      locked: row?.mode === 'LIVE' && ['SENDING', 'REGISTERED'].includes(row.status),
      connection: connection ? connectionView(connection) : null, canConnect: t.permissions.includes('organization.manage'), canSend: t.permissions.includes('sales.write'),
      status: row && row.status !== 'STOPPED' ? row.status : 'NOT_SENT', waitingSince: row?.created_at ?? null, problem: row?.status === 'NEEDS_ATTENTION' ? invoiceProblem(row.problem_code, row.problem_details ?? {}) : null, registered,
      blocked: sale.credited ? invoiceProblem('TAX_INVOICE_CREDITED', {}) : sale.plan.problems.map(problem => 'lineNumber' in problem ? null : planProblem[problem.code]).find(Boolean) ?? null,
      needsExchangeRate: sale.invoice.currency !== 'ZMW' ? sale.invoice.currency : null, exchangeRate: row?.exchange_rate ? Number(row.exchange_rate) : null,
      customer: { name: sale.customer.name, tpin: sale.customer.tpin, canEdit: t.permissions.includes('customer.write') },
      vatChoices: vatChoices(sale.standardRate), unitChoices: UNIT_CHOICES,
      lines: sale.lines.map(line => {
        const saved = sale.details.find(entry => line.product_id ? entry.product_id === line.product_id : entry.description_key === descriptionKey(line.description)), problem = problems.get(line.line_number) ?? null;
        return { lineNumber: line.line_number, description: line.description, goods: Boolean(line.product_id), ready: !problem, problem: problem && problem !== 'DETAILS_NEEDED' ? planProblem[problem] : null,
          fixable: !problem || problem === 'DETAILS_NEEDED' || problem === 'VAT_DIFFERENT', classCode: saved?.class_code ?? null, className: saved?.class_name ?? null,
          vat: line.vat_category ?? (Number(line.tax_rate) === sale.standardRate ? 'A' : saved && saved.vat_category !== 'A' ? saved.vat_category : null), vatKnown: Boolean(line.vat_category), unit: saved?.unit_code ?? unitFor((products as any[] ?? []).find(product => product.id === line.product_id)?.unit), origin: saved?.origin_code ?? null };
      }),
    };
  }

  router.get('/invoices/:invoiceId', run('sales.read', async (t, req, res) => {
    const found = UUID.test(req.params.invoiceId) ? await view(t, req.params.invoiceId) : null;
    return found ? res.json(found) : res.status(404).json({ error: 'Invoice not found', code: 'SALES_INVOICE_NOT_FOUND' });
  }));

  async function saveDetails(t: Tenant, key: { product_id: string } | { description_key: string }, label: string, kind: { code: string; name: string }, vat: string, body: Record<string, unknown>): Promise<{ saved: true } | { problem: { error: string; code: string } }> {
    const goods = 'product_id' in key, unit = UNIT_CHOICES.find(choice => choice.code === body.unit), origin = typeof body.origin === 'string' && /^[A-Z]{2}$/.test(body.origin) ? body.origin : null;
    if (goods && !unit) return { problem: { error: 'Choose how it is sold.', code: 'TAX_UNIT_NEEDED' } };
    if (goods && !origin) return { problem: { error: 'Choose the country it was made in.', code: 'TAX_ORIGIN_NEEDED' } };
    const { data: saved, error: saveError } = await db.from('tax_item_details').upsert({ organization_id: t.organizationId, ...key, label: label.slice(0, 300), class_code: kind.code, class_name: kind.name.slice(0, 400), vat_category: vat,
      unit_code: goods ? unit!.code : null, origin_code: goods ? origin : null, updated_by_actor_id: t.actorId, updated_at: now().toISOString() }, { onConflict: goods ? 'organization_id,product_id' : 'organization_id,description_key' }).select('id').single();
    if (saveError) throw saveError;
    await audit(t, 'TAX_DETAILS_SAVED', goods ? 'stock_product' : 'tax_item_details', goods ? key.product_id : saved.id, { classCode: kind.code, vat });
    return { saved: true };
  }

  // What ZRA needs to know about a line. Kept with the product, or with the wording of the work, so it is asked once.
  router.put('/invoices/:invoiceId/lines/:lineNumber', run('sales.write', async (t, req, res) => {
    const body = req.body, lineNumber = Number(req.params.lineNumber);
    if (!UUID.test(req.params.invoiceId) || !Number.isInteger(lineNumber) || lineNumber < 1 || lineNumber > 200) return res.status(404).json({ error: 'Line not found', code: 'TAX_LINE_NOT_FOUND' });
    const sale = await readTaxSale(db, t.organizationId, req.params.invoiceId, null, now()), line = sale?.lines.find(entry => entry.line_number === lineNumber);
    if (!sale || !line) return res.status(404).json({ error: 'Line not found', code: 'TAX_LINE_NOT_FOUND' });
    const goods = Boolean(line.product_id);
    if (!object(body) || !only(body, ['classCode', 'vat', 'unit', 'origin'])) return res.status(422).json({ error: 'Check the details', code: 'TAX_DETAILS_INVALID' });
    const kind = typeof body.classCode === 'string' ? await itemClass(body.classCode) : null, vat = vatChoices(sale.standardRate).find(choice => choice.code === body.vat);
    if (!kind) return res.status(422).json({ error: 'Choose what kind of ' + (goods ? 'product' : 'work') + ' this is.', code: 'TAX_CLASS_NEEDED' });
    if (!vat) return res.status(422).json({ error: 'Choose the VAT type.', code: 'TAX_VAT_NEEDED' });
    if (vat.rate !== Number(line.tax_rate) || (line.vat_category && line.vat_category !== vat.code)) return res.status(422).json({ error: 'This line was invoiced as ' + (line.vat_category ? vatChoices(sale.standardRate).find(choice => choice.code === line.vat_category)!.label.toLowerCase().replace('vat', 'VAT') : Number(line.tax_rate) + '% VAT') + '. Choose the VAT type that matches, or make a new invoice with the right VAT.', code: 'TAX_VAT_DIFFERENT' });
    const saved = await saveDetails(t, goods ? { product_id: line.product_id! } : { description_key: descriptionKey(line.description) }, line.description, kind, vat.code, body);
    if ('problem' in saved) return res.status(422).json(saved.problem);
    return res.json(await view(t, req.params.invoiceId));
  }));

  const billProblem = (code: string | null, said: string | null) => !code ? null
    : code === 'BILL_CANCELLED' ? 'The supplier or ZRA cancelled this bill, so it can’t be accepted. Ask the supplier for a new one.'
    : code === 'BILL_ALREADY_ACCEPTED' ? 'ZRA already has this bill as accepted, so it can’t be refused. Ask the supplier for a credit note.'
    : code === 'BILL_GONE' ? 'DigiTax no longer has this bill. Ask DigiTax support about it.'
    : code === 'BILL_DETAILS_NEEDED' ? 'One of the products needs its details for ZRA. Add them, then accept again.'
    : 'DigiTax did not take this.' + (said ? ' It said: “' + said.slice(0, 200) + '”.' : '') + ' Check the bill, then try again.';
  const billsView = async (t: Tenant) => {
    const connection = await connectionOf(t.organizationId);
    if (!connection) return { organizationId: t.organizationId, available: false as const };
    const org = t.organizationId, fields = 'id,kind,goods,note,supplier_name,supplier_tpin,bill_number,bill_date,currency,total,tax,lines,status,problem_code,problem_said,purchase_order_id,matches,reason,reviewed_at,settled_at';
    const read = async (query: PromiseLike<{ data: unknown; error: unknown }>) => { const { data, error } = await query; if (error) throw error; return (data ?? []) as any[]; };
    const mine = () => db.from('tax_supplier_bills').select(fields).eq('organization_id', org).eq('connection_id', connection.id);
    const [open, done, orders, details, standard] = await Promise.all([
      read(mine().in('status', ['NEW', 'NEEDS_ATTENTION', 'ACCEPTING', 'REJECTING']).order('bill_date').order('id').limit(50)),
      read(mine().in('status', ['ACCEPTED', 'REJECTED']).order('settled_at', { ascending: false }).limit(50)),
      read(db.from('purchase_orders').select('id,supplier_party_id').eq('organization_id', org).in('status', ['ORDERED', 'PARTLY_RECEIVED', 'RECEIVED', 'CLOSED']).order('updated_at', { ascending: false }).limit(100)),
      read(db.from('tax_item_details').select('product_id').eq('organization_id', org).not('product_id', 'is', null).limit(1000)),
      readVatChanges(db).then(changes => standardVat(changes, zambiaDay(now())).rate),
    ]);
    const suppliers = await read(db.from('parties').select('id,display_name').eq('organization_id', org).in('id', [...new Set(orders.map(order => order.supplier_party_id))]));
    const orderIds = orders.map(order => order.id), used = orderIds.length ? await read(db.from('tax_supplier_bills').select('id,purchase_order_id,matches').eq('organization_id', org).eq('connection_id', connection.id).in('status', ['ACCEPTING', 'ACCEPTED', 'NEEDS_ATTENTION']).in('purchase_order_id', orderIds).limit(1000)) : [];
    const plain = (value: unknown) => String(value ?? '').toLowerCase().replace(/\b(ltd|limited|plc)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    return { organizationId: org, available: true as const, canDecide: t.permissions.includes('purchasing.write'), test: connection.configuration?.mode !== 'LIVE', readyProducts: details.map(row => row.product_id as string), vatChoices: vatChoices(standard), unitChoices: UNIT_CHOICES,
      // Goods on an order that another bill already covers.
      covered: used.flatMap(row => (row.matches as any[]).map(match => ({ billId: row.id, orderId: row.purchase_order_id, productId: match.productId, quantity: Number(match.quantity) }))),
      bills: [...open, ...done.slice(0, 5)].map(row => {
        const name = plain(row.supplier_name), theirs = name ? orders.filter(order => plain(suppliers.find(entry => entry.id === order.supplier_party_id)?.display_name) === name).map(order => order.id) : [];
        return { id: row.id, kind: row.kind, goods: row.goods, note: row.note, supplier: row.supplier_name, supplierTpin: row.supplier_tpin, number: row.bill_number, date: row.bill_date, currency: row.currency, total: Number(row.total), tax: row.tax === null ? null : Number(row.tax),
          status: row.status, problem: row.status === 'NEEDS_ATTENTION' ? billProblem(row.problem_code, row.problem_said) : null, canRefuse: !row.reviewed_at, orderId: row.purchase_order_id, matches: row.matches, reason: row.reason,
          // Only suggestions. The person accepting it chooses.
          likelyOrders: theirs,
          lines: (row.lines as any[]).map(line => ({ id: line.id, name: line.name, quantity: line.quantity, unit: UNIT_CHOICES.find(choice => choice.code === line.unit)?.code ?? null, total: line.total, tax: line.tax, classCode: line.classCode, origin: line.origin,
            before: row.supplier_name ? done.filter(old => old.supplier_name === row.supplier_name && old.status === 'ACCEPTED').flatMap(old => old.lines.filter((entry: any) => plain(entry.name) === plain(line.name)).flatMap((entry: any) => old.matches.filter((match: any) => match.lineId === entry.id).map((match: any) => match.productId)))[0] ?? null : null })) };
      }) };
  };
  router.get('/bills', run('purchasing.read', async (t, _req, res) => res.json(await billsView(t))));

  router.put('/products/:productId', run('purchasing.write', async (t, req, res) => {
    const body = req.body, { data: product, error } = UUID.test(req.params.productId) ? await db.from('stock_products').select('id,name').eq('organization_id', t.organizationId).eq('id', req.params.productId).maybeSingle() : { data: null, error: null };
    if (error) throw error;
    if (!product) return res.status(404).json({ error: 'Product not found', code: 'STOCK_PRODUCT_NOT_FOUND' });
    if (!object(body) || !only(body, ['classCode', 'vat', 'unit', 'origin'])) return res.status(422).json({ error: 'Check the details', code: 'TAX_DETAILS_INVALID' });
    const kind = typeof body.classCode === 'string' ? await itemClass(body.classCode) : null, vat = ['A', 'C3', 'D'].find(code => code === body.vat);
    if (!kind) return res.status(422).json({ error: 'Choose what kind of product this is.', code: 'TAX_CLASS_NEEDED' });
    if (!vat) return res.status(422).json({ error: 'Choose the VAT type.', code: 'TAX_VAT_NEEDED' });
    const saved = await saveDetails(t, { product_id: product.id }, product.name, kind, vat, body);
    return 'problem' in saved ? res.status(422).json(saved.problem) : res.json(await billsView(t));
  }));

  const billErrors: Record<string, [number, string]> = {
    PURCHASING_AUTHORITY_REQUIRED: [403, 'Your role cannot do this'], SUPPLIER_BILL_NOT_FOUND: [404, 'Bill not found'], PURCHASE_ORDER_NOT_FOUND: [404, 'Order not found'], TAX_NOT_CONNECTED: [409, 'Connect DigiTax in Settings first.'],
    SUPPLIER_BILL_DECIDED: [409, 'This bill has already been answered. Reload to see where it is.'], SUPPLIER_BILL_REASON_REQUIRED: [422, 'Say why this bill is not yours.'], SUPPLIER_BILL_DETAILS_NEEDED: [422, 'One of the products needs its details for ZRA first.'],
    SUPPLIER_BILL_NOT_RECEIVED: [409, 'That is more than has arrived on this order and is not on another bill. Receive the goods first, or enter only what came.'], SUPPLIER_BILL_INVALID: [422, 'Check the products and quantities, then try again.'],
  };
  router.post('/bills/:billId/:answer', run('purchasing.write', async (t, req, res) => {
    const body = req.body ?? {}, accept = req.params.answer === 'accept', matches = body.matches ?? [];
    if (!UUID.test(req.params.billId) || !['accept', 'refuse'].includes(req.params.answer)) return res.status(404).json({ error: 'Bill not found', code: 'SUPPLIER_BILL_NOT_FOUND' });
    if (!object(body) || !only(body, accept ? ['orderId', 'matches'] : ['reason']) || !Array.isArray(matches) || matches.length > 200 || !matches.every(match => object(match) && only(match, ['lineId', 'productId', 'quantity']) && typeof match.quantity === 'number' && typeof match.lineId === 'string')
      || (body.orderId !== undefined && !(typeof body.orderId === 'string' && UUID.test(body.orderId))) || (body.reason !== undefined && typeof body.reason !== 'string')) return res.status(422).json({ error: billErrors.SUPPLIER_BILL_INVALID[1], code: 'SUPPLIER_BILL_INVALID' });
    const { data, error } = await db.rpc('decide_supplier_bill', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_bill_id: req.params.billId, p_accept: accept, p_order_id: body.orderId ?? null, p_matches: matches, p_reason: body.reason ?? null });
    if (error) { const known = billErrors[error.message]; if (!known) throw error; return res.status(known[0]).json({ error: known[1], code: error.message }); }
    await audit(t, accept ? 'SUPPLIER_BILL_ACCEPTED' : 'SUPPLIER_BILL_REFUSED', 'tax_supplier_bill', req.params.billId, { status: (data as any)?.status ?? null, orderId: body.orderId ?? null });
    signalWork(TAX_WAKE);
    return res.status(202).json(await billsView(t));
  }));

  router.post('/invoices/:invoiceId/send', run('sales.write', async (t, req, res) => {
    const body = req.body ?? {}, invoiceId = req.params.invoiceId;
    if (!UUID.test(invoiceId)) return res.status(404).json({ error: 'Invoice not found', code: 'SALES_INVOICE_NOT_FOUND' });
    if (!object(body) || !only(body, ['tpin', 'exchangeRate'])) return res.status(422).json({ error: 'Check the details', code: 'TAX_DETAILS_INVALID' });
    const connection = await connectionOf(t.organizationId);
    if (!connection) return res.status(409).json({ error: 'Connect DigiTax in Settings first.', code: 'TAX_NOT_CONNECTED' });
    if (connection.sync_status === 'ERROR') return res.status(409).json({ error: connectionProblem(connection.last_error_code), code: connection.last_error_code });
    const rate = body.exchangeRate === undefined || body.exchangeRate === null ? null : Number(body.exchangeRate);
    if (rate !== null && !(rate > 0 && rate < 1e6)) return res.status(422).json({ error: 'Enter how many kwacha one unit is worth.', code: 'TAX_RATE_INVALID' });
    const { data: before, error: beforeError } = await db.from('tax_invoices').select('status').eq('organization_id', t.organizationId).eq('connection_id', connection.id).eq('invoice_id', invoiceId).maybeSingle();
    if (beforeError) throw beforeError;
    // Pressing send twice, or from two phones, is one tax invoice.
    if (!before || !['WAITING', 'SENDING', 'REGISTERED'].includes(before.status)) {
      const sale = await readTaxSale(db, t.organizationId, invoiceId, rate, now(), connection.configuration?.mode !== 'LIVE');
      if (!sale) return res.status(404).json({ error: 'Invoice not found', code: 'SALES_INVOICE_NOT_FOUND' });
      if (body.tpin !== undefined && (body.tpin || null) !== sale.customer.tpin) {
        if (!t.permissions.includes('customer.write')) return res.status(403).json({ error: 'Your role cannot change customer details', code: 'MISSING_PERMISSION', permission: 'customer.write' });
        if (body.tpin && !(typeof body.tpin === 'string' && /^\d{10}$/.test(body.tpin))) return res.status(422).json({ error: 'A TPIN has 10 digits.', code: 'TAX_TPIN_INVALID' });
        const { error } = await db.from('customers').update({ tpin: body.tpin || null }).eq('organization_id', t.organizationId).eq('id', sale.invoice.customer_id);
        if (error) throw error;
        await audit(t, 'CUSTOMER_UPDATED', 'CUSTOMER', sale.invoice.customer_id, { changedFields: ['tpin'] });
      }
      const first = sale.plan.problems[0];
      if (sale.credited) return res.status(409).json({ error: invoiceProblem('TAX_INVOICE_CREDITED', {}), code: 'TAX_INVOICE_CREDITED' });
      if (first) return res.status(422).json({ error: first.code === 'EXCHANGE_RATE' ? 'Enter how many kwacha one ' + sale.invoice.currency + ' is worth.' : first.code === 'DETAILS_NEEDED' ? 'Fill in the missing details first.' : planProblem[first.code], code: 'TAX_' + first.code });
    }
    const { error } = await db.rpc('request_tax_invoice', { p_organization_id: t.organizationId, p_actor_id: t.actorId, p_invoice_id: invoiceId, p_connection_id: connection.id, p_exchange_rate: rate });
    if (error) {
      const known: [string, number, string][] = [['SALES_INVOICE_NOT_FOUND', 404, 'Invoice not found'], ['SALES_INVOICE_VOID', 409, 'This invoice is void'], ['TAX_INVOICE_CREDITED', 409, invoiceProblem('TAX_INVOICE_CREDITED', {})!],
        ['TAX_INVOICE_ELSEWHERE', 409, 'This invoice is already a tax invoice in another DigiTax business.'], ['TAX_NOT_CONNECTED', 409, 'Connect DigiTax in Settings first.'], ['SALES_CAPABILITY_REQUIRED', 409, 'Turn on Quotes & invoices to use them'], ['SALES_AUTHORITY_REQUIRED', 403, 'Your role cannot change quotes or invoices']];
      const hit = known.find(([code]) => String(error.message).includes(code));
      if (hit) return res.status(hit[1]).json({ error: hit[2], code: hit[0] });
      throw error;
    }
    if (!before || !['WAITING', 'SENDING', 'REGISTERED'].includes(before.status)) await audit(t, 'TAX_INVOICE_REQUESTED', 'invoice', invoiceId, { mode: connection.configuration?.mode });
    signalWork(TAX_WAKE);
    return res.status(202).json(await view(t, invoiceId));
  }));
  return router;
}
