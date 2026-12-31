import type { SupabaseClient } from '@supabase/supabase-js';
import { zambiaDay } from '../vatRates.js';
import { TaxError, type ProviderBill, type TaxProvider } from './digitax.js';
import type { TaxDetails } from './plan.js';

/**
 * Bills suppliers registered with ZRA against this business, and goods customs says it imported.
 *
 * They are read here and shown beside the order. Nothing is accepted or refused until a person says so, and a decision
 * counts as done only when it has been read back. The provider adds linked goods to its own count, and skips a line that
 * is already linked, so its count is always matched to the shelf after linking and never before.
 */
export type SupplierBillRow = { id: string; kind: 'PURCHASE' | 'IMPORT'; provider_id: string; status: string; matches: Array<{ lineId: string; productId: string; quantity: number }>; reason: string | null; reviewed_at: string | null; check_count: number };
const ROW = 'id,kind,provider_id,status,matches,reason,reviewed_at,check_count';
const EVERY_MS = 60 * 60_000;
/** Older bills were dealt with before DigiTax was connected here. */
const DAYS_BEFORE_CONNECTING = 30;
const PER_RUN = 10;
const must = <T>(result: { data: T; error: unknown }): T => { if (result.error) throw result.error; return result.data; };
const wait = (checks: number) => Math.min(10_000 * 2 ** Math.min(checks, 10), 60 * 60_000);

type Context = { db: SupabaseClient; org: string; connection: string; api: TaxProvider; now: () => Date };

export async function readNewBills({ db, org, connection, api, now }: Context): Promise<void> {
  const run = must(await db.from('tax_connection_runs').select('bills_checked_at').eq('connection_id', connection).maybeSingle()) as { bills_checked_at: string | null } | null;
  if (run?.bills_checked_at && now().getTime() - Date.parse(run.bills_checked_at) < EVERY_MS) return;
  const link = must(await db.from('integration_connections').select('configuration').eq('organization_id', org).eq('id', connection).single()) as { configuration: Record<string, unknown> };
  const from = Date.parse(String(link.configuration?.authorized_at ?? '')) || now().getTime(), oldest = zambiaDay(new Date(from - DAYS_BEFORE_CONNECTING * 864e5));
  const names = new Map<string, { name: string | null; tpin: string | null }>();
  for (const kind of ['PURCHASE', 'IMPORT'] as const) {
    // Anything still open here may have been settled on the provider's own site, so the search goes on until it is seen.
    const open = new Set((must(await db.from('tax_supplier_bills').select('provider_id').eq('organization_id', org).eq('connection_id', connection).eq('kind', kind).eq('status', 'NEW').limit(1000)) as Array<{ provider_id: string }>).map(row => row.provider_id));
    for await (const page of api.bills(kind)) {
      const known = new Map((must(await db.from('tax_supplier_bills').select('id,provider_id,status').eq('organization_id', org).eq('connection_id', connection).eq('kind', kind).in('provider_id', page.map(bill => bill.id))) as Array<{ id: string; provider_id: string; status: string }>).map(row => [row.provider_id, row]));
      for (const bill of page) {
        open.delete(bill.id);
        const mine = known.get(bill.id);
        if (mine) {
          if (mine.status === 'NEW' && bill.state !== 'WAITING') must(await db.from('tax_supplier_bills').update({ status: 'ELSEWHERE', updated_at: now().toISOString() }).eq('id', mine.id).eq('status', 'NEW').select('id'));
          continue;
        }
        if (bill.state === 'WAITING' && bill.date && bill.date < oldest) continue;
        if (bill.supplierId && bill.state === 'WAITING' && !names.has(bill.supplierId)) names.set(bill.supplierId, await api.supplier(bill.supplierId));
        const supplier = bill.supplierId ? names.get(bill.supplierId) : null;
        must(await db.from('tax_supplier_bills').upsert({ organization_id: org, connection_id: connection, kind, provider_id: bill.id, goods: bill.note === null, note: bill.note, supplier_name: supplier?.name ?? bill.supplierName, supplier_tpin: supplier?.tpin ?? null,
          bill_number: bill.number, bill_date: bill.date, currency: bill.currency, total: bill.total, tax: bill.tax, lines: bill.lines, status: bill.state === 'WAITING' ? 'NEW' : 'ELSEWHERE' }, { onConflict: 'connection_id,kind,provider_id', ignoreDuplicates: true }).select('id'));
      }
      if (!open.size && page.length && page.every(bill => known.has(bill.id) || (bill.date !== null && bill.date < oldest))) break;
    }
  }
  must(await db.from('tax_connection_runs').update({ bills_checked_at: now().toISOString() }).eq('connection_id', connection).select('connection_id'));
}

/** Carries out what people decided. One bill the provider will not take never holds up the others, or any tax invoice. */
export async function settleBills({ db, org, connection, api, now }: Context, use: {
  allowedToWrite(): Promise<void>; item(details: TaxDetails, name: string, price: number): Promise<{ providerId: string; pending: boolean }>; match(productIds: string[]): Promise<void>; more(): boolean;
}): Promise<void> {
  const due = must(await db.from('tax_supplier_bills').select(ROW).eq('organization_id', org).eq('connection_id', connection).in('status', ['ACCEPTING', 'REJECTING'])
    .lte('next_check_at', now().toISOString()).order('decided_at').limit(PER_RUN)) as unknown as SupplierBillRow[];
  for (const row of due) {
    if (!use.more()) return;
    const save = async (fields: Record<string, unknown>) => { must(await db.from('tax_supplier_bills').update({ ...fields, updated_at: now().toISOString() }).eq('id', row.id).eq('status', row.status).select('id')); };
    const later = () => save({ check_count: row.check_count + 1, next_check_at: new Date(now().getTime() + wait(row.check_count)).toISOString() });
    const attention = (code: string, said: string | null = null) => save({ status: 'NEEDS_ATTENTION', problem_code: code, problem_said: said?.slice(0, 400) ?? null });
    try {
      let bill: ProviderBill | null = await api.bill(row.kind, row.provider_id);
      if (!bill) { await attention('BILL_GONE'); continue; }
      const accept = row.status === 'ACCEPTING';
      if (bill.state === 'WAITING') {
        await use.allowedToWrite();
        // Our earlier answer may have arrived with its reply lost. "Already reviewed" is told apart by reading it back.
        try { await api.reviewBill(row.kind, row.provider_id, !accept, row.reason); }
        catch (error) { if (!(error instanceof TaxError && error.code === 'TAX_DETAILS_REFUSED' && /already reviewed/i.test(error.detail ?? ''))) throw error; }
        bill = await api.bill(row.kind, row.provider_id);
        if (!bill || bill.state === 'WAITING') { await later(); continue; }
      }
      if (accept !== (bill.state === 'ACCEPTED')) { await attention(accept ? 'BILL_CANCELLED' : 'BILL_ALREADY_ACCEPTED'); continue; }
      if (!accept) { await save({ status: 'REJECTED', settled_at: now().toISOString() }); continue; }
      if (!row.reviewed_at) await save({ reviewed_at: now().toISOString() });

      const wanted = row.matches.filter(match => !bill!.lines.find(line => line.id === match.lineId)?.itemId);
      if (wanted.length) {
        const products = [...new Set(wanted.map(match => match.productId))];
        const details = must(await db.from('tax_item_details').select('id,product_id,description_key,class_code,class_name,unit_code,origin_code,vat_category,label').eq('organization_id', org).in('product_id', products)) as unknown as Array<TaxDetails & { label: string }>;
        const items = new Map<string, string>(); let pending = false;
        for (const product of products) {
          const mine = details.find(entry => entry.product_id === product);
          if (!mine) { await attention('BILL_DETAILS_NEEDED'); break; }
          const line = bill.lines.find(entry => entry.id === wanted.find(match => match.productId === product)!.lineId);
          const made = await use.item(mine, mine.label, line?.unitPrice ?? 0); pending ||= made.pending; items.set(product, made.providerId);
        }
        if (items.size < products.length) continue;
        if (pending) { await later(); continue; }
        await use.allowedToWrite();
        await api.linkBill(row.kind, row.provider_id, wanted.map(match => ({ lineId: match.lineId, itemId: items.get(match.productId)!, quantity: Number(match.quantity) })));
        bill = await api.bill(row.kind, row.provider_id);
        if (!bill || wanted.some(match => !bill!.lines.find(line => line.id === match.lineId)?.itemId)) { await later(); continue; }
      }
      // Its count just went up by itself. Ours is what is on the shelf.
      await use.match([...new Set(row.matches.map(match => match.productId))]);
      await save({ status: 'ACCEPTED', settled_at: now().toISOString(), problem_code: null, problem_said: null });
    } catch (error) {
      if (!(error instanceof TaxError) || ['TAX_KEY_REFUSED', 'TAX_LIVE_OFF', 'TAX_RATE_LIMITED'].includes(error.code)) throw error;
      if (error.code === 'TAX_UNAVAILABLE') await later(); else await attention('BILL_REFUSED', error.detail);
    }
  }
}

export type SupplierBillDue = { id: string; kind: 'PURCHASE' | 'IMPORT'; number: string | null; supplier: string | null; state: 'NEW' | 'NEEDS_ATTENTION'; updatedAt: string };
/** Bills waiting for a person, ones that went wrong first. */
export async function supplierBillsDue(db: SupabaseClient, org: string, most: number): Promise<SupplierBillDue[]> {
  const active = must(await db.from('integration_connections').select('id').eq('organization_id', org).eq('provider_key', 'DIGITAX').eq('status', 'ACTIVE').limit(1)) as Array<{ id: string }>;
  if (!active.length) return [];
  const rows = must(await db.from('tax_supplier_bills').select('id,kind,bill_number,supplier_name,status,updated_at').eq('organization_id', org).eq('connection_id', active[0].id).in('status', ['NEW', 'NEEDS_ATTENTION'])
    .order('status').order('bill_date').order('id').limit(most)) as any[];
  return rows.map(row => ({ id: row.id, kind: row.kind, number: row.bill_number, supplier: row.supplier_name, state: row.status, updatedAt: row.updated_at }));
}
