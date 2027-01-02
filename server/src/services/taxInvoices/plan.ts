import { createHash } from 'node:crypto';
import type { NewSale, SaleLine } from './digitax.js';
import { zambiaDay, type VatCategory } from '../vatRates.js';

/** Turns one of our invoices into a tax invoice, or says exactly what is missing. No guesses and no rounding away money. */
export const UNIT_CHOICES = [
  { code: 'U', label: 'Each' }, { code: 'SET', label: 'Set' }, { code: 'PR', label: 'Pair' }, { code: 'MTR', label: 'Metre' }, { code: 'RL', label: 'Roll' }, { code: 'BX', label: 'Box' },
  { code: 'PA', label: 'Packet' }, { code: 'KG', label: 'Kilogram' }, { code: 'LTR', label: 'Litre' }, { code: 'M2', label: 'Square metre' }, { code: 'ST', label: 'Sheet' }, { code: 'KWT', label: 'Kilowatt' },
] as const;
/** The unit already written on the product, so nobody types it twice. */
const UNIT_WORDS: Record<string, string> = { each: 'U', unit: 'U', units: 'U', pc: 'U', pcs: 'U', piece: 'U', pieces: 'U', set: 'SET', pair: 'PR', m: 'MTR', metre: 'MTR', meter: 'MTR', metres: 'MTR', meters: 'MTR', roll: 'RL', box: 'BX', packet: 'PA', pack: 'PA', kg: 'KG', litre: 'LTR', liter: 'LTR', l: 'LTR', sheet: 'ST' };
export const unitFor = (word: string | null | undefined) => UNIT_WORDS[(word ?? '').trim().toLowerCase()] ?? null;

export type TaxDetails = { id: string; product_id: string | null; description_key: string | null; class_code: string; class_name: string; unit_code: string | null; origin_code: string | null; vat_category: VatCategory };
export type InvoiceLine = { line_number: number; product_id: string | null; description: string; quantity: number | string; unit_price: number | string; tax_rate: number | string; line_subtotal: number | string; line_tax: number | string; vat_category?: VatCategory | null };
export type PlanInvoice = { invoice_number: string; status: string; issue_date: string; currency: string; total: number | string };
export type PlanCustomer = { name: string; tpin: string | null };
export type LineProblem = 'DETAILS_NEEDED' | 'NO_PRICE' | 'VAT_RATE' | 'VAT_DIFFERENT' | 'VAT_MIXED';
export type PlanProblem = { code: 'INVOICE_VOID' | 'TOO_OLD' | 'EXCHANGE_RATE' | 'TOTAL_DIFFERENT' | 'VAT_NOT_READY' } | { code: LineProblem; lineNumber: number };
export type PlannedGroup = { details: TaxDetails; quantity: number; cents: number; name: string };
export type Plan = { problems: PlanProblem[]; groups: PlannedGroup[] };

/** ZRA takes an invoice dated up to 29 days ago. */
export const MOST_DAYS_OLD = 29;
export const descriptionKey = (text: string) => createHash('sha256').update(text.trim().toLowerCase().replace(/\s+/g, ' ')).digest('hex');
export const lusakaDay = zambiaDay;
const cents = (value: number | string) => Math.round(Number(value) * 100);
const thousandths = (value: number | string) => Math.round(Number(value) * 1000);

/**
 * A price including VAT that multiplies back to exactly this total. ZRA works to four decimals, and three panels for
 * 100.00 do not divide evenly, so the price is rounded up and the sliver left over goes on the line as a discount.
 */
export function inclusiveLine(quantity: number, totalCents: number): Pick<SaleLine, 'quantity' | 'unit_price' | 'total_amount' | 'discount_amount'> {
  let units = BigInt(thousandths(quantity)), quantityPlaces = 3;
  if (units <= 0n || totalCents <= 0) throw new Error('TAX_LINE_AMOUNT_INVALID');
  while (quantityPlaces > 0 && units % 10n === 0n) { units /= 10n; quantityPlaces--; }
  const total = BigInt(totalCents) * 100n; // in 1/10,000
  const price = (total + units - 1n) / units, places = 4 - quantityPlaces;
  return { quantity: Number(units) / 10 ** quantityPlaces, unit_price: Number(price) / 10 ** places, total_amount: totalCents / 100, discount_amount: Number(units * price - total) / 10_000 };
}

export function planTaxInvoice(invoice: PlanInvoice, lines: InvoiceLine[], details: TaxDetails[], options: { exchangeRate: number | null; now: Date; standardRate: number; providerReady: boolean }): Plan {
  const problems: PlanProblem[] = [];
  const byProduct = new Map(details.filter(row => row.product_id).map(row => [row.product_id!, row]));
  const byDescription = new Map(details.filter(row => row.description_key).map(row => [row.description_key!, row]));
  if (invoice.status !== 'ISSUED') problems.push({ code: 'INVOICE_VOID' });
  const age = (Date.parse(lusakaDay(options.now)) - Date.parse(invoice.issue_date)) / 86_400_000;
  if (!(age <= MOST_DAYS_OLD)) problems.push({ code: 'TOO_OLD' });
  if (invoice.currency !== 'ZMW' && !(options.exchangeRate && options.exchangeRate > 0)) problems.push({ code: 'EXCHANGE_RATE' });
  // The provider works VAT out itself, and a real invoice at the wrong rate could not be taken back. See standardVatSafeToSend.
  if (!options.providerReady && lines.some(line => Number(line.tax_rate) > 0)) problems.push({ code: 'VAT_NOT_READY' });
  const groups = new Map<string, PlannedGroup>();
  let sum = 0;
  for (const line of lines) {
    const row = line.product_id ? byProduct.get(line.product_id) : byDescription.get(descriptionKey(line.description));
    const total = cents(line.line_subtotal) + cents(line.line_tax), rate = Number(line.tax_rate);
    sum += total;
    // What the invoice said wins over what the product is called today, so an older invoice keeps its own VAT type.
    const vat = line.vat_category ?? (rate === options.standardRate ? 'A' : row && row.vat_category !== 'A' ? row.vat_category : null);
    const problem: LineProblem | null = total <= 0 ? 'NO_PRICE' : rate !== 0 && rate !== options.standardRate ? 'VAT_RATE' : !row ? 'DETAILS_NEEDED'
      : !vat ? 'VAT_DIFFERENT' : (groups.get(row.id)?.details.vat_category ?? vat) !== vat ? 'VAT_MIXED' : null;
    if (problem) { problems.push({ code: problem, lineNumber: line.line_number }); continue; }
    // One line per item: the provider refuses the same item twice.
    const group = groups.get(row!.id) ?? { details: { ...row!, vat_category: vat! }, quantity: 0, cents: 0, name: line.description.trim() };
    group.quantity = (thousandths(group.quantity) + thousandths(line.quantity)) / 1000;
    group.cents += total;
    groups.set(row!.id, group);
  }
  if (sum !== cents(invoice.total)) problems.push({ code: 'TOTAL_DIFFERENT' });
  return { problems, groups: [...groups.values()] };
}

/** How it was paid, in ZRA's codes. An unpaid invoice is a credit sale. */
export function paymentCode(due: number, paid: number, providers: string[]): string {
  if (paid <= 0) return '02';
  if (paid < due) return '03';
  const how = [...new Set(providers.map(name => /mobile|airtel|mtn|zamtel|pawapay|lenco/i.test(name) ? '06' : /bank|transfer/i.test(name) ? '08' : /cash/i.test(name) ? '01' : '07'))];
  return how.length === 1 ? how[0] : '07';
}

export function saleFor(reference: string, invoice: PlanInvoice, customer: PlanCustomer, plan: Plan, itemIds: Map<string, string>, payment: string, exchangeRate: number | null): NewSale {
  return { trader_invoice_number: reference, kind: 'NORMAL', sale_date: invoice.issue_date, currency_code: invoice.currency,
    ...(invoice.currency === 'ZMW' ? {} : { exchange_rate: exchangeRate! }), payment_type_code: payment,
    customer_name: customer.name.trim().slice(0, 100), ...(customer.tpin ? { customer_tpin: customer.tpin } : {}),
    items: plan.groups.map(group => ({ item_id: itemIds.get(group.details.id)!, ...inclusiveLine(group.quantity, group.cents), package_unit_quantity: group.quantity, discount_rate: 0 as const })) };
}
