/** Off until switched on. One workspace can try it first. */
export function taxInvoicesEnabled(organizationId?: string | null): boolean {
  if (process.env.TAX_INVOICES_ENABLED === 'true') return true;
  const preview = process.env.TAX_INVOICES_PREVIEW_ORGANIZATION_ID?.trim();
  return Boolean(preview && organizationId && preview === organizationId);
}
export const taxWorkerEnabled = () => process.env.TAX_INVOICES_ENABLED === 'true' || Boolean(process.env.TAX_INVOICES_PREVIEW_ORGANIZATION_ID?.trim());

/** Real tax invoices need a separate, named approval for each business. Being switched on is not enough. */
export function liveTaxInvoicesAllowed(organizationId: string): boolean {
  return (process.env.TAX_INVOICES_LIVE_ORGANIZATION_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean).includes(organizationId);
}
export const TAX_PROVIDER = 'DIGITAX';
export const TAX_WAKE = 'tax-invoice';
