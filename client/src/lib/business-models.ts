// Kinds of energy business and the work areas each one usually runs.
// A business can pick several. The recommendation is the union, and turning
// it on only adds work areas: it never switches off one already in use.
export type BusinessModelKey =
  | 'SOLAR_INSTALLER'
  | 'PAYGO_PROVIDER'
  | 'DISTRIBUTOR'
  | 'MINI_GRID'
  | 'OPERATIONS_AND_MAINTENANCE'
  | 'ENERGY_AS_A_SERVICE';

export type BusinessModel = {
  key: BusinessModelKey;
  label: string;
  description: string;
  workAreas: readonly string[];
};

export const BUSINESS_MODELS: readonly BusinessModel[] = [
  {
    key: 'SOLAR_INSTALLER',
    label: 'Solar installer or EPC',
    description: 'You quote, install and look after systems.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'SALES', 'STOCK', 'INSTALLATION', 'COMMISSIONING', 'WARRANTY', 'MAINTENANCE', 'FIELD_SERVICE', 'CUSTOMER_SUPPORT', 'COLLECTIONS'],
  },
  {
    key: 'PAYGO_PROVIDER',
    label: 'Pay-as-you-go solar',
    description: 'Customers pay in instalments and get unlock tokens.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'STOCK', 'PAYGO', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'CUSTOMER_SUPPORT', 'FIELD_SERVICE', 'WARRANTY', 'REMOTE_SERVICE'],
  },
  {
    key: 'DISTRIBUTOR',
    label: 'Shop, distributor or wholesaler',
    description: 'You sell equipment in a shop or to other businesses.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'STOCK', 'SALES', 'COLLECTIONS', 'WARRANTY', 'CUSTOMER_SUPPORT', 'PAYMENT_RECONCILIATION'],
  },
  {
    key: 'MINI_GRID',
    label: 'Mini-grid operator',
    description: 'You run a local grid and sell the power.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'MONITORING', 'MAINTENANCE', 'FIELD_SERVICE', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'CUSTOMER_SUPPORT', 'REMOTE_SERVICE', 'PORTFOLIO_REPORTING', 'STOCK'],
  },
  {
    key: 'OPERATIONS_AND_MAINTENANCE',
    label: 'Operations and maintenance (O&M)',
    description: 'You keep other people’s systems running.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'MAINTENANCE', 'FIELD_SERVICE', 'MONITORING', 'CONTRACT_MANAGEMENT', 'WARRANTY', 'REMOTE_SERVICE', 'CUSTOMER_SUPPORT', 'SALES'],
  },
  {
    key: 'ENERGY_AS_A_SERVICE',
    label: 'Commercial power supply',
    description: 'You own systems on a client’s site and bill monthly.',
    workAreas: ['CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT', 'CONTRACT_MANAGEMENT', 'MONITORING', 'MAINTENANCE', 'PORTFOLIO_REPORTING', 'COLLECTIONS', 'PAYMENT_RECONCILIATION'],
  },
];

const KEYS = new Set<string>(BUSINESS_MODELS.map(model => model.key));

export function savedBusinessModels(value: unknown): BusinessModelKey[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is BusinessModelKey => typeof item === 'string' && KEYS.has(item)))];
}

/** Work areas for the chosen models, in a stable order, limited to areas the workspace offers. */
export function recommendedWorkAreas(models: readonly string[], offered: readonly string[]): string[] {
  const wanted = new Set(BUSINESS_MODELS.filter(model => models.includes(model.key)).flatMap(model => model.workAreas));
  return offered.filter(key => wanted.has(key));
}

/** What to enable: everything already on, plus the recommendation. Nothing is switched off. */
export function workAreasAfterTurningOn(enabled: readonly string[], recommended: readonly string[]): string[] {
  return [...new Set([...enabled, ...recommended])];
}
