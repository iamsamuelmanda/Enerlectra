/** The parts of a customer's page. Each belongs to the work areas that produce it. */
export type CustomerSectionKey = 'paygo' | 'payments' | 'sales' | 'sites' | 'equipment' | 'work';

const SECTION_WORK_AREAS: Readonly<Record<CustomerSectionKey, readonly string[]>> = {
  paygo: ['PAYGO'],
  payments: ['COLLECTIONS', 'PAYMENT_RECONCILIATION'],
  sales: ['SALES'],
  sites: ['SITE_MANAGEMENT'],
  equipment: ['SITE_MANAGEMENT', 'INSTALLATION', 'COMMISSIONING', 'WARRANTY', 'MAINTENANCE', 'MONITORING', 'REMOTE_SERVICE'],
  work: ['CUSTOMER_SUPPORT', 'FIELD_SERVICE'],
};

/** What each kind of business looks at first when it opens a customer. */
const ORDER_BY_BUSINESS: Readonly<Record<string, readonly CustomerSectionKey[]>> = {
  PAYGO_PROVIDER: ['paygo', 'payments', 'work', 'equipment', 'sites', 'sales'],
  SOLAR_INSTALLER: ['equipment', 'work', 'sales', 'payments', 'sites', 'paygo'],
  DISTRIBUTOR: ['sales', 'payments', 'equipment', 'work', 'sites', 'paygo'],
  MINI_GRID: ['payments', 'work', 'sites', 'equipment', 'paygo', 'sales'],
  OPERATIONS_AND_MAINTENANCE: ['equipment', 'work', 'sites', 'payments', 'sales', 'paygo'],
  ENERGY_AS_A_SERVICE: ['payments', 'sites', 'equipment', 'work', 'sales', 'paygo'],
};
const DEFAULT_ORDER: readonly CustomerSectionKey[] = ['work', 'payments', 'paygo', 'sales', 'equipment', 'sites'];

type Present = { paygo: boolean; payments: boolean; sales: boolean; sites: number; assets: number; work: number };

/**
 * Which sections a customer's page shows, and in what order, for this business.
 * A section shows when the business has one of its work areas switched on, or when the customer
 * already has records there; money sections show only when their work area is on, because the
 * server only returns them then. The order follows the business types the owner chose, so a
 * pay-as-you-go company sees accounts first, an installer equipment, a shop quotes and invoices.
 * With several business types, each section takes its best position across them.
 */
export function customerSections(workAreas: readonly string[], businessModels: readonly string[], present: Present): CustomerSectionKey[] {
  const on = (key: CustomerSectionKey) => SECTION_WORK_AREAS[key].some(area => workAreas.includes(area));
  const visible = DEFAULT_ORDER.filter(key => {
    if (key === 'paygo' || key === 'payments' || key === 'sales') return present[key];
    if (key === 'sites') return on('sites') || present.sites > 0;
    if (key === 'equipment') return on('equipment') || present.assets > 0;
    return on('work') || present.work > 0;
  });
  const orders = businessModels.map(model => ORDER_BY_BUSINESS[model]).filter(Boolean);
  const rank = (key: CustomerSectionKey) => orders.length
    ? Math.min(...orders.map(order => order.indexOf(key)))
    : DEFAULT_ORDER.indexOf(key);
  return [...visible].sort((a, b) => rank(a) - rank(b) || DEFAULT_ORDER.indexOf(a) - DEFAULT_ORDER.indexOf(b));
}
