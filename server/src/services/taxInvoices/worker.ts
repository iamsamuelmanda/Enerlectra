import type { SupabaseClient } from '@supabase/supabase-js';
import { startAdaptivePoller } from '../adaptivePoller.js';
import { decryptConnectorCredentials } from '../integrationCredentialVault.js';
import { onWorkSignal } from '../workSignal.js';
import { readNewBills, settleBills } from './bills.js';
import { digitax, TaxError, type NewItem, type NewSale, type ProviderSale, type TaxProvider } from './digitax.js';
import { liveTaxInvoicesAllowed, taxInvoicesEnabled, TAX_WAKE } from './index.js';
import { inclusiveLine, saleFor, type PlannedGroup, type TaxDetails } from './plan.js';
import { readTaxSale } from './records.js';

/**
 * Registers invoices with ZRA and brings the receipt back.
 *
 * Never twice: the number, the exact contents and "sent" are saved before anything leaves. If the answer is lost, the
 * provider's own list is read first, and only then is the same number sent again, which it refuses if it already has it.
 * Never assumed: an invoice is registered only when ZRA's receipt has been read back.
 */
const LEASE_SECONDS = 300;
const RUN_MS = 150_000;
const PER_RUN = 10;
const STOCK_EVERY_MS = 60 * 60_000;
const SETTLE_FIRST_MS = 3_000;
const CLOCK_SLACK_MS = 10 * 60_000;

type Claim = { connection_id: string; organization_id: string; credential_ciphertext: string; mode: string; lease_token: string; failure_count: number; stock_checked_at: string | null };
export type TaxInvoiceRow = { id: string; invoice_id: string; status: string; attempt: number; reference: string; exchange_rate: number | null; sent_at: string | null; first_sent_at: string | null; sent_payload: NewSale | null; provider_sale_id: string | null; check_count: number };
type ProviderItemRow = { id: string; details_id: string; provider_item_id: string | null; signature: string; sent_name: string | null; sent_vat_category: string | null; create_sent_at: string | null; ready: boolean; agreed_quantity: number | null };
export type TaxWorkerOptions = { provider?: (apiKey: string) => TaxProvider; now?: () => Date; onError?: (error: unknown) => void };

const ROW = 'id,invoice_id,status,attempt,reference,exchange_rate,sent_at,first_sent_at,sent_payload,provider_sale_id,check_count';
const ITEM = 'id,details_id,provider_item_id,signature,sent_name,sent_vat_category,create_sent_at,ready,agreed_quantity';
const same = (a: number, b: number) => Math.abs(a - b) < 0.0005;
const round = (value: number) => Math.round(value * 1000) / 1000;
const must = <T>(result: { data: T; error: unknown }): T => { if (result.error) throw result.error; return result.data; };
export const itemSignature = (details: TaxDetails) => [details.product_id ? '2' : '3', details.class_code, details.origin_code ?? 'ZM', details.unit_code ?? 'U'].join('|');
/** Quick at first, because ZRA usually answers in seconds, then up to every 15 minutes. */
const settleWait = (checks: number) => Math.min(SETTLE_FIRST_MS * 1.6 ** checks, 15 * 60_000);

async function runConnection(db: SupabaseClient, claim: Claim, options: TaxWorkerOptions) {
  const org = claim.organization_id, connection = claim.connection_id, now = options.now ?? (() => new Date());
  const started = Date.now();
  const api = (options.provider ?? ((key: string) => digitax(key, { stopAfterMs: (LEASE_SECONDS - 30) * 1000 })))(String(decryptConnectorCredentials(claim.credential_ciphertext).apiKey ?? ''));

  // Checked against the provider itself before anything is written there, every turn. Not against what we remember.
  let checked: Promise<void> | null = null;
  const allowedToWrite = () => checked ??= api.info().then(info => {
    if (info.test !== (claim.mode === 'TEST') || (!info.test && !liveTaxInvoicesAllowed(org))) throw new TaxError('TAX_LIVE_OFF');
  });

  const change = async (row: TaxInvoiceRow, from: string, fields: Record<string, unknown>) => {
    const saved = must(await db.from('tax_invoices').update({ ...fields, updated_at: now().toISOString() }).eq('organization_id', org).eq('id', row.id).eq('status', from).select(ROW).maybeSingle());
    return saved as unknown as TaxInvoiceRow | null;
  };
  const later = (ms: number) => new Date(now().getTime() + ms).toISOString();
  const attention = (row: TaxInvoiceRow, code: string, details: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
    change(row, row.status, { status: 'NEEDS_ATTENTION', problem_code: code, problem_details: details, ...extra });
  /** Nothing reached ZRA, so the same number is still free to use. */
  const notSent = { sent_at: null, sent_payload: null, provider_sale_id: null };

  async function providerItem(group: PlannedGroup): Promise<{ row: ProviderItemRow; pending: boolean }> {
    const signature = itemSignature(group.details);
    let row = must(await db.from('tax_provider_items').select(ITEM).eq('organization_id', org).eq('connection_id', connection).eq('details_id', group.details.id).is('retired_at', null).maybeSingle()) as unknown as ProviderItemRow | null;
    if (row && row.signature !== signature) {
      // Classed differently now, which the provider only allows as a new item. The old one keeps no stock.
      if (row.provider_item_id && group.details.product_id) {
        const old = await api.item(row.provider_item_id);
        if (old.stock > 0) await api.adjustStock(old.id, -old.stock);
      }
      must(await db.from('tax_provider_items').update({ retired_at: now().toISOString() }).eq('id', row.id).select('id'));
      row = null;
    }
    row ??= must(await db.from('tax_provider_items').insert({ organization_id: org, connection_id: connection, details_id: group.details.id, signature }).select(ITEM).single()) as unknown as ProviderItemRow;
    const save = async (fields: Partial<ProviderItemRow>) => { row = must(await db.from('tax_provider_items').update(fields).eq('id', row!.id).select(ITEM).single()) as unknown as ProviderItemRow; };
    const [type, classCode, origin, unit] = signature.split('|');
    if (!row.provider_item_id) {
      let found = row.create_sent_at ? await api.findItem(row.id) : null;
      if (!found) {
        await save({ create_sent_at: now().toISOString() });
        const item: NewItem = { bar_code: row.id, item_class_code: classCode, item_type_code: type as '2' | '3', item_name: group.name.slice(0, 100), origin_nation_code: origin, package_unit_code: 'NT', quantity_unit_code: unit,
          vat_category_code: group.details.vat_category, default_unit_price: inclusiveLine(group.quantity, group.cents).unit_price };
        found = await api.createItem(item);
      }
      await save({ provider_item_id: found.id, sent_name: found.name, sent_vat_category: found.vat, ready: found.status === 'COMPLETED' });
    }
    if (!row.ready) {
      const current = await api.item(row.provider_item_id!);
      if (current.status === 'FAILED') {
        must(await db.from('tax_provider_items').update({ retired_at: now().toISOString() }).eq('id', row.id).select('id'));
        throw new TaxError('TAX_DETAILS_REFUSED', 'item: ' + group.name.slice(0, 100));
      }
      if (current.status === 'PENDING') return { row, pending: true };
      await save({ ready: true });
    }
    if (row.sent_vat_category !== group.details.vat_category) {
      const changed = await api.updateItem(row.provider_item_id!, { item_name: row.sent_name ?? group.name, vat_category_code: group.details.vat_category });
      await save({ sent_vat_category: changed.vat, ready: changed.status === 'COMPLETED' });
      if (!row.ready) return { row, pending: true };
    }
    return { row, pending: false };
  }

  const targets = async (sending: string | null) => new Map(Object.entries(must(await db.rpc('tax_stock_targets', { p_organization_id: org, p_connection_id: connection, p_sending: sending })) as Record<string, number>)
    .map(([product, quantity]) => [product, round(Number(quantity))]));
  /** The count is read first and only the difference is sent, so a lost reply can never add the same goods twice. */
  const matchStock = async (item: ProviderItemRow, target: number) => {
    let current;
    try { current = await api.item(item.provider_item_id!); }
    catch (error) {
      // Deleted over there. The next turn makes it again.
      if (error instanceof TaxError && error.code === 'TAX_NOT_FOUND') { must(await db.from('tax_provider_items').update({ retired_at: now().toISOString() }).eq('id', item.id).select('id')); throw new TaxError('TAX_UNAVAILABLE'); }
      throw error;
    }
    const difference = round(target - current.stock);
    if (!same(difference, 0)) await api.adjustStock(item.provider_item_id!, difference);
    must(await db.from('tax_provider_items').update({ agreed_quantity: target }).eq('id', item.id).select('id'));
  };

  async function sent(row: TaxInvoiceRow, sale: ProviderSale): Promise<TaxInvoiceRow | null> {
    return change(row, 'SENDING', { provider_sale_id: sale.id, check_count: 0, next_check_at: later(SETTLE_FIRST_MS), problem_code: null, problem_details: {} });
  }
  /** The number was already taken by an invoice made somewhere else, so ours takes the next one. */
  const takeNextNumber = async (row: TaxInvoiceRow) => {
    if (row.attempt >= 20) return attention(row, 'TAX_NUMBER_USED', {}, notSent);
    return change(row, 'SENDING', { status: 'WAITING', attempt: row.attempt + 1, reference: (row.attempt > 1 ? row.reference.replace(/-\d+$/, '') : row.reference) + '-' + (row.attempt + 1), ...notSent, first_sent_at: null, next_check_at: later(0) });
  };

  async function post(row: TaxInvoiceRow): Promise<TaxInvoiceRow | null> {
    try { return await sent(row, await api.sell(row.sent_payload!)); }
    catch (error) {
      if (!(error instanceof TaxError) || !error.refused || error.code === 'TAX_LIVE_OFF') throw error;
      if (error.code === 'TAX_NUMBER_USED') return recover(row, true);
      if (error.code === 'TAX_KEY_REFUSED' || error.code === 'TAX_RATE_LIMITED') { await change(row, 'SENDING', { status: 'WAITING', ...notSent }); throw error; }
      return attention(row, error.code === 'TAX_NOT_ENOUGH_STOCK' ? 'TAX_NOT_ENOUGH_STOCK' : 'TAX_DETAILS_REFUSED', { said: error.detail }, notSent);
    }
  }
  /** We do not know whether our last send arrived. Look before doing anything else. */
  async function recover(row: TaxInvoiceRow, taken = false): Promise<TaxInvoiceRow | null> {
    const since = Date.parse(row.first_sent_at ?? row.sent_at!) - CLOCK_SLACK_MS, payload = row.sent_payload!;
    const found = await api.findSale(row.reference, since);
    if (found) {
      const ours = found.createdAt >= since && found.itemIds.join() === payload.items.map(item => item.item_id).sort().join()
        && Math.abs(found.total - payload.items.reduce((sum, item) => sum + item.total_amount, 0)) < 0.005;
      return ours ? sent(row, found) : takeNextNumber(row);
    }
    if (taken) return takeNextNumber(row);
    await allowedToWrite();
    return post(row);
  }

  async function settle(row: TaxInvoiceRow): Promise<void> {
    const current = row.provider_sale_id ? row : await recover(row);
    if (!current?.provider_sale_id || current.status !== 'SENDING') return;
    if (current !== row) return; // just sent; ZRA needs a moment
    const sale = await api.sale(current.provider_sale_id);
    if (sale.status === 'COMPLETED' && sale.receiptNumber) {
      await change(current, 'SENDING', { status: 'REGISTERED', problem_code: null, problem_details: {}, receipt_number: sale.receiptNumber, receipt_signature: sale.signature, internal_data: sale.internalData,
        receipt_url: sale.receiptUrl, taxable_amount: sale.taxable, tax_amount: sale.tax, registered_at: now().toISOString() });
    } else if (sale.status === 'FAILED') {
      // Whether its stock came back is the provider's business; the next count reads it again.
      must(await db.from('tax_provider_items').update({ agreed_quantity: null }).eq('organization_id', org).eq('connection_id', connection).in('provider_item_id', sale.itemIds).select('id'));
      await attention(current, 'TAX_REFUSED_BY_ZRA');
    } else await change(current, 'SENDING', { check_count: current.check_count + 1, next_check_at: later(settleWait(current.check_count)) });
  }

  async function send(row: TaxInvoiceRow): Promise<void> {
    const rate = row.exchange_rate === null ? null : Number(row.exchange_rate);
    const sale = await readTaxSale(db, org, row.invoice_id, rate, now(), claim.mode === 'TEST');
    if (!sale || sale.credited) { await attention(row, 'TAX_INVOICE_CREDITED'); return; }
    const { plan } = sale;
    if (plan.problems.some(problem => problem.code === 'VAT_NOT_READY')) { await attention(row, 'TAX_VAT_NOT_READY'); return; }
    if (plan.problems.length || !plan.groups.length) { await attention(row, 'TAX_DETAILS_NEEDED', { problems: plan.problems.map(problem => problem.code) }); return; }
    await allowedToWrite();
    const items = new Map<string, ProviderItemRow>();
    let waiting = false;
    for (const group of plan.groups) {
      let answer;
      try { answer = await providerItem(group); }
      catch (error) {
        if (error instanceof TaxError && error.code === 'TAX_DETAILS_REFUSED') { await attention(row, 'TAX_DETAILS_REFUSED', { said: error.detail, item: group.name }); return; }
        throw error;
      }
      waiting ||= answer.pending; items.set(group.details.id, answer.row);
    }
    if (waiting) { await change(row, 'WAITING', { check_count: row.check_count + 1, next_check_at: later(settleWait(row.check_count)) }); return; }
    const goods = plan.groups.filter(group => group.details.product_id);
    if (goods.length) {
      const counts = await targets(row.id);
      const short = goods.filter(group => (counts.get(group.details.product_id!) ?? 0) < group.quantity)
        .map(group => ({ item: group.name, have: counts.get(group.details.product_id!) ?? 0, need: group.quantity }));
      if (short.length) { await attention(row, 'TAX_NOT_ENOUGH_STOCK', { short }); return; }
      for (const group of goods) await matchStock(items.get(group.details.id)!, counts.get(group.details.product_id!)!);
    }
    const payload = saleFor(row.reference, sale.invoice, sale.customer, plan, new Map([...items].map(([key, item]) => [key, item.provider_item_id!])), sale.payment, rate);
    // From here the outcome counts as unknown until the provider says otherwise.
    const marked = await change(row, 'WAITING', { status: 'SENDING', sent_at: now().toISOString(), first_sent_at: row.first_sent_at ?? now().toISOString(), sent_payload: payload, problem_code: null, problem_details: {}, next_check_at: later(SETTLE_FIRST_MS), check_count: 0 });
    if (!marked) return; // voided meanwhile
    const done = await post(marked);
    if (done?.provider_sale_id) for (const group of goods) {
      const item = items.get(group.details.id)!;
      const { agreed_quantity } = must(await db.from('tax_provider_items').select('agreed_quantity').eq('id', item.id).single()) as any;
      must(await db.from('tax_provider_items').update({ agreed_quantity: round(Number(agreed_quantity) - group.quantity) }).eq('id', item.id).select('id'));
    }
  }

  async function matchAllStock() {
    const counts = await targets(null);
    for (let last = '00000000-0000-0000-0000-000000000000';;) {
      const items = must(await db.from('tax_provider_items').select(ITEM + ',details:tax_item_details!inner(product_id)').eq('organization_id', org).eq('connection_id', connection).eq('ready', true)
        .is('retired_at', null).not('details.product_id', 'is', null).gt('id', last).order('id').limit(500)) as unknown as Array<ProviderItemRow & { details: { product_id: string } }>;
      for (const item of items) {
        const count = counts.get(item.details.product_id);
        if (count === undefined || (item.agreed_quantity !== null && same(Number(item.agreed_quantity), count))) continue;
        if (Date.now() - started > RUN_MS) return false;
        await allowedToWrite();
        // One product the provider will not take must not stop the others from being counted.
        try { await matchStock(item, count); } catch (error) { if (!(error instanceof TaxError) || error.code !== 'TAX_DETAILS_REFUSED') throw error; }
      }
      if (items.length < 500) return true;
      last = items[items.length - 1].id;
    }
  }

  let problem: TaxError | null = null, stockDone = false;
  try {
    const open = must(await db.from('tax_invoices').select(ROW).eq('organization_id', org).eq('connection_id', connection).in('status', ['WAITING', 'SENDING'])
      .lte('next_check_at', now().toISOString()).order('created_at').limit(PER_RUN)) as unknown as TaxInvoiceRow[];
    for (const row of open.filter(entry => entry.status === 'SENDING')) await settle(row);
    // While one invoice's fate is unknown its goods may or may not be counted, so nothing else is counted or sent.
    const unknown = must(await db.from('tax_invoices').select('id').eq('organization_id', org).eq('connection_id', connection).eq('status', 'SENDING').is('provider_sale_id', null).limit(1))!.length > 0;
    if (!unknown) {
      await settleBills({ db, org, connection, api, now }, { allowedToWrite, more: () => Date.now() - started <= RUN_MS,
        item: async (details, name, price) => { const made = await providerItem({ details, name, quantity: 1, cents: Math.max(1, Math.round(price * 100)) }); return { providerId: made.row.provider_item_id!, pending: made.pending }; },
        match: async products => {
          const counts = await targets(null);
          const items = must(await db.from('tax_provider_items').select(ITEM + ',details:tax_item_details!inner(product_id)').eq('organization_id', org).eq('connection_id', connection).is('retired_at', null).in('details.product_id', products)) as unknown as Array<ProviderItemRow & { details: { product_id: string } }>;
          for (const item of items) await matchStock(item, counts.get(item.details.product_id)!);
        } });
      for (const row of open.filter(entry => entry.status === 'WAITING')) { 
        if (Date.now() - started > RUN_MS) break;
        try { await send(row); }
        catch (error) { if (error instanceof TaxError && error.code === 'TAX_DETAILS_REFUSED') await attention(row, 'TAX_DETAILS_REFUSED', { said: error.detail }); else throw error; }
      }
      if (!claim.stock_checked_at || now().getTime() - Date.parse(claim.stock_checked_at) >= STOCK_EVERY_MS) stockDone = await matchAllStock();
    }
    await readNewBills({ db, org, connection, api, now });
  } catch (error) {
    if (!(error instanceof TaxError)) { options.onError?.(error); problem = new TaxError('TAX_UNAVAILABLE'); } else problem = error;
  }
  const next = must(await db.from('tax_invoices').select('next_check_at').eq('organization_id', org).eq('connection_id', connection).in('status', ['WAITING', 'SENDING']).order('next_check_at').limit(1)) as Array<{ next_check_at: string }>;
  const bills = must(await db.from('tax_supplier_bills').select('next_check_at').eq('organization_id', org).eq('connection_id', connection).in('status', ['ACCEPTING', 'REJECTING']).order('next_check_at').limit(1)) as Array<{ next_check_at: string }>;
  next.push(...bills); next.sort((a, b) => Date.parse(a.next_check_at) - Date.parse(b.next_check_at));
  const wait = problem ? problem.retryAfterMs ?? Math.min(30_000 * 2 ** Math.min(claim.failure_count, 6), 30 * 60_000)
    : next.length ? Math.max(1_000, Date.parse(next[0].next_check_at) - now().getTime()) : STOCK_EVERY_MS;
  const ended = problem?.code === 'TAX_KEY_REFUSED' || problem?.code === 'TAX_LIVE_OFF';
  must(await db.rpc('finish_tax_run', { p_connection_id: connection, p_lease_token: claim.lease_token, p_credential_used: claim.credential_ciphertext, p_error_code: problem?.code ?? null,
    p_next_run_at: later(Math.min(wait, STOCK_EVERY_MS)), p_stock_checked: stockDone, p_sign_in_ended: ended }));
}

export async function runDueTaxWork(db: SupabaseClient, options: TaxWorkerOptions = {}): Promise<number> {
  const claims = (must(await db.rpc('claim_tax_connections', { p_limit: 3, p_lease_seconds: LEASE_SECONDS })) ?? []) as Claim[];
  for (const claim of claims) {
    // A workspace that was switched off keeps its connection but does no work. Its turn simply runs out.
    if (!taxInvoicesEnabled(claim.organization_id)) continue;
    try { await runConnection(db, claim, options); } catch (error) { options.onError?.(error); }
  }
  return claims.length;
}

export function startTaxInvoiceWorker(db: SupabaseClient, options: TaxWorkerOptions = {}) {
  const poller = startAdaptivePoller({ activeMs: 5_000, idleMaxMs: 5 * 60_000, activeWindowMs: 30_000, onError: options.onError, run: () => runDueTaxWork(db, options) });
  const forget = onWorkSignal(reason => { if (reason === TAX_WAKE) poller.wake(); });
  return () => { forget(); return poller.stop(); };
}
