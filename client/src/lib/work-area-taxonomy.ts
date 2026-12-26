import type { Asset, Customer, NativeCapabilityKey, NativeCapabilityRecord, Site } from './operational-api';

export type CapabilityKey = NativeCapabilityKey | 'STOCK' | 'PAYGO' | 'SALES';

export type WorkAreaGroupDef = {
  key: 'customers' | 'payments' | 'sites' | 'contracts' | 'jobs' | 'service' | 'reports';
  label: string;
  keys: readonly CapabilityKey[];
};

/**
 * Single source of truth for work-area grouping across Home, Settings, and Search.
 * Backend capability keys remain unchanged to preserve RBAC and API contracts.
 */
export const WORK_AREA_GROUPS: readonly WorkAreaGroupDef[] = [
  { key: 'customers', label: 'Customers', keys: ['CUSTOMER_MANAGEMENT', 'CUSTOMER_SUPPORT'] },
  { key: 'payments', label: 'Payments', keys: ['SALES', 'PAYMENT_RECONCILIATION', 'COLLECTIONS', 'PAYGO'] },
  { key: 'sites', label: 'Sites', keys: ['SITE_MANAGEMENT', 'STOCK'] },
  { key: 'contracts', label: 'Contracts', keys: ['CONTRACT_MANAGEMENT'] },
  { key: 'jobs', label: 'Installations', keys: ['INSTALLATION', 'COMMISSIONING'] },
  {
    key: 'service',
    label: 'Service and repairs',
    keys: ['FIELD_SERVICE', 'MAINTENANCE', 'WARRANTY', 'MONITORING', 'REMOTE_SERVICE'],
  },
  { key: 'reports', label: 'Reports', keys: ['PORTFOLIO_REPORTING'] },
];

export type WorkAreaMeta = {
  title: string;
  homeLabel: string;
  description: string;
  guidance: string;
  taskTitle: string;
  taskDescription: string;
  workType: string;
  operation: string;
  listTitle: string;
  newAction: string;
  recordTitleLabel: string;
  searchLabel: string;
  searchPlaceholder: string;
  supportsResourceFilters?: boolean;
};

export const WORK_AREA_META: Record<CapabilityKey, WorkAreaMeta> = {
  CUSTOMER_MANAGEMENT: {
    title: 'Customers',
    homeLabel: 'Find a customer',
    description: 'Find a customer, see their records and messages together, and assign follow-ups.',
    guidance: 'Keep customer details and follow-ups together.',
    taskTitle: 'Customer follow-up',
    taskDescription: 'Record a specific task for this customer.',
    workType: 'CONTACT_CUSTOMER',
    operation: 'Create a party or customer record, assign a relationship role, or record a follow-up.',
    listTitle: 'Customer follow-ups',
    newAction: 'Start customer follow-up',
    recordTitleLabel: 'Follow-up title',
    searchLabel: 'Search follow-ups',
    searchPlaceholder: 'Search by title or customer',
    supportsResourceFilters: true,
  },
  SITE_MANAGEMENT: {
    title: 'Sites and equipment',
    homeLabel: 'Sites and equipment',
    description: 'Find locations on the map, manage installed equipment and record site inspections.',
    guidance: 'Search locations, drop map pins, manage equipment and log site inspections.',
    taskTitle: 'Site inspection',
    taskDescription: 'Review the site location, map pin, or equipment inspection record.',
    workType: 'VISIT_SITE',
    operation: 'Register a site, register equipment, and link records to inspections.',
    listTitle: 'Site inspections',
    newAction: 'Start site inspection',
    recordTitleLabel: 'Inspection title',
    searchLabel: 'Search inspections',
    searchPlaceholder: 'Search by inspection title or location',
    supportsResourceFilters: true,
  },
  INSTALLATION: {
    title: 'Installations',
    homeLabel: 'Installations',
    description: 'Create installation orders, assign an owner, set a target date, and track progress with evidence.',
    guidance: 'Plan installations and see how each one is going.',
    taskTitle: 'Installation work request',
    taskDescription: 'Describe the installation activity, location requirements and expected outcome.',
    workType: 'VISIT_SITE',
    operation: 'Create and track an installation work request.',
    listTitle: 'All installations',
    newAction: 'Plan an installation',
    recordTitleLabel: 'Installation title',
    searchLabel: 'Search installations',
    searchPlaceholder: 'Search by title, customer, or location',
    supportsResourceFilters: true,
  },
  COMMISSIONING: {
    title: 'Commissioning',
    homeLabel: 'Check an installation',
    description: 'Run safety checks, retest failed items, and record independent handover sign-off.',
    guidance: 'Record checks, test results and handover decisions.',
    taskTitle: 'Commissioning visit',
    taskDescription: 'Describe the system to be tested, checks required and evidence expected.',
    workType: 'VISIT_SITE',
    operation: 'Create and track a commissioning check.',
    listTitle: 'Commissioning checks',
    newAction: 'Start commissioning',
    recordTitleLabel: 'Check title',
    searchLabel: 'Search checks',
    searchPlaceholder: 'Search by check title or location',
    supportsResourceFilters: true,
  },
  WARRANTY: {
    title: 'Warranty',
    homeLabel: 'Warranty',
    description: 'Track equipment warranty cover and manage defect claims from report to repair or replacement.',
    guidance: 'Manage equipment warranty cover and defect claims.',
    taskTitle: 'Warranty investigation',
    taskDescription: 'Describe the reported defect, equipment and warranty question to investigate.',
    workType: 'INVESTIGATE',
    operation: 'Create and track a warranty claim.',
    listTitle: 'Warranty claims',
    newAction: 'Open warranty claim',
    recordTitleLabel: 'Claim title',
    searchLabel: 'Search warranty claims',
    searchPlaceholder: 'Search by claim, customer, location, or equipment',
    supportsResourceFilters: true,
  },
  MAINTENANCE: {
    title: 'Maintenance',
    homeLabel: 'Maintenance',
    description: 'Plan one-time or recurring equipment servicing, link any location and track due work.',
    guidance: 'Plan recurring maintenance and schedule servicing at customer locations.',
    taskTitle: 'Maintenance work order',
    taskDescription: 'Describe the maintenance required, observed condition and expected result.',
    workType: 'VISIT_SITE',
    operation: 'Create and track maintenance plans.',
    listTitle: 'Maintenance plans',
    newAction: 'Plan maintenance',
    recordTitleLabel: 'Maintenance plan title',
    searchLabel: 'Search maintenance plans',
    searchPlaceholder: 'Search by plan, location, or equipment',
    supportsResourceFilters: true,
  },
  FIELD_SERVICE: {
    title: 'Service & repair jobs',
    homeLabel: 'Service & repair jobs',
    description: 'Book repair and service callouts, assign technicians, plan daily routes and log completion reports.',
    guidance: 'Dispatch technicians for service & repairs, plan routes and log completion reports.',
    taskTitle: 'Service & repair job',
    taskDescription: 'Describe the repair or service job, technician instructions and expected outcome.',
    workType: 'VISIT_SITE',
    operation: 'Create, track and close service & repair jobs.',
    listTitle: 'Service & repair queue',
    newAction: 'Book service or repair',
    recordTitleLabel: 'Job or repair purpose',
    searchLabel: 'Search service & repair jobs',
    searchPlaceholder: 'Search by job, location, customer, or equipment',
    supportsResourceFilters: true,
  },
  PAYMENT_RECONCILIATION: {
    title: 'Payment reconciliation',
    homeLabel: 'Payment reconciliation',
    description: 'Compare customer payments against bank or mobile-money statements and resolve differences.',
    guidance: 'Check payments against what the bank or mobile money provider says.',
    taskTitle: 'Payment reconciliation task',
    taskDescription: 'Include the payment reference, amount, payer and discrepancy to investigate.',
    workType: 'RECONCILE_PAYMENT',
    operation: 'Create and track a payment reconciliation task.',
    listTitle: 'Payment checks',
    newAction: 'Start payment check',
    recordTitleLabel: 'What is this payment for?',
    searchLabel: 'Search payment checks',
    searchPlaceholder: 'Search by title or reference',
    supportsResourceFilters: false,
  },
  COLLECTIONS: {
    title: 'Payment follow-ups',
    homeLabel: 'Payment follow-ups',
    description: 'Track open balances, confirm receipts and schedule team reminders.',
    guidance: 'Keep track of what customers owe and follow up.',
    taskTitle: 'Payment follow-up',
    taskDescription: 'Record the outstanding amount, due context and agreed next contact.',
    workType: 'CONTACT_CUSTOMER',
    operation: 'Create and track a collection follow-up.',
    listTitle: 'Amounts owed',
    newAction: 'Add payment due',
    recordTitleLabel: 'Description',
    searchLabel: 'Search payment follow-ups',
    searchPlaceholder: 'Search by description or customer',
    supportsResourceFilters: true,
  },
  CUSTOMER_SUPPORT: {
    title: 'Customer support',
    homeLabel: 'Customer support',
    description: 'Track customer issues, reply from linked WhatsApp chats and book service & repair visits.',
    guidance: 'Track customer requests until they are sorted.',
    taskTitle: 'Customer support case',
    taskDescription: 'Describe the issue reported, impact and next action required.',
    workType: 'INVESTIGATE',
    operation: 'Create and track a customer support case.',
    listTitle: 'Support cases',
    newAction: 'Create support case',
    recordTitleLabel: 'Case title',
    searchLabel: 'Search support cases',
    searchPlaceholder: 'Search by case title, customer, location, or equipment',
    supportsResourceFilters: true,
  },
  REMOTE_SERVICE: {
    title: 'Remote service',
    homeLabel: 'Remote service',
    description: 'Plan remote checks, record safety verification and fix equipment faults without a site callout.',
    guidance: 'Help customers and fix systems without a site callout.',
    taskTitle: 'Remote diagnostic investigation',
    taskDescription: 'Describe the system, symptoms, evidence and diagnostic question.',
    workType: 'INVESTIGATE',
    operation: 'Create and track a remote diagnostic session.',
    listTitle: 'Remote service sessions',
    newAction: 'Request remote service',
    recordTitleLabel: 'Session title',
    searchLabel: 'Search remote sessions',
    searchPlaceholder: 'Search by session title, location, or equipment',
    supportsResourceFilters: true,
  },
  MONITORING: {
    title: 'Monitoring',
    homeLabel: 'Monitoring',
    description: 'Watch equipment alerts by site, assign owners and escalate faults for service & repairs.',
    guidance: 'Watch equipment alerts, assign owners and escalate faults for service.',
    taskTitle: 'Monitoring follow-up',
    taskDescription: 'Describe the event or condition that needs investigation.',
    workType: 'INVESTIGATE',
    operation: 'Review recorded operational situations and create follow-up work.',
    listTitle: 'Equipment alerts',
    newAction: 'Add monitoring alert',
    recordTitleLabel: 'Alert title',
    searchLabel: 'Search monitoring alerts',
    searchPlaceholder: 'Search by alert title, location, equipment, or code',
    supportsResourceFilters: true,
  },
  CONTRACT_MANAGEMENT: {
    title: 'Contracts',
    homeLabel: 'Contracts',
    description: 'Manage customer agreements, obligations and upcoming renewal dates.',
    guidance: 'Keep agreements, commitments and deadlines together.',
    taskTitle: 'Contract review task',
    taskDescription: 'Identify the parties, contract reference, review question and due date.',
    workType: 'INVESTIGATE',
    operation: 'Create and track a contract review task.',
    listTitle: 'All contracts',
    newAction: 'Add contract',
    recordTitleLabel: 'Contract title',
    searchLabel: 'Search contracts',
    searchPlaceholder: 'Search by contract title, customer, or location',
    supportsResourceFilters: true,
  },
  PORTFOLIO_REPORTING: {
    title: 'Reports',
    homeLabel: 'Reports',
    description: 'Save and run summaries across customers, jobs and open balances.',
    guidance: 'Create reports from your business records.',
    taskTitle: 'Portfolio review',
    taskDescription: 'Record an action arising from this portfolio review.',
    workType: 'INVESTIGATE',
    operation: 'Build and run a report using current business and work records.',
    listTitle: 'Saved reports',
    newAction: 'Add report',
    recordTitleLabel: 'Report title',
    searchLabel: 'Search reports',
    searchPlaceholder: 'Search reports by title',
    supportsResourceFilters: false,
  },
  STOCK: {
    title: 'Stock',
    homeLabel: 'Stock',
    description: 'Track quantities, locations and serial-numbered equipment from warehouse to site.',
    guidance: 'Know what stock you hold, where it is and where each unit went.',
    taskTitle: 'Stock task',
    taskDescription: 'Describe the stock check or delivery.',
    workType: 'GENERAL',
    operation: 'stock',
    listTitle: 'Stock movements',
    newAction: 'Record stock movement',
    recordTitleLabel: 'Movement',
    searchLabel: 'Search stock',
    searchPlaceholder: 'Search stock items or serials',
    supportsResourceFilters: false,
  },
  PAYGO: {
    title: 'Pay-as-you-go accounts',
    homeLabel: 'Pay-as-you-go accounts',
    description: 'Manage plans, active accounts, payments and tokens — spot who is out of credit.',
    guidance: 'Run pay-as-you-go accounts: plans, payments, paid-up dates and tokens.',
    taskTitle: 'Account follow-up',
    taskDescription: 'Describe the follow-up for this account.',
    workType: 'GENERAL',
    operation: 'paygo',
    listTitle: 'Pay-as-you-go accounts',
    newAction: 'Open account',
    recordTitleLabel: 'Account',
    searchLabel: 'Find by account number',
    searchPlaceholder: 'e.g. LSK-001',
    supportsResourceFilters: false,
  },
  SALES: {
    title: 'Quotes and invoices',
    homeLabel: 'Quotes and invoices',
    description: 'Send quotes, capture acceptance, raise invoices and track what is still to collect.',
    guidance: 'Write quotes, record when they are accepted and send invoices.',
    taskTitle: 'Sales follow-up',
    taskDescription: 'Describe the follow-up for this quote or invoice.',
    workType: 'GENERAL',
    operation: 'sales',
    listTitle: 'Quotes and invoices',
    newAction: 'New quote',
    recordTitleLabel: 'Quote or invoice',
    searchLabel: 'Search quotes and invoices',
    searchPlaceholder: 'Search by customer or number',
    supportsResourceFilters: false,
  },
};

export function formatEquipmentStatus(status?: string | null): string {
  switch ((status || '').toUpperCase()) {
    case 'ACTIVE':
      return 'Active';
    case 'INACTIVE':
      return 'Inactive';
    case 'FAULTED':
      return 'Needs service';
    case 'RETIRED':
      return 'Retired';
    default:
      return status ? status.charAt(0).toUpperCase() + status.slice(1).toLowerCase().replaceAll('_', ' ') : '';
  }
}

export function formatEquipmentSummary(
  asset: Pick<Asset, 'asset_type' | 'manufacturer' | 'model' | 'serial_number'> & Partial<Pick<Asset, 'installed_at'>>,
): string {
  const brandModel = [asset.manufacturer, asset.model].filter(Boolean).join(' ').trim();
  const type = asset.asset_type ? asset.asset_type.replaceAll('_', ' ') : '';
  const serial = asset.serial_number ? `Serial ${asset.serial_number}` : '';
  const installed = asset.installed_at && Number.isFinite(Date.parse(asset.installed_at)) ? 'installed ' + new Date(asset.installed_at).toLocaleDateString(undefined, {day:'numeric',month:'short',year:'numeric'}) : '';
  return [brandModel || type, brandModel && type ? type : '', serial, installed].filter(Boolean).join(' · ');
}

export function formatSiteSummary(
  site: Pick<Site, 'address' | 'latitude' | 'longitude'>,
): string {
  const hasPin =
    typeof site.latitude === 'number' &&
    Number.isFinite(site.latitude) &&
    typeof site.longitude === 'number' &&
    Number.isFinite(site.longitude);
  return [site.address?.trim() || 'No address yet', hasPin ? 'Map pin saved' : 'No map pin yet'].join(' · ');
}

export type RecordResourceLookup = {
  customers: readonly Customer[];
  sites: readonly Site[];
  assets: readonly Asset[];
};

export type ResolvedRecordContext = {
  customer?: Customer;
  site?: Site;
  asset?: Asset;
  hasPin: boolean;
  summaryParts: string[];
};

export function resolveRecordContext(
  row: Record<string, unknown> & { customer_id?: unknown; site_id?: unknown; asset_id?: unknown },
  lookup: RecordResourceLookup,
): ResolvedRecordContext {
  const asset = typeof row.asset_id === 'string' ? lookup.assets.find(item => item.id === row.asset_id) : undefined;
  const resolvedSiteId = typeof row.site_id === 'string' ? row.site_id : asset?.site_id || undefined;
  const site = resolvedSiteId ? lookup.sites.find(item => item.id === resolvedSiteId) : undefined;
  const resolvedCustomerId =
    typeof row.customer_id === 'string' ? row.customer_id : asset?.customer_id || site?.customer_id || undefined;
  const customer = resolvedCustomerId ? lookup.customers.find(item => item.id === resolvedCustomerId) : undefined;
  const hasPin =
    Boolean(site) &&
    typeof site!.latitude === 'number' &&
    Number.isFinite(site!.latitude) &&
    typeof site!.longitude === 'number' &&
    Number.isFinite(site!.longitude);

  const summaryParts = [
    customer?.name,
    site ? [site.name, site.address].filter(Boolean).join(' — ') : undefined,
    asset ? formatEquipmentSummary(asset) : undefined,
  ].filter((part): part is string => Boolean(part && part.trim()));

  return { customer, site, asset, hasPin, summaryParts };
}

export function matchesCapabilityRecordFilter(
  row: NativeCapabilityRecord,
  filters: { query?: string; siteId?: string; customerId?: string },
  lookup: RecordResourceLookup,
): boolean {
  const context = resolveRecordContext(row, lookup);

  if (filters.siteId && context.site?.id !== filters.siteId && row.site_id !== filters.siteId) {
    return false;
  }
  if (filters.customerId && context.customer?.id !== filters.customerId && row.customer_id !== filters.customerId) {
    return false;
  }

  const normalizedQuery = (filters.query || '').trim().toLowerCase();
  if (!normalizedQuery) return true;

  const detailsObj =
    row.details && typeof row.details === 'object' && !Array.isArray(row.details)
      ? (row.details as Record<string, unknown>)
      : {};

  const searchableText = [
    row.title,
    row.outcome,
    typeof detailsObj.description === 'string' ? detailsObj.description : '',
    typeof row.alert_code === 'string' ? row.alert_code : '',
    typeof row.maintenance_type === 'string' ? row.maintenance_type : '',
    typeof row.inspection_type === 'string' ? row.inspection_type : '',
    typeof row.category === 'string' ? row.category : '',
    typeof row.defect_description === 'string' ? row.defect_description : '',
    typeof row.contract_reference === 'string' ? row.contract_reference : '',
    typeof row.provider_transaction_reference === 'string' ? row.provider_transaction_reference : '',
    context.customer?.name,
    context.customer?.phone,
    context.customer?.email,
    context.site?.name,
    context.site?.address,
    context.asset?.asset_type,
    context.asset?.manufacturer,
    context.asset?.model,
    context.asset?.serial_number,
  ]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .join(' ')
    .toLowerCase();

  return normalizedQuery
    .split(/\s+/)
    .filter(Boolean)
    .every(token => searchableText.includes(token));
}
