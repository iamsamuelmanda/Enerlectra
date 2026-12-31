import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { roundStock, soldQuantities } from './soldGoods.js';

export type OperationOutcome = { state: 'WAITING' | 'RESOLVED' | 'CHANGED' | 'UNAVAILABLE'; summary: string; href: string | null };
const href = (id: string) => '/workspace/capabilities/STOCK?purchaseOrderId=' + id;

/**
 * What became of the thing Ellie saved, read fresh from the business records every time. A receipt says the
 * draft was saved; only this says whether the shortage it was for is over. It is shown beside, and never
 * instead of, the independent check that a colleague records.
 */
export async function readOperationOutcome(db: SupabaseClient, tenant: TenantContext, actionType: string, target: Record<string, unknown>, receiptId: string): Promise<OperationOutcome | null> {
  if (actionType !== 'CREATE_PURCHASE_ORDER_DRAFT' || !tenant.permissions.includes('purchasing.read')) return null;
  const org = tenant.organizationId, productId = String(target.productId);
  const unavailable: OperationOutcome = { state: 'UNAVAILABLE', summary: 'The saved order could not be checked just now.', href: null };
  const receipt = await db.from('agent_execution_receipts').select('external_reference').eq('organization_id', org).eq('id', receiptId).maybeSingle();
  if (receipt.error || !receipt.data?.external_reference) return unavailable;
  const order = await db.from('purchase_orders').select('id,po_number,status,supplier_party_id,currency').eq('organization_id', org).eq('id', receipt.data.external_reference).maybeSingle();
  if (order.error) return unavailable;
  if (!order.data) return { state: 'CHANGED', summary: 'The order is no longer in Stock.', href: null };
  const po = order.data, link = href(po.id);
  if (po.status === 'CANCELLED') return { state: 'CHANGED', summary: po.po_number + ' was cancelled, so the product is still low.', href: link };
  const lines = await db.from('purchase_order_lines').select('product_id,quantity_ordered,unit_cost').eq('organization_id', org).eq('purchase_order_id', po.id);
  if (lines.error) return unavailable;
  const same = po.supplier_party_id === target.supplierId && po.currency === target.currency && lines.data?.length === 1 && lines.data[0].product_id === productId
    && Number(lines.data[0].quantity_ordered) === target.quantity && Number(lines.data[0].unit_cost) === target.unitCost;
  if (po.status === 'DRAFT') return same
    ? { state: 'WAITING', summary: po.po_number + ' is saved exactly as approved. Send it to the supplier, then mark it as ordered.', href: link }
    : { state: 'CHANGED', summary: po.po_number + ' has been changed since it was approved. Check it before sending.', href: link };
  if (po.status === 'ORDERED') return { state: 'WAITING', summary: po.po_number + ' has been ordered. Record the delivery when it arrives.', href: link };
  const [product, levels] = await Promise.all([
    db.from('stock_products').select('name,reorder_level').eq('organization_id', org).eq('id', productId).maybeSingle(),
    db.from('stock_levels').select('quantity').eq('organization_id', org).eq('product_id', productId).limit(500),
  ]);
  if (product.error || !product.data || levels.error) return unavailable;
  const held = Number((levels.data ?? []).reduce((sum: number, row: any) => sum + Number(row.quantity), 0).toFixed(3)), level = Number(product.data.reorder_level);
  if (po.status === 'PARTLY_RECEIVED') return { state: 'WAITING', summary: 'Part of ' + po.po_number + ' has arrived. ' + held + ' in stock now.', href: link };
  let owed = 0;
  try { owed = (await soldQuantities(db, tenant)).get(productId) ?? 0; } catch { return unavailable; }
  if (owed > held) return { state: 'CHANGED', summary: po.po_number + ' has arrived, but ' + product.data.name + ' is still ' + roundStock(owed - held) + ' short of what is sold.', href: link };
  return held > level
    ? { state: 'RESOLVED', summary: po.po_number + ' has arrived and ' + product.data.name + ' is no longer low: ' + held + ' in stock.', href: link }
    : { state: 'CHANGED', summary: po.po_number + ' is closed but ' + product.data.name + ' is still low: ' + held + ' in stock.', href: link };
}
