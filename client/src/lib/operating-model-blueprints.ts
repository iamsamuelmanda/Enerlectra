export type BusinessModelKey =
  | 'SOLAR_INSTALLER'
  | 'PAYGO_PROVIDER'
  | 'DISTRIBUTOR'
  | 'MINI_GRID'
  | 'OPERATIONS_AND_MAINTENANCE'
  | 'ENERGY_AS_A_SERVICE';

export type WorkspaceRoleKey = 'OWNER' | 'OPERATOR' | 'TECHNICIAN' | 'FINANCE' | 'VIEWER';
export type TeamStructure = 'SOLO' | 'TEAM';

export type RoleBlueprint = {
  role: WorkspaceRoleKey;
  label: string;
  shortLabel: string;
  soloLabel?: string;
  summary: string;
  soloSummary?: string;
  nextStep: string;
};

export type OperatingModelBlueprint = {
  key: BusinessModelKey;
  label: string;
  shortLabel: string;
  description: string;
  workAreas: readonly string[];
  homeSubtitle: string;
  dayOneFocus: string;
  ellieGuidance: string;
  firstJobs: readonly string[];
  salesDescription: string;
  roles: Record<WorkspaceRoleKey, RoleBlueprint>;
};

export const WORKSPACE_ROLE_KEYS: readonly WorkspaceRoleKey[] = [
  'OWNER',
  'OPERATOR',
  'TECHNICIAN',
  'FINANCE',
  'VIEWER',
];

export const OPERATING_MODEL_BLUEPRINTS: readonly OperatingModelBlueprint[] = [
  {
    key: 'SOLAR_INSTALLER',
    label: 'Solar installer or EPC',
    shortLabel: 'Solar installer',
    description: 'You survey sites, quote, install and commission solar systems.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'SITE_MANAGEMENT',
      'SALES',
      'STOCK',
      'INSTALLATION',
      'COMMISSIONING',
      'WARRANTY',
      'MAINTENANCE',
      'FIELD_SERVICE',
      'CUSTOMER_SUPPORT',
      'COLLECTIONS',
    ],
    homeSubtitle: 'Quotes, site surveys, installations, commissioning and service visits in one place.',
    dayOneFocus: 'customer quotes, site surveys and active installations',
    ellieGuidance: 'Focus on quote-to-install handoffs, site survey pins, commissioning sign-off before handover, and warranty spares.',
    firstJobs: ['SALES', 'SITE_MANAGEMENT', 'CUSTOMER_MANAGEMENT', 'FIELD_SERVICE'],
    salesDescription: 'Price a solar system, reserve stock and turn accepted quotes into invoices.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'Owner / Managing director',
        shortLabel: 'Owner',
        soloLabel: 'Solo owner-operator',
        summary: 'Approves team access, billing, large system quotes and final commissioning rules.',
        soloSummary: 'You handle quotes, site visits, stock, installations and collections yourself.',
        nextStep: 'Open Home to review quotes, installations and team work across the business.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Project & dispatch coordinator',
        shortLabel: 'Project lead',
        summary: 'Manages customer enquiries, quotes, materials allocation and installer scheduling.',
        nextStep: 'Start from Quotes, Customers or Installations on Home to coordinate active jobs.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'Solar installer & service tech',
        shortLabel: 'Installer / Tech',
        summary: 'Runs site surveys, system installations, commissioning checklists and fault repairs.',
        nextStep: 'Open Home to see your site visits, installations and commissioning tasks.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'Accounts & milestone billing',
        shortLabel: 'Finance',
        summary: 'Tracks deposits, milestone invoices, overdue balances and supplier payments.',
        nextStep: 'Open Home to check invoices, deposits and payment follow-ups.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Partner / Quality observer',
        shortLabel: 'Observer',
        summary: 'Reviews projects, commissioning evidence and customer records without editing.',
        nextStep: 'Open any work area on Home to review records and commissioning proof.',
      },
    },
  },
  {
    key: 'PAYGO_PROVIDER',
    label: 'Pay-as-you-go solar',
    shortLabel: 'PAYGo solar',
    description: 'Customers pay in instalments and receive unlock tokens.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'SITE_MANAGEMENT',
      'STOCK',
      'PAYGO',
      'PAYMENT_RECONCILIATION',
      'COLLECTIONS',
      'CUSTOMER_SUPPORT',
      'FIELD_SERVICE',
      'WARRANTY',
    ],
    homeSubtitle: 'PAYGo plans, customer accounts, mobile-money repayments, tokens and field support.',
    dayOneFocus: 'PAYGo plans, repayments, token status and kit stock',
    ellieGuidance: 'Watch locked or overdue accounts, unmatched mobile-money deposits, field swap requests and agent kit stock.',
    firstJobs: ['PAYGO', 'CUSTOMER_MANAGEMENT', 'STOCK', 'CUSTOMER_SUPPORT'],
    salesDescription: 'Prepare kit quotes or cash-sale invoices alongside your PAYGo plans.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'Founder / PAYGo lead',
        shortLabel: 'Owner',
        soloLabel: 'Solo PAYGo operator',
        summary: 'Sets PAYGo plans, approves agent roles, watches portfolio health and handles exceptions.',
        soloSummary: 'You sign up buyers, track repayments, issue unlock tokens and service kits yourself.',
        nextStep: 'Open Pay-as-you-go accounts and Payment checks on Home to see portfolio health.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Agent & customer ops lead',
        shortLabel: 'Ops lead',
        summary: 'Registers buyers, allocates kit stock to agents, resolves token queries and dispatches swaps.',
        nextStep: 'Open Pay-as-you-go accounts and Customer support to keep accounts active.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'Field installer & recovery agent',
        shortLabel: 'Field agent',
        summary: 'Installs kits, captures GPS site pins, handles warranty swaps and unit recovery.',
        nextStep: 'Open Service & repair jobs or Sites and equipment on Home for field visits.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'Credit, token & collections officer',
        shortLabel: 'Collections',
        summary: 'Reconciles mobile-money repayments, checks arrears and oversees token release rules.',
        nextStep: 'Open Payment reconciliation and Pay-as-you-go accounts to clear deposits and arrears.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Credit partner / Portfolio viewer',
        shortLabel: 'Viewer',
        summary: 'Inspects repayment status, stock counts and customer accounts read-only.',
        nextStep: 'Review Pay-as-you-go accounts and balances in read-only mode.',
      },
    },
  },
  {
    key: 'DISTRIBUTOR',
    label: 'Shop, distributor or wholesaler',
    shortLabel: 'Shop & wholesale',
    description: 'You sell solar equipment over the counter or to trade buyers.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'STOCK',
      'SALES',
      'COLLECTIONS',
      'WARRANTY',
      'CUSTOMER_SUPPORT',
      'PAYMENT_RECONCILIATION',
    ],
    homeSubtitle: 'Quotes, invoices, counter and warehouse stock, serial tracking and warranty returns.',
    dayOneFocus: 'stock counts, shop or wholesale quotes, invoices and warranty returns',
    ellieGuidance: 'Prioritize fast quoting, serial-numbered stock levels, overdue trade invoices and equipment warranty claims.',
    firstJobs: ['STOCK', 'SALES', 'CUSTOMER_MANAGEMENT', 'WARRANTY'],
    salesDescription: 'Quote equipment for walk-in or trade buyers and turn accepted quotes into invoices.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'Shop / Wholesale owner',
        shortLabel: 'Owner',
        soloLabel: 'Solo shopkeeper',
        summary: 'Sets trade pricing, oversees supplier restocking, team roles and cashflow.',
        soloSummary: 'You price items, count stock, invoice customers, bank receipts and handle returns yourself.',
        nextStep: 'Open Quotes and invoices or Stock on Home to run daily trade.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Counter sales & stock lead',
        shortLabel: 'Sales & stock',
        summary: 'Writes quotes and invoices, logs stock deliveries, tracks serial numbers and serves buyers.',
        nextStep: 'Start in Quotes and invoices and Stock on Home.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'Warranty & bench technician',
        shortLabel: 'Bench tech',
        summary: 'Tests returned inverters, batteries and panels, logs serial numbers and resolves warranty swaps.',
        nextStep: 'Open Warranty and Customer support on Home to inspect returned equipment.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'Cashier & accounts clerk',
        shortLabel: 'Cashier / Accounts',
        summary: 'Reconciles cash, bank and mobile-money receipts and follows up trade credit balances.',
        nextStep: 'Open Payment reconciliation and Payment follow-ups on Home.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Auditor / Stock observer',
        shortLabel: 'Auditor',
        summary: 'Checks stock balances, sales history and warranty logs read-only.',
        nextStep: 'Open Stock or Quotes and invoices to review records read-only.',
      },
    },
  },
  {
    key: 'MINI_GRID',
    label: 'Mini-grid operator',
    shortLabel: 'Mini-grid',
    description: 'You operate a local power grid and bill connected customers.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'SITE_MANAGEMENT',
      'MONITORING',
      'MAINTENANCE',
      'FIELD_SERVICE',
      'PAYMENT_RECONCILIATION',
      'COLLECTIONS',
      'CUSTOMER_SUPPORT',
      'PORTFOLIO_REPORTING',
      'STOCK',
    ],
    homeSubtitle: 'Grid alerts, generation sites, customer connections, billing and field maintenance.',
    dayOneFocus: 'generation sites, equipment alerts, customer connections and tariff collections',
    ellieGuidance: 'Surface inverter or battery alerts, feeder outages, preventive servicing due dates and uncollected customer balances.',
    firstJobs: ['SITE_MANAGEMENT', 'MONITORING', 'CUSTOMER_MANAGEMENT', 'MAINTENANCE'],
    salesDescription: 'Quote new grid connections or commercial extensions and issue invoices.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'Grid owner / Director',
        shortLabel: 'Owner',
        soloLabel: 'Solo mini-grid operator',
        summary: 'Oversees plant uptime, tariff rules, team access and investor reporting.',
        soloSummary: 'You monitor grid uptime, handle customer issues, collect payments and maintain site assets.',
        nextStep: 'Open Monitoring and Sites and equipment on Home to inspect grid status.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Plant & customer ops lead',
        shortLabel: 'Grid ops',
        summary: 'Tracks monitoring alerts, routes maintenance teams, manages spares and handles customer tickets.',
        nextStep: 'Check Monitoring and Customer support on Home for active site alerts.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'Site & distribution technician',
        shortLabel: 'Grid tech',
        summary: 'Inspects generation assets, meters and distribution lines and closes field repair orders.',
        nextStep: 'Open Service & repair jobs, Maintenance and Sites on Home.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'Tariff & collections officer',
        shortLabel: 'Tariff & billing',
        summary: 'Reconciles customer tariff payments, manages arrears and compiles portfolio reports.',
        nextStep: 'Open Payment reconciliation and Payment follow-ups on Home.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Regulator / Investor viewer',
        shortLabel: 'Viewer',
        summary: 'Inspects uptime alerts, site assets and portfolio reports without editing.',
        nextStep: 'Open Monitoring or Reports on Home for read-only grid oversight.',
      },
    },
  },
  {
    key: 'OPERATIONS_AND_MAINTENANCE',
    label: 'Operations and maintenance (O&M)',
    shortLabel: 'O&M contractor',
    description: 'You maintain, monitor and repair other people’s solar systems.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'SITE_MANAGEMENT',
      'MAINTENANCE',
      'FIELD_SERVICE',
      'MONITORING',
      'CONTRACT_MANAGEMENT',
      'WARRANTY',
      'CUSTOMER_SUPPORT',
    ],
    homeSubtitle: 'Preventive maintenance plans, monitoring alerts, service contracts and field repairs.',
    dayOneFocus: 'site maintenance schedules, active fault alerts and SLA contracts',
    ellieGuidance: 'Track upcoming maintenance visits, escalated monitoring faults, warranty replacements and SLA renewal dates.',
    firstJobs: ['MAINTENANCE', 'FIELD_SERVICE', 'CONTRACT_MANAGEMENT', 'MONITORING'],
    salesDescription: 'Quote repair callouts or annual O&M retainers and invoice completed work.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'O&M principal / Director',
        shortLabel: 'Owner',
        soloLabel: 'Solo O&M specialist',
        summary: 'Owns client service agreements, SLA standards, engineer capacity and team access.',
        soloSummary: 'You manage client contracts, site alerts, preventive servicing and field repairs yourself.',
        nextStep: 'Open Maintenance and Contracts on Home to keep SLAs on schedule.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Maintenance & dispatch planner',
        shortLabel: 'Planner',
        summary: 'Schedules preventive maintenance, dispatches engineers on fault alerts and tracks warranties.',
        nextStep: 'Open Maintenance, Monitoring and Service & repair jobs on Home.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'Field service engineer',
        shortLabel: 'Service engineer',
        summary: 'Performs scheduled servicing, site diagnostics, warranty swaps and completion reports.',
        nextStep: 'Open Service & repair jobs and Maintenance on Home for today’s sites.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'SLA contracts & billing officer',
        shortLabel: 'Contracts & billing',
        summary: 'Tracks retainer renewals, callout billing and contract obligations.',
        nextStep: 'Open Contracts on Home to review service agreements and renewal dates.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Client asset observer',
        shortLabel: 'Client viewer',
        summary: 'Reviews completed site maintenance, fault logs and contract compliance read-only.',
        nextStep: 'Open Maintenance or Sites and equipment to review work history.',
      },
    },
  },
  {
    key: 'ENERGY_AS_A_SERVICE',
    label: 'Commercial power supply',
    shortLabel: 'Commercial power',
    description: 'You own solar assets on client sites and bill monthly for power.',
    workAreas: [
      'CUSTOMER_MANAGEMENT',
      'SITE_MANAGEMENT',
      'CONTRACT_MANAGEMENT',
      'MONITORING',
      'MAINTENANCE',
      'PORTFOLIO_REPORTING',
      'COLLECTIONS',
      'PAYMENT_RECONCILIATION',
    ],
    homeSubtitle: 'Commercial agreements, site uptime, asset maintenance and monthly power billing.',
    dayOneFocus: 'client agreements, site performance, maintenance and monthly collections',
    ellieGuidance: 'Watch SLA obligations, site availability alerts, preventive maintenance schedules and monthly invoice settlements.',
    firstJobs: ['CONTRACT_MANAGEMENT', 'SITE_MANAGEMENT', 'MONITORING', 'MAINTENANCE'],
    salesDescription: 'Issue commercial tariff proposals and monthly power supply invoices.',
    roles: {
      OWNER: {
        role: 'OWNER',
        label: 'Managing partner / Asset owner',
        shortLabel: 'Owner',
        soloLabel: 'Solo EaaS operator',
        summary: 'Oversees commercial PPAs/leases, portfolio performance, billing and team governance.',
        soloSummary: 'You manage client agreements, monitor site uptime, schedule servicing and reconcile billing.',
        nextStep: 'Open Contracts and Monitoring on Home to inspect portfolio health.',
      },
      OPERATOR: {
        role: 'OPERATOR',
        label: 'Portfolio & client operations lead',
        shortLabel: 'Asset ops',
        summary: 'Watches commercial site uptime, manages maintenance schedules and client communications.',
        nextStep: 'Open Monitoring and Contracts on Home to review client sites.',
      },
      TECHNICIAN: {
        role: 'TECHNICIAN',
        label: 'C&I site reliability technician',
        shortLabel: 'Site engineer',
        summary: 'Maintains commercial inverters, storage and meters on client rooftops and sites.',
        nextStep: 'Open Sites and equipment and Maintenance on Home for asset tasks.',
      },
      FINANCE: {
        role: 'FINANCE',
        label: 'Commercial billing & treasury',
        shortLabel: 'Billing & treasury',
        summary: 'Reconciles monthly power bills, tracks arrears and builds portfolio summaries.',
        nextStep: 'Open Payment reconciliation, Payment follow-ups and Reports on Home.',
      },
      VIEWER: {
        role: 'VIEWER',
        label: 'Lender / Offtaker observer',
        shortLabel: 'Viewer',
        summary: 'Reviews contract performance, site availability and financial reports read-only.',
        nextStep: 'Open Reports or Contracts on Home for read-only portfolio visibility.',
      },
    },
  },
];

const BLUEPRINT_BY_KEY = new Map<BusinessModelKey, OperatingModelBlueprint>(
  OPERATING_MODEL_BLUEPRINTS.map(bp => [bp.key, bp]),
);

export function getOperatingModelBlueprint(key: string): OperatingModelBlueprint | undefined {
  return BLUEPRINT_BY_KEY.get(key as BusinessModelKey);
}

export function normalizeBusinessModelKeys(value: unknown): BusinessModelKey[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is BusinessModelKey => typeof item === 'string' && BLUEPRINT_BY_KEY.has(item as BusinessModelKey)))];
}

export function defaultCapabilitiesForModels(
  models: readonly string[],
  offered?: readonly string[],
): string[] {
  const valid = normalizeBusinessModelKeys(models);
  if (valid.length === 0) return [];
  const wanted = new Set(valid.flatMap(key => BLUEPRINT_BY_KEY.get(key)!.workAreas));
  if (!offered || offered.length === 0) {
    return [...wanted];
  }
  return offered.filter(key => wanted.has(key));
}

const DEFAULT_GENERIC_ROLES: Record<WorkspaceRoleKey, RoleBlueprint> = {
  OWNER: {
    role: 'OWNER',
    label: 'Owner',
    shortLabel: 'Owner',
    soloLabel: 'Solo owner-operator',
    summary: 'Full access across business settings, team, billing and all daily work.',
    soloSummary: 'You run every part of the business yourself and have access to every enabled work area.',
    nextStep: 'Open Home to see your enabled work areas and priority actions.',
  },
  OPERATOR: {
    role: 'OPERATOR',
    label: 'Operations coordinator',
    shortLabel: 'Operations',
    summary: 'Runs daily customer enquiries, dispatch, sales, stock and support without changing org billing or security.',
    nextStep: 'Start with the work areas you have access to on Home.',
  },
  TECHNICIAN: {
    role: 'TECHNICIAN',
    label: 'Field technician',
    shortLabel: 'Technician',
    summary: 'Handles site visits, equipment records, installations, maintenance and repair reports.',
    nextStep: 'Open Home to find your available field and service work.',
  },
  FINANCE: {
    role: 'FINANCE',
    label: 'Finance & collections',
    shortLabel: 'Finance',
    summary: 'Manages quotes, invoices, payment reconciliation and open balances.',
    nextStep: 'Open Home to find the finance work areas available to you.',
  },
  VIEWER: {
    role: 'VIEWER',
    label: 'Viewer',
    shortLabel: 'Viewer',
    summary: 'Inspects records across allowed work areas without making changes.',
    nextStep: 'You can view records your role allows, but you can’t change them. Ask a workspace administrator if you need to do more.',
  },
};

export function rolesForBusinessModels(
  models: readonly string[],
  teamStructure: TeamStructure = 'TEAM',
): RoleBlueprint[] {
  const valid = normalizeBusinessModelKeys(models);
  if (valid.length === 1) {
    const bp = BLUEPRINT_BY_KEY.get(valid[0])!;
    return WORKSPACE_ROLE_KEYS.map(roleKey => {
      const def = bp.roles[roleKey];
      if (roleKey === 'OWNER' && teamStructure === 'SOLO') {
        return {
          ...def,
          label: def.soloLabel ?? def.label,
          summary: def.soloSummary ?? def.summary,
        };
      }
      return def;
    });
  }

  return WORKSPACE_ROLE_KEYS.map(roleKey => {
    const def = DEFAULT_GENERIC_ROLES[roleKey];
    if (roleKey === 'OWNER' && teamStructure === 'SOLO') {
      return {
        ...def,
        label: def.soloLabel ?? def.label,
        summary: def.soloSummary ?? def.summary,
      };
    }
    if (valid.length > 1) {
      const combinedLabels = [...new Set(valid.map(k => BLUEPRINT_BY_KEY.get(k)!.roles[roleKey].shortLabel))];
      return {
        ...def,
        label: roleKey === 'OWNER' ? 'Owner' : `${def.label} (${combinedLabels.slice(0, 2).join(' / ')})`,
      };
    }
    return def;
  });
}

export function roleBlueprintForKey(
  roleKey: string | undefined,
  models: readonly string[] = [],
  teamStructure: TeamStructure = 'TEAM',
): RoleBlueprint | undefined {
  if (!roleKey) return undefined;
  return rolesForBusinessModels(models, teamStructure).find(item => item.role === roleKey);
}

export function homeSubtitleForSetup(params: {
  models: readonly string[];
  roles: readonly string[];
  teamStructure?: string;
}): string {
  const valid = normalizeBusinessModelKeys(params.models);
  const fieldFirst =
    params.roles.includes('TECHNICIAN') &&
    !params.roles.some(role => role === 'OWNER' || role === 'OPERATOR');
  const financeFirst =
    params.roles.includes('FINANCE') &&
    !params.roles.some(role => role === 'OWNER' || role === 'OPERATOR');

  if (valid.length === 1) {
    const bp = BLUEPRINT_BY_KEY.get(valid[0])!;
    if (fieldFirst) return `${bp.roles.TECHNICIAN.label}: ${bp.roles.TECHNICIAN.summary}`;
    if (financeFirst) return `${bp.roles.FINANCE.label}: ${bp.roles.FINANCE.summary}`;
    return bp.homeSubtitle;
  }
  if (fieldFirst) return 'Your site visits, equipment checks and field jobs for today.';
  if (financeFirst) return 'Payments, reconciliations, invoices and overdue balances.';
  if (valid.length > 1) {
    const names = valid.map(key => BLUEPRINT_BY_KEY.get(key)!.shortLabel).slice(0, 3).join(', ');
    return `Tailored for ${names}: your enabled work areas, customers and payments in one place.`;
  }
  return 'Customers, work areas and daily actions in one place.';
}

export function firstJobsForBusinessModels(
  models: readonly string[],
  enabledWorkAreas?: readonly string[],
): string[] {
  const valid = normalizeBusinessModelKeys(models);
  const ordered: string[] = [];
  for (const key of valid) {
    for (const job of BLUEPRINT_BY_KEY.get(key)!.firstJobs) {
      if (!ordered.includes(job)) ordered.push(job);
    }
  }
  const defaults = ['CUSTOMER_MANAGEMENT', 'CUSTOMER_SUPPORT', 'FIELD_SERVICE'];
  for (const job of defaults) {
    if (!ordered.includes(job)) ordered.push(job);
  }
  if (enabledWorkAreas && enabledWorkAreas.length > 0) {
    const enabledSet = new Set(enabledWorkAreas);
    const matching = ordered.filter(job => enabledSet.has(job));
    if (matching.length > 0) return matching.slice(0, 4);
  }
  return ordered.slice(0, 4);
}
