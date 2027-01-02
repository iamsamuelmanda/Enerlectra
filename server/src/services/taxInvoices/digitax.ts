/** DigiTax's Zambia API (ZRA Smart Invoice). Every fact relied on here was checked against its test system. */
const ORIGIN = 'https://api.digitax.tech';
const BASE = '/zm/v1';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 2_000_000;
const MIN_GAP_MS = 150;
/** The most its lists return at once. */
export const PAGE_SIZE = 20;

export type TaxErrorCode = 'TAX_UNAVAILABLE' | 'TAX_KEY_REFUSED' | 'TAX_RATE_LIMITED' | 'TAX_NUMBER_USED' | 'TAX_NOT_ENOUGH_STOCK' | 'TAX_DETAILS_REFUSED' | 'TAX_NOT_FOUND' | 'TAX_LIVE_OFF';
export class TaxError extends Error {
  constructor(readonly code: TaxErrorCode, readonly detail: string | null = null, readonly retryAfterMs: number | null = null) { super(code); }
  /** The provider answered and did not accept it. Anything else may still have gone through. */
  get refused() { return this.code !== 'TAX_UNAVAILABLE'; }
}

export type ProviderStatus = 'PENDING' | 'COMPLETED' | 'FAILED';
export type ProviderInfo = { id: string; taxPin: string; test: boolean };
export type ProviderItem = { id: string; status: ProviderStatus; stock: number; code: string | null; name: string; vat: string };
export type NewItem = { bar_code: string; item_class_code: string; item_type_code: '2' | '3'; item_name: string; origin_nation_code: string; package_unit_code: string; quantity_unit_code: string; vat_category_code: string; default_unit_price: number };
export type SaleLine = { item_id: string; quantity: number; unit_price: number; total_amount: number; package_unit_quantity: number; discount_rate: 0; discount_amount: number };
export type NewSale = { trader_invoice_number: string; kind: 'NORMAL'; sale_date: string; currency_code: string; exchange_rate?: number; payment_type_code: string; customer_tpin?: string; customer_name?: string; items: SaleLine[] };
export type ProviderSale = { id: string; reference: string; status: ProviderStatus; createdAt: number; itemIds: string[]; total: number; taxable: number; tax: number;
  receiptNumber: string | null; signature: string | null; internalData: string | null; receiptUrl: string | null };

export type BillKind = 'PURCHASE' | 'IMPORT';
export type BillLine = { id: string; name: string; quantity: number; unit: string | null; total: number | null; tax: number | null; unitPrice: number | null; classCode: string | null; origin: string | null; itemId: string | null };
export type ProviderBill = { id: string; state: 'WAITING' | 'ACCEPTED' | 'CANCELLED'; note: 'CREDIT' | 'DEBIT' | null; number: string | null; date: string | null; supplierId: string | null; supplierName: string | null; currency: string; total: number; tax: number | null; lines: BillLine[] };

export interface TaxProvider {
  /** What ZRA holds against this business, newest first, a page at a time. */
  bills(kind: BillKind): AsyncGenerator<ProviderBill[]>;
  bill(kind: BillKind, id: string): Promise<ProviderBill | null>;
  reviewBill(kind: BillKind, id: string, reject: boolean, reason: string | null): Promise<void>;
  /** Adds the quantities to the provider's count. A line it already linked is skipped. */
  linkBill(kind: BillKind, id: string, links: Array<{ lineId: string; itemId: string; quantity: number }>): Promise<void>;
  supplier(id: string): Promise<{ name: string | null; tpin: string | null }>;
  info(): Promise<ProviderInfo>;
  createItem(item: NewItem): Promise<ProviderItem>;
  item(id: string): Promise<ProviderItem>;
  updateItem(id: string, change: { item_name: string; vat_category_code: string }): Promise<ProviderItem>;
  findItem(code: string): Promise<ProviderItem | null>;
  adjustStock(id: string, quantity: number): Promise<void>;
  sell(sale: NewSale): Promise<ProviderSale>;
  sale(id: string): Promise<ProviderSale>;
  /** The sale with this number, looking back no further than `since`. */
  findSale(reference: string, since: number): Promise<ProviderSale | null>;
}

const record = (value: unknown): Record<string, any> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TaxError('TAX_UNAVAILABLE', 'unreadable answer');
  return value as Record<string, any>;
};
const id = (value: unknown) => { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)) throw new TaxError('TAX_UNAVAILABLE', 'unreadable answer'); return value; };
const status = (value: unknown): ProviderStatus => value === 'COMPLETED' || value === 'FAILED' ? value : 'PENDING';
const text = (value: unknown, max = 500) => value === null || value === undefined || value === '' ? null : String(value).slice(0, max);
const amount = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;
/** The receipt link is shown to people, so only ZRA's or DigiTax's own secure pages are kept. */
const link = (value: unknown) => {
  try { const url = new URL(String(value)); return url.protocol === 'https:' && /(^|\.)(zra\.org\.zm|dg\.tax|digitax\.tech)$/.test(url.hostname) ? url.href : null; } catch { return null; }
};

const readItem = (value: unknown): ProviderItem => {
  const row = record(value);
  return { id: id(row.id), status: status(row.status), stock: amount(row.stock_quantity), code: text(row.bar_code), name: String(row.item_name ?? ''), vat: String(row.vat_category_code ?? '') };
};
const readSale = (value: unknown): ProviderSale => {
  const row = record(value), sums = row.sales_tax_summary ?? {}, lines: any[] = Array.isArray(row.item_list) ? row.item_list : [];
  return { id: id(row.id), reference: String(row.trader_invoice_number ?? ''), status: status(row.status), createdAt: Date.parse(row.created_at) || 0,
    itemIds: lines.map(line => String(line.item_id)).sort(), total: lines.reduce((sum, line) => sum + amount(line.total_amount), 0), taxable: amount(sums.taxable_amount_vat), tax: amount(sums.tax_amount_vat),
    receiptNumber: text(row.receipt_number, 80), signature: text(row.receipt_signature, 200), internalData: text(row.internal_data, 200), receiptUrl: link(row.receipt_url) };
};

const day = (value: unknown) => { const found = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(value ?? '')); return found ? found.slice(1).join('-') : null; };
const code = (value: unknown, shape: RegExp) => typeof value === 'string' && shape.test(value) ? value : null;
/** Purchase statuses: 01 waiting, 02 approved, 05 credited after approval; the rest are cancelled or being cancelled. */
const readPurchase = (value: unknown): ProviderBill => {
  const row = record(value), rows: any[] = Array.isArray(row.item_list) ? row.item_list : [];
  const lines = rows.map((line): BillLine => ({ id: id(line.id), name: String(line.item_name ?? '').slice(0, 300), quantity: amount(line.quantity), unit: null, total: amount(line.total_amount), tax: amount(line.vat_tax_amount), unitPrice: amount(line.unit_price),
    classCode: code(line.item_class_code, /^\d{8}$/), origin: null, itemId: text(line.item_id, 120) }));
  const at = String(row.purchase_status_code ?? '').padStart(2, '0');
  return { id: id(row.id), state: at === '01' ? 'WAITING' : at === '02' || at === '05' ? 'ACCEPTED' : 'CANCELLED', note: row.receipt_type_code === 'R' ? 'CREDIT' : row.receipt_type_code === 'D' ? 'DEBIT' : null,
    number: text(row.supplier_invoice_number, 100), date: day(row.purchase_date), supplierId: text(row.supplier_id, 120), supplierName: null, currency: 'ZMW',
    total: lines.reduce((sum, line) => sum + line.total!, 0), tax: lines.reduce((sum, line) => sum + line.tax!, 0), lines };
};
/** Import statuses: 1 not sent, 2 waiting, 3 approved, 4 cancelled. One entry is one kind of goods. */
const readImport = (value: unknown): ProviderBill => {
  const row = record(value), total = amount(row.invoice_foreign_currency_amount), quantity = amount(row.quantity), at = String(row.import_item_status_code ?? '').replace(/^0/, '');
  return { id: id(row.id), state: at === '3' ? 'ACCEPTED' : at === '4' ? 'CANCELLED' : 'WAITING', note: null, number: [row.declaration_number, row.item_sequence].filter(Boolean).join(' / ').slice(0, 100) || null, date: day(row.declaration_date),
    supplierId: null, supplierName: text(row.supplier_name, 300), currency: code(row.invoice_foreign_currency_code, /^[A-Z]{3}$/) ?? 'ZMW', total, tax: null,
    lines: [{ id: id(row.id), name: String(row.item_name ?? '').slice(0, 300), quantity, unit: text(row.quantity_unit_code, 5), total, tax: null, unitPrice: null, classCode: null, origin: code(row.origin_nation_code, /^[A-Z]{2}$/), itemId: text(row.item_id, 120) }] };
};

export function digitax(apiKey: string, options: { fetcher?: typeof fetch; wait?: (ms: number) => Promise<void>; stopAfterMs?: number } = {}): TaxProvider {
  const fetcher = options.fetcher ?? fetch;
  const wait = options.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let turn: Promise<unknown> = Promise.resolve();
  const stopAt = options.stopAfterMs ? Date.now() + options.stopAfterMs : Infinity;

  /** Ten requests a second for one key. Being asked to slow down means nothing was done, so asking again is safe. */
  async function call(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Record<string, any>> {
    for (let tries = 0; ; tries++) {
      try { return await once(method, path, body); }
      catch (error) { if (tries >= 3 || !(error instanceof TaxError) || error.code !== 'TAX_RATE_LIMITED' || (error.retryAfterMs ?? 0) > 5_000) throw error; await wait(error.retryAfterMs!); }
    }
  }
  async function once(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Record<string, any>> {
    const mine = turn.then(() => undefined); turn = mine.then(() => wait(MIN_GAP_MS)); await mine;
    // Its turn is nearly over, and another server may take it next.
    if (Date.now() > stopAt) throw new TaxError('TAX_UNAVAILABLE', 'out of time');
    let response: Response, raw: string;
    try {
      response = await fetcher(ORIGIN + BASE + path, { method, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: 'application/json', 'x-api-key': apiKey, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      raw = await response.text();
    } catch { throw new TaxError('TAX_UNAVAILABLE'); }
    if (raw.length > MAX_BYTES) throw new TaxError('TAX_UNAVAILABLE', 'answer too large');
    let answer: any = null;
    try { answer = JSON.parse(raw); } catch { /* handled below */ }
    if (response.ok) return record(answer);
    // Its own words, without what we sent. Kept for the person fixing it.
    const said = [text(answer?.message ?? answer?.error_msg, 200), text(answer?.metadata?.violations, 200)].filter(Boolean).join(' ') || null;
    if (response.status === 401 || response.status === 403) throw new TaxError('TAX_KEY_REFUSED', said);
    if (response.status === 429) {
      const after = Number(response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset'));
      throw new TaxError('TAX_RATE_LIMITED', said, Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 3_600_000) : 60_000);
    }
    if (response.status === 404) throw new TaxError('TAX_NOT_FOUND', said);
    if (response.status === 409 && /trader_invoice_number/.test(said ?? '')) throw new TaxError('TAX_NUMBER_USED', said);
    if (response.status === 412 && /not enough stock/i.test(said ?? '')) throw new TaxError('TAX_NOT_ENOUGH_STOCK', said);
    if (response.status >= 400 && response.status < 500 && response.status !== 408) throw new TaxError('TAX_DETAILS_REFUSED', said);
    throw new TaxError('TAX_UNAVAILABLE', said);
  }

  // Lists run newest first.
  async function* pages(path: string, most: number): AsyncGenerator<any[]> {
    let after = '';
    for (let page = 0; page < most; page++) {
      const answer = await call('GET', path + '?page_size=' + PAGE_SIZE + (after ? '&after=' + encodeURIComponent(after) : ''));
      const rows = Array.isArray(answer.data) ? answer.data : [];
      yield rows;
      after = typeof answer.pagination?.next === 'string' ? answer.pagination.next : '';
      if (!after || rows.length === 0) return;
    }
    // Stopping early is not the same as having looked everywhere.
    throw new TaxError('TAX_UNAVAILABLE', 'too many records to search');
  }

  return {
    // Its test businesses also say is_live, which only means they are in use. Anything not plainly a test counts as real.
    async info() { const row = await call('GET', '/info'); return { id: id(row.id), taxPin: String(row.tax_pin ?? ''), test: row.is_test === true }; },
    async createItem(item) { return readItem(await call('POST', '/items', item)); },
    async item(itemId) { return readItem(await call('GET', '/items/' + id(itemId))); },
    async updateItem(itemId, change) { return readItem(await call('PUT', '/items/' + id(itemId), change)); },
    async findItem(code) {
      for await (const rows of pages('/items', 100)) { const found = rows.find(row => row?.bar_code === code); if (found) return readItem(found); }
      return null;
    },
    // Recorded as an adjustment, because that is what it is: making its count match the shelf.
    async adjustStock(itemId, quantity) {
      await call('PUT', '/stock/adjust', { item_id: id(itemId), quantity: Math.abs(quantity), action: quantity > 0 ? 'ADD' : 'DEDUCT', movement_type: quantity > 0 ? '06' : '16' });
    },
    async *bills(kind) { for await (const rows of pages(kind === 'PURCHASE' ? '/purchases' : '/imports', 100)) yield rows.map(kind === 'PURCHASE' ? readPurchase : readImport); },
    async bill(kind, billId) {
      if (kind === 'PURCHASE') { try { return readPurchase(await call('GET', '/purchases/' + id(billId))); } catch (error) { if (error instanceof TaxError && error.code === 'TAX_NOT_FOUND') return null; throw error; } }
      // It offers no way to ask for one import.
      for await (const rows of pages('/imports', 100)) { const found = rows.find(row => row?.id === billId); if (found) return readImport(found); }
      return null;
    },
    async reviewBill(kind, billId, reject, reason) { await call('PUT', (kind === 'PURCHASE' ? '/purchases/' : '/imports/') + id(billId) + '/review', { reject, ...(reason ? { [kind === 'PURCHASE' ? 'comment' : 'remarks']: reason } : {}) }); },
    async linkBill(kind, billId, links) {
      if (kind === 'PURCHASE') await call('PUT', '/purchases/' + id(billId) + '/link-items', { items: links.map(link => ({ purchase_item_id: id(link.lineId), item_id: id(link.itemId), quantity: link.quantity })) });
      else await call('PUT', '/imports/' + id(billId) + '/link', { item_id: id(links[0].itemId), quantity: links[0].quantity });
    },
    async supplier(supplierId) {
      try { const row = await call('GET', '/suppliers/' + id(supplierId)); return { name: text(row.supplier_name, 300), tpin: text(row.supplier_tpin, 20) }; }
      catch (error) { if (error instanceof TaxError && error.code === 'TAX_NOT_FOUND') return { name: null, tpin: null }; throw error; }
    },
    async sell(sale) { return readSale(await call('POST', '/sales', sale)); },
    async sale(saleId) { return readSale(await call('GET', '/sales/' + id(saleId))); },
    async findSale(reference, since) {
      for await (const rows of pages('/sales', 50)) {
        const found = rows.find(row => row?.trader_invoice_number === reference);
        if (found) return readSale(found);
        if (rows.length && rows.every(row => Date.parse(row?.created_at) < since)) return null;
      }
      return null;
    },
  };
}
