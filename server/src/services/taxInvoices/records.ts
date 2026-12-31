import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn } from '../repairHandoffs.js';
import { readVatChanges, standardVat, standardVatSafeToSend, zambiaDay } from '../vatRates.js';
import { descriptionKey, paymentCode, planTaxInvoice, type InvoiceLine, type Plan, type PlanCustomer, type PlanInvoice, type TaxDetails } from './plan.js';

export const DETAILS = 'id,product_id,description_key,class_code,class_name,unit_code,origin_code,vat_category';
export type TaxSale = { invoice: PlanInvoice & { id: string; customer_id: string }; lines: InvoiceLine[]; details: TaxDetails[]; customer: PlanCustomer; credited: boolean; payment: string; standardRate: number; plan: Plan };

/** Everything a tax invoice is made from. The screen and the sender read it here, so they can never disagree. */
export async function readTaxSale(db: SupabaseClient, organizationId: string, invoiceId: string, exchangeRate: number | null, now: Date, test = false): Promise<TaxSale | null> {
  const must = <T>(result: { data: T; error: unknown }): T => { if (result.error) throw result.error; return result.data; };
  const invoice = must(await db.from('invoices').select('id,invoice_number,status,issue_date,currency,total,customer_id,collection_obligation_id').eq('organization_id', organizationId).eq('id', invoiceId).maybeSingle()) as any;
  if (!invoice) return null;
  const [lines, customer, credits, obligation, paid, changes] = await Promise.all([
    db.from('sales_document_lines').select('line_number,product_id,description,quantity,unit_price,tax_rate,line_subtotal,line_tax,vat_category').eq('organization_id', organizationId).eq('document_kind', 'INVOICE').eq('document_id', invoice.id).order('line_number'),
    db.from('customers').select('name,tpin').eq('organization_id', organizationId).eq('id', invoice.customer_id).single(),
    db.from('credit_notes').select('id').eq('organization_id', organizationId).eq('invoice_id', invoice.id).limit(1),
    db.from('collection_obligations').select('amount_due,amount_allocated').eq('organization_id', organizationId).eq('id', invoice.collection_obligation_id).single(),
    db.from('collection_allocations').select('provider').eq('organization_id', organizationId).eq('obligation_id', invoice.collection_obligation_id).is('reversed_at', null).limit(200),
    readVatChanges(db),
  ]);
  const rows = must(lines) as unknown as InvoiceLine[], owed = must(obligation) as any;
  const [products, work] = await Promise.all([
    readIn<TaxDetails>(rows.flatMap(line => line.product_id ? [line.product_id] : []), part => db.from('tax_item_details').select(DETAILS).eq('organization_id', organizationId).in('product_id', part)),
    readIn<TaxDetails>(rows.flatMap(line => line.product_id ? [] : [descriptionKey(line.description)]), part => db.from('tax_item_details').select(DETAILS).eq('organization_id', organizationId).in('description_key', part)),
  ]);
  const details = [...products, ...work], vat = standardVat(changes, invoice.issue_date);
  return { invoice, lines: rows, details, customer: must(customer) as any, credited: must(credits)!.length > 0,
    payment: paymentCode(Number(owed.amount_due), Number(owed.amount_allocated), (must(paid) as any[]).map(entry => entry.provider ?? '')), standardRate: vat.rate,
    plan: planTaxInvoice(invoice, rows, details, { exchangeRate, now, standardRate: vat.rate, providerReady: test || standardVatSafeToSend(changes, invoice.issue_date, zambiaDay(now)) }) };
}
