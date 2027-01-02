import type { SupabaseClient } from '@supabase/supabase-js';
import type { TenantContext } from '../platform/tenant/context.js';
import { roundStock, soldQuantities } from './soldGoods.js';
import { visitSourceHref, visitTime, type VisitSource } from './ellieVisitBooking.js';

export type OperationOutcome = { state: 'WAITING' | 'RESOLVED' | 'CHANGED' | 'UNAVAILABLE'; summary: string; href: string | null };
const href = (id: string) => '/workspace/capabilities/STOCK?purchaseOrderId=' + id;

/**
 * What became of the thing Ellie saved, read fresh from the business records every time. A receipt says the
 * draft was saved; only this says whether the shortage it was for is over. It is shown beside, and never
 * instead of, the independent check that a colleague records.
 */
export async function readOperationOutcome(db: SupabaseClient, tenant: TenantContext, actionType: string, target: Record<string, unknown>, receiptId: string): Promise<OperationOutcome | null> {
  if (actionType === 'BOOK_SITE_VISIT') return visitOutcome(db, tenant, target, receiptId);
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

/**
 * A visit that was sent is not a repair. She follows it from the technician's phone to the finished report, then to the
 * job it was for and any fault alert behind it. Only when all of them are settled does she say the problem is closed.
 */
async function visitOutcome(db: SupabaseClient, tenant: TenantContext, target: Record<string, unknown>, receiptId: string, now = new Date()): Promise<OperationOutcome | null> {
  if (!['site.read', 'customer.read'].every(permission => tenant.permissions.includes(permission))) return null;
  const org = tenant.organizationId, source = target.source as VisitSource, sourceId = String(target.sourceId), who = String(target.technicianName), title = '“' + target.sourceTitle + '”';
  const unavailable: OperationOutcome = { state: 'UNAVAILABLE', summary: 'The visit could not be checked just now.', href: null };
  const receipt = await db.from('agent_execution_receipts').select('external_reference').eq('organization_id', org).eq('id', receiptId).maybeSingle();
  if (receipt.error || !receipt.data?.external_reference) return unavailable;
  const found = await db.from('field_service_orders').select('id,status,outcome,asset_id,resolved_at,updated_at,assigned_to,scheduled_start,scheduled_end').eq('organization_id', org).eq('id', receipt.data.external_reference).maybeSingle();
  if (found.error) return unavailable;
  if (!found.data) return { state: 'CHANGED', summary: 'The visit is no longer in Service & repair jobs.', href: null };
  const visit = found.data, href = '/workspace/capabilities/FIELD_SERVICE?recordId=' + visit.id, job = visitSourceHref(source, sourceId);
  const late = Boolean(visit.scheduled_start) && Date.parse(visit.scheduled_end ?? visit.scheduled_start) < now.getTime(), time = visit.scheduled_start ? visitTime(visit.scheduled_start, visit.scheduled_end) : 'no time set';
  const waiting = (summary: string): OperationOutcome => ({ state: 'WAITING', summary, href }), changed = (summary: string, to = href): OperationOutcome => ({ state: 'CHANGED', summary, href: to });
  if (visit.assigned_to !== target.technicianId || Date.parse(visit.scheduled_start) !== Date.parse(String(target.scheduledStart))) return changed('The visit has been changed since it was approved. Open it to see who goes and when.');
  if (late && ['OPEN', 'DISPATCHED', 'ACCEPTED', 'EN_ROUTE'].includes(visit.status)) return changed('The visit was for ' + time + ' and nobody has recorded arriving. Call ' + who + '.');
  if (visit.status === 'DISPATCHED') return waiting('Booked and sent to ' + who + ' for ' + time + '. They have not accepted it yet.');
  if (visit.status === 'ACCEPTED') return waiting(who + ' accepted the visit for ' + time + '.');
  if (visit.status === 'EN_ROUTE') return waiting(who + ' is on the way.');
  if (['ON_SITE', 'IN_PROGRESS'].includes(visit.status)) return late && now.getTime() - Date.parse(visit.scheduled_end ?? visit.scheduled_start) > 86_400_000 ? changed(who + ' started the visit, but there is no finished report yet.') : waiting(who + ' is at the site. The report is not finished yet.');
  const table = source === 'WORK' ? 'work_items' : source === 'WARRANTY' ? 'warranty_claims' : 'customer_support_cases';
  const record = await db.from(table).select('status').eq('organization_id', org).eq('id', sourceId).maybeSingle();
  if (record.error) return unavailable;
  const status = String(record.data?.status ?? '');
  const settled = ['RESOLVED', 'CLOSED', 'COMPLETED'].includes(status);
  if (visit.status !== 'COMPLETED') {
    if (settled) return changed('That visit ' + (visit.status === 'FAILED' ? 'did not finish' : 'was cancelled') + ', but ' + title + ' has since been closed. Check how it was solved.', job);
    const why = visit.status === 'FAILED' && visit.outcome?.trim() ? ': “' + visit.outcome.trim().replace(/[.\s]+$/, '').slice(0, 200) + '”' : '';
    const links = source === 'WORK' ? await db.from('work_item_field_visits').select('visit:field_service_order_id').eq('organization_id', org).eq('work_item_id', sourceId).limit(100)
      : await db.from('service_case_field_visits').select('visit:field_service_order_id').eq('organization_id', org).eq('source_record_id', sourceId).limit(100);
    if (links.error) return unavailable;
    const others = (links.data ?? []).map((row: any) => row.visit as string).filter(id => id !== visit.id);
    const next = others.length ? await db.from('field_service_orders').select('status,scheduled_start,scheduled_end').eq('organization_id', org).in('id', others).not('status', 'in', '(FAILED,CANCELLED)').order('scheduled_start', { ascending: false }).limit(1) : { data: [], error: null };
    if (next.error) return unavailable;
    const again = (next.data ?? [])[0];
    return changed('The visit ' + (visit.status === 'FAILED' ? 'did not finish' : 'was cancelled') + why + '. ' + title + ' is not solved. ' + (!again ? 'Book another visit.' : again.status === 'COMPLETED' ? 'A later visit has finished, so check the result.' : 'Another visit is booked' + (again.scheduled_start ? ' for ' + visitTime(again.scheduled_start, again.scheduled_end) : '') + '.'), job);
  }
  if (!settled) return { state: status === 'REJECTED' || status === 'CANCELLED' ? 'CHANGED' : 'WAITING', summary: status === 'REJECTED' ? 'The visit is finished, but the claim was refused.' : status === 'CANCELLED' ? 'The visit is finished, but the work was cancelled.' : 'The visit is finished. Check the problem is really solved, then close ' + title + '.', href: job };
  // The alert is the equipment's own record. A closed job with an open alert is not a working system.
  const alerts = source === 'WORK'
    ? await db.from('monitoring_alert_work_links').select('alert:monitoring_alerts!inner(id,status)').eq('organization_id', org).eq('work_item_id', sourceId).limit(20)
    : await db.from('monitoring_alerts').select('id,status').eq('organization_id', org).eq('details->>' + (source === 'WARRANTY' ? 'warrantyClaimId' : 'caseId'), sourceId).limit(20);
  if (alerts.error) return unavailable;
  const open = (alerts.data ?? []).map((row: any) => row.alert ?? row).find((row: any) => !['RESOLVED', 'IGNORED'].includes(row.status));
  if (open) return { state: 'WAITING', summary: title + ' is closed, but the equipment alert behind it is still open. Check the equipment is working, then close the alert.', href: tenant.permissions.includes('situation.read') ? '/workspace/capabilities/MONITORING?recordId=' + open.id : job };
  // The same unit, or the one that replaced it, in trouble again means this is not over.
  const units: string[] = visit.asset_id ? [visit.asset_id] : [];
  for (let hop = 0; hop < units.length && hop < 5; hop++) {
    const unit = await db.from('assets').select('next:metadata->>replacedByAssetId').eq('organization_id', org).eq('id', units[hop]).maybeSingle();
    if (unit.error) return unavailable;
    const next = (unit.data as { next?: string | null } | null)?.next; if (next && !units.includes(next)) units.push(next);
  }
  if (units.length) {
    const since = visit.resolved_at ?? visit.updated_at, known = new Set((alerts.data ?? []).map((row: any) => (row.alert ?? row).id));
    const [faults, cases] = await Promise.all([
      db.from('monitoring_alerts').select('id,title,at:observed_at').eq('organization_id', org).in('asset_id', units).not('status', 'in', '(RESOLVED,IGNORED)').gt('observed_at', since).order('observed_at').limit(20),
      db.from('customer_support_cases').select('id,title,at:created_at').eq('organization_id', org).in('asset_id', units).not('status', 'in', '(RESOLVED,CLOSED)').gt('created_at', since).order('created_at').limit(20)]);
    if (faults.error || cases.error) return unavailable;
    const seesAlerts = tenant.permissions.includes('situation.read'), fault = (faults.data ?? []).find((row: any) => !known.has(row.id)) as any, kase = (cases.data ?? []).find((row: any) => row.id !== sourceId) as any, found = kase ?? fault;
    if (found) return changed((kase || seesAlerts ? '“' + found.title + '”' : 'A problem') + ' was reported on the same equipment after this visit. Check whether it is the same fault before counting ' + title + ' as solved.',
      kase ? visitSourceHref('CUSTOMER_SUPPORT', kase.id) : seesAlerts ? '/workspace/capabilities/MONITORING?recordId=' + fault.id : job);
  }
  return { state: 'RESOLVED', summary: 'The visit is finished and ' + title + ' is closed.' + (alerts.data?.length ? ' The equipment alert is closed too.' : ''), href: job };
}
