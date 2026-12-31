import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn } from './repairHandoffs.js';

/**
 * Goods on open invoices that have not left stock yet. Everything that asks "do we have enough?" reads this,
 * so Home, Ellie's answers, the order she prepares and her check afterwards can never disagree.
 */
export type SoldInvoice = { id: string; invoice_number: string; quote_id: string | null; updated_at: string };
export type SoldLine = { invoiceId: string; productId: string; left: number };
export type SoldGoods = { invoices: SoldInvoice[]; lines: SoldLine[]; owed: Map<string, number> };
type Reader = { organizationId: string; permissions: readonly string[]; operatingContext?: { capabilities: readonly string[] } | null };

const SCAN = 200;
export const roundStock = (value: number) => Math.round(value * 1000) / 1000;

export async function soldGoods(db: SupabaseClient, organizationId: string): Promise<SoldGoods> {
  const found = await db.from('invoices').select('id,invoice_number,quote_id,updated_at').eq('organization_id', organizationId)
    .eq('status', 'ISSUED').order('updated_at', { ascending: false }).order('id').limit(SCAN);
  if (found.error) throw found.error;
  const invoices = (found.data ?? []) as SoldInvoice[];
  const rows = invoices.length ? await readIn<{ document_id: string; product_id: string | null; quantity: number; quantity_delivered: number | null; quantity_credited: number | null }>(
    invoices.map(invoice => invoice.id), part => db.from('sales_document_lines').select('document_id,product_id,quantity,quantity_delivered,quantity_credited')
      .eq('organization_id', organizationId).eq('document_kind', 'INVOICE').in('document_id', part).limit(1000)) : [];
  const lines = rows.flatMap(row => {
    const left = roundStock(Number(row.quantity) - Number(row.quantity_delivered ?? 0) - Number(row.quantity_credited ?? 0));
    return row.product_id && left > 0 ? [{ invoiceId: row.document_id, productId: row.product_id, left }] : [];
  });
  const owed = new Map<string, number>();
  for (const line of lines) owed.set(line.productId, roundStock((owed.get(line.productId) ?? 0) + line.left));
  return { invoices, lines, owed };
}

/** How much of each product is already sold. Someone who may not see sales is told nothing about them. */
export async function soldQuantities(db: SupabaseClient, reader: Reader): Promise<Map<string, number>> {
  return reader.permissions.includes('sales.read') && reader.operatingContext?.capabilities.includes('SALES')
    ? (await soldGoods(db, reader.organizationId)).owed : new Map();
}

export async function heldQuantities(db: SupabaseClient, organizationId: string, productIds: readonly string[]): Promise<Map<string, number>> {
  const held = new Map<string, number>();
  if (!productIds.length) return held;
  const levels = await readIn<{ product_id: string; quantity: number }>(productIds,
    part => db.from('stock_levels').select('product_id,quantity').eq('organization_id', organizationId).in('product_id', part).limit(1000));
  for (const level of levels) held.set(level.product_id, roundStock((held.get(level.product_id) ?? 0) + Number(level.quantity)));
  return held;
}

/** Enough to deliver what is sold and be clear of the reorder level. */
export const quantityToOrder = (reorderLevel: number, held: number, owed: number, incoming = 0) =>
  Math.max(1, Math.ceil(roundStock(2 * reorderLevel + owed - held - incoming)));
