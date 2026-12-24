/**
 * What each kind of business opens most, most first. Home uses it to order its work areas and the
 * jobs inside them, so a pay-as-you-go company sees accounts and payments first, an installer sees
 * installations and visits first, and a shop sees quotes, invoices and stock first.
 * Work areas a business type does not list keep their usual place after the ones it does.
 */
const OPENED_MOST: Readonly<Record<string, readonly string[]>> = {
  PAYGO_PROVIDER: ['PAYGO', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'CUSTOMER_SUPPORT', 'CUSTOMER_MANAGEMENT', 'REMOTE_SERVICE', 'FIELD_SERVICE', 'STOCK', 'WARRANTY'],
  SOLAR_INSTALLER: ['INSTALLATION', 'FIELD_SERVICE', 'COMMISSIONING', 'SALES', 'CUSTOMER_MANAGEMENT', 'MAINTENANCE', 'WARRANTY', 'STOCK', 'CUSTOMER_SUPPORT', 'COLLECTIONS'],
  DISTRIBUTOR: ['SALES', 'STOCK', 'CUSTOMER_MANAGEMENT', 'COLLECTIONS', 'PAYMENT_RECONCILIATION', 'WARRANTY', 'CUSTOMER_SUPPORT'],
  MINI_GRID: ['PAYMENT_RECONCILIATION', 'MONITORING', 'COLLECTIONS', 'FIELD_SERVICE', 'MAINTENANCE', 'CUSTOMER_SUPPORT', 'REMOTE_SERVICE', 'CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT'],
  OPERATIONS_AND_MAINTENANCE: ['FIELD_SERVICE', 'MAINTENANCE', 'MONITORING', 'REMOTE_SERVICE', 'CONTRACT_MANAGEMENT', 'SITE_MANAGEMENT', 'WARRANTY', 'CUSTOMER_SUPPORT'],
  ENERGY_AS_A_SERVICE: ['CONTRACT_MANAGEMENT', 'MONITORING', 'COLLECTIONS', 'PAYMENT_RECONCILIATION', 'MAINTENANCE', 'PORTFOLIO_REPORTING', 'SITE_MANAGEMENT'],
};

/**
 * Rank of a work area for this business: lower opens first. With several business types, each
 * work area takes its best position across them. Without any, every area ranks the same, so the
 * usual order stays.
 */
export function openedMostRank(businessModels: readonly string[]): (workArea: string) => number {
  const lists = businessModels.map(model => OPENED_MOST[model]).filter(Boolean);
  return workArea => {
    const ranks = lists.map(list => list.indexOf(workArea)).filter(rank => rank >= 0);
    return ranks.length ? Math.min(...ranks) : Number.MAX_SAFE_INTEGER;
  };
}

/**
 * Sorts items by what the business opens most, keeping the given order for ties. Stable, and
 * a no-op when the business has not said what it does.
 */
export function byOpenedMost<T>(items: readonly T[], businessModels: readonly string[], workAreasOf: (item: T) => readonly string[]): T[] {
  const rank = openedMostRank(businessModels);
  const best = (item: T) => Math.min(Number.MAX_SAFE_INTEGER, ...workAreasOf(item).map(rank));
  return items.map((item, index) => ({ item, index, rank: best(item) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.item);
}
