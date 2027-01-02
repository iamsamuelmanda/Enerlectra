// Pure logic for role-tailored Home workspaces and live, time-aware Ellie situational awareness.

import { normalizeBusinessModelKeys, type BusinessModelKey, type TeamStructure } from './operating-model-blueprints';

export type HomeRoleMode =
  | 'OWNER_OPERATOR'
  | 'OPS_LEAD'
  | 'FIELD_TECH'
  | 'FINANCE_COLLECTIONS'
  | 'VIEWER';

export type SituationalSignal = {
  id: string;
  kind: 'MISSING' | 'OUT_OF_PLACE' | 'ATTENTION' | 'READY';
  title: string;
  detail: string;
  href?: string;
  actionLabel?: string;
};

export function resolveHomeRoleMode(
  roles: readonly string[],
  teamStructure: TeamStructure = 'TEAM',
): HomeRoleMode {
  if (roles.includes('OWNER')) return 'OWNER_OPERATOR';
  if (roles.includes('OPERATOR')) return 'OPS_LEAD';
  if (roles.includes('FINANCE')) return 'FINANCE_COLLECTIONS';
  if (roles.includes('TECHNICIAN')) return 'FIELD_TECH';
  if (roles.includes('VIEWER')) return 'VIEWER';
  return teamStructure === 'SOLO' ? 'OWNER_OPERATOR' : 'VIEWER';
}

export function timeOfDayPeriod(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export function greetingForHour(hour: number, firstName?: string): string {
  const period = timeOfDayPeriod(hour);
  const part = period === 'morning' ? 'Good morning' : period === 'afternoon' ? 'Good afternoon' : 'Good evening';
  const cleanName = (firstName || '').trim().split(/\s+/)[0];
  return cleanName ? `${part}, ${cleanName}` : part;
}

export function formatRelativeUpdate(updatedAtIso?: string | null, nowMs: number = Date.now()): string {
  if (!updatedAtIso) return 'Live';
  const parsed = Date.parse(updatedAtIso);
  if (!Number.isFinite(parsed)) return 'Live';
  const deltaSeconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (deltaSeconds < 45) return 'Updated just now';
  const deltaMinutes = Math.floor(deltaSeconds / 60);
  if (deltaMinutes < 60) return `Updated ${deltaMinutes}m ago`;
  const deltaHours = Math.floor(deltaMinutes / 60);
  if (deltaHours < 24) return `Updated ${deltaHours}h ago`;
  return `Updated ${Math.floor(deltaHours / 24)}d ago`;
}

export type RoleHomeLayout = {
  heading: string;
  attentionHeading: string;
  paymentsHeading: string;
  actionsHeading: string;
  workAreasHeading: string;
  sectionOrder: ReadonlyArray<'brief' | 'attention' | 'payments' | 'actions' | 'tools' | 'tailored' | 'workAreas'>;
  showInviteShortcut: boolean;
  showReadOnlyNote: boolean;
  priorityActionOrder: readonly string[];
  priorityGroupOrder: readonly string[];
};

export function homeLayoutForRole(
  roleMode: HomeRoleMode,
  models: readonly string[] = [],
): RoleHomeLayout {
  const validModels = normalizeBusinessModelKeys(models);
  const isPaygo = validModels.includes('PAYGO_PROVIDER');

  switch (roleMode) {
    case 'FIELD_TECH':
      return {
        heading: 'Today’s field work',
        attentionHeading: 'Assigned visits & alerts',
        paymentsHeading: 'Field payment checks',
        actionsHeading: 'Quick field actions',
        workAreasHeading: 'Field tools & records',
        sectionOrder: ['brief', 'attention', 'actions', 'workAreas', 'tools', 'payments', 'tailored'],
        showInviteShortcut: false,
        showReadOnlyNote: false,
        priorityActionOrder: ['FIELD_SERVICE', 'SITE_MANAGEMENT', 'MAINTENANCE', 'MONITORING', 'PAYGO', 'WARRANTY'],
        priorityGroupOrder: ['service', 'sites', 'jobs', 'customers', 'payments', 'contracts', 'reports'],
      };
    case 'FINANCE_COLLECTIONS':
      return {
        heading: isPaygo ? 'Payments and tokens' : 'Payments & accounts',
        attentionHeading: 'Follow-ups & approvals',
        paymentsHeading: 'Payments & tokens to clear',
        actionsHeading: 'Record & reconcile',
        workAreasHeading: 'Finance & account areas',
        sectionOrder: ['brief', 'payments', 'actions', 'attention', 'workAreas', 'tools', 'tailored'],
        showInviteShortcut: false,
        showReadOnlyNote: false,
        priorityActionOrder: ['PAYGO', 'PAYMENT_RECONCILIATION', 'SALES', 'CONTRACT_MANAGEMENT', 'CUSTOMER_MANAGEMENT'],
        priorityGroupOrder: ['payments', 'contracts', 'customers', 'reports', 'sites', 'service', 'jobs'],
      };
    case 'OPS_LEAD':
      return {
        heading: isPaygo ? 'PAYGo operations' : 'Daily operations',
        attentionHeading: 'Needs dispatch or review',
        paymentsHeading: 'Payments and tokens to check',
        actionsHeading: '1-tap team actions',
        workAreasHeading: 'Active work areas',
        sectionOrder: ['brief', 'attention', 'payments', 'actions', 'tools', 'tailored', 'workAreas'],
        showInviteShortcut: true,
        showReadOnlyNote: false,
        priorityActionOrder: ['PAYGO', 'CUSTOMER_SUPPORT', 'STOCK', 'FIELD_SERVICE', 'SALES', 'CUSTOMER_MANAGEMENT'],
        priorityGroupOrder: ['payments', 'customers', 'service', 'sites', 'jobs', 'contracts', 'reports'],
      };
    case 'VIEWER':
      return {
        heading: 'Business overview',
        attentionHeading: 'Open alerts',
        paymentsHeading: 'Pending payment checks',
        actionsHeading: 'Quick views',
        workAreasHeading: 'View-only work areas',
        sectionOrder: ['brief', 'workAreas', 'attention', 'payments', 'tools', 'tailored', 'actions'],
        showInviteShortcut: false,
        showReadOnlyNote: true,
        priorityActionOrder: ['PORTFOLIO_REPORTING', 'PAYGO', 'MONITORING'],
        priorityGroupOrder: ['reports', 'payments', 'customers', 'sites', 'service', 'contracts', 'jobs'],
      };
    case 'OWNER_OPERATOR':
    default:
      return {
        heading: 'Home',
        attentionHeading: 'Needs you',
        paymentsHeading: 'Payments and tokens to check',
        actionsHeading: 'Start work',
        workAreasHeading: 'Work areas',
        sectionOrder: ['brief', 'attention', 'payments', 'actions', 'tailored', 'tools', 'workAreas'],
        showInviteShortcut: true,
        showReadOnlyNote: false,
        priorityActionOrder: ['PAYGO', 'PAYMENT_RECONCILIATION', 'SALES', 'STOCK', 'SITE_MANAGEMENT', 'CUSTOMER_MANAGEMENT', 'FIELD_SERVICE'],
        priorityGroupOrder: ['payments', 'customers', 'service', 'sites', 'contracts', 'jobs', 'reports'],
      };
  }
}

export type BriefMetric = {
  id: string;
  label: string;
  value: number | string;
  tone?: 'default' | 'warning' | 'positive';
  href?: string;
};

export type BriefHeadlineInput = {
  roleMode: HomeRoleMode;
  businessModels: readonly BusinessModelKey[];
  outOfCreditCount: number;
  awaitingDepositCount: number;
  activePaygoCount: number;
  /** Left out when the person can't check payments. */
  unmatchedPaymentsCount?: number;
  overduePaymentsCount?: number;
  openSituationsCount: number;
  openWorkCount: number;
  customerCount: number;
  enabledCapabilityCount: number;
  /** What the list under this greeting holds. Null while it is still being read or could not be. */
  needsYouCount?: number | null;
  hour?: number;
};

export function buildMorningBriefSummary(input: BriefHeadlineInput): {
  headline: string;
  metrics: BriefMetric[];
  allClear: boolean;
  isEmptyStart: boolean;
} {
  const isPaygo = input.businessModels.includes('PAYGO_PROVIDER');
  const period = timeOfDayPeriod(input.hour ?? 12);
  const isEmptyStart =
    input.customerCount === 0 &&
    input.activePaygoCount === 0 &&
    input.outOfCreditCount === 0 &&
    input.awaitingDepositCount === 0 &&
    input.openSituationsCount === 0 &&
    !input.overduePaymentsCount &&
    input.openWorkCount === 0;

  if (isEmptyStart) {
    return {
      headline: isPaygo
        ? 'Your PAYGo workspace is ready. Create a plan, bring in your customers, or record your first deposit below.'
        : 'Your workspace is ready. Start with one action below and Ellie will track what needs attention as work comes in.',
      metrics: [
        { id: 'areas', label: 'Active areas', value: input.enabledCapabilityCount, tone: 'default' },
        { id: 'customers', label: 'Customers', value: 0, tone: 'default', href: '/workspace/capabilities/CUSTOMER_MANAGEMENT?add=1' },
      ],
      allClear: true,
      isEmptyStart: true,
    };
  }

  const formatList = (parts: string[]) => {
    if (parts.length <= 1) return parts[0] || '';
    if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  };

  const urgentParts: string[] = [];
  if (input.outOfCreditCount > 0 && (isPaygo || input.roleMode === 'FINANCE_COLLECTIONS' || input.roleMode === 'OWNER_OPERATOR' || input.roleMode === 'OPS_LEAD')) {
    urgentParts.push(`${input.outOfCreditCount} PAYGo account${input.outOfCreditCount === 1 ? ' is' : 's are'} out of credit`);
  }
  const unmatched = input.unmatchedPaymentsCount ?? 0;
  const overdue = input.overduePaymentsCount ?? 0;
  if (overdue > 0 && input.roleMode !== 'FIELD_TECH') {
    urgentParts.push(`${overdue} payment${overdue === 1 ? ' is' : 's are'} overdue`);
  }
  if (unmatched > 0 && input.roleMode !== 'FIELD_TECH') {
    urgentParts.push(`${unmatched} payment${unmatched === 1 ? ' needs' : 's need'} checking`);
  }
  if (input.awaitingDepositCount > 0 && input.roleMode !== 'FIELD_TECH') {
    urgentParts.push(`${input.awaitingDepositCount} ${input.awaitingDepositCount === 1 ? 'account is' : 'accounts are'} waiting for deposit`);
  }
  if (input.openSituationsCount > 0 && (input.roleMode === 'FIELD_TECH' || input.roleMode === 'OWNER_OPERATOR' || input.roleMode === 'OPS_LEAD')) {
    urgentParts.push(`${input.openSituationsCount} open alert${input.openSituationsCount === 1 ? '' : 's'}`);
  }
  if (input.openWorkCount > 0 && ['FIELD_TECH', 'OWNER_OPERATOR', 'OPS_LEAD'].includes(input.roleMode)) {
    urgentParts.push(`${input.openWorkCount} ${input.openWorkCount === 1 ? 'job is' : 'jobs are'} open`);
  }

  let headline = '';
  if (input.roleMode === 'FIELD_TECH') {
    headline = urgentParts.length
      ? `${formatList(urgentParts)} right now. Open your top job or log a field update.`
      : 'No urgent field alerts right now. Check Sites and equipment or log a visit.';
  } else if (input.roleMode === 'FINANCE_COLLECTIONS') {
    headline = urgentParts.length
      ? `${formatList(urgentParts)}. Record a mobile-money payment in one tap to keep kits running.`
      : 'No payments need chasing right now. Record new payments anytime below.';
  } else if (input.roleMode === 'VIEWER') {
    headline = urgentParts.length
      ? `${urgentParts.join(' · ')}. Read-only workspace view.`
      : 'All monitored accounts and work areas look steady right now.';
  } else {
    headline = urgentParts.length
      ? `${formatList(urgentParts)}.`
      : input.needsYouCount === null ? 'What needs you is listed below.'
      : input.needsYouCount ? `${input.needsYouCount} ${input.needsYouCount === 1 ? 'thing needs' : 'things need'} you. See the list below.`
      : `Everything looks caught up this ${period}. Ready for new customers, sales or site work.`;
  }

  const metrics: BriefMetric[] = [];
  if (input.roleMode === 'FIELD_TECH') {
    metrics.push(
      { id: 'work', label: input.openWorkCount === 1 ? 'Open job' : 'Open jobs', value: input.openWorkCount, tone: input.openWorkCount > 0 ? 'warning' : 'positive', href: '/workspace/capabilities/FIELD_SERVICE' },
      { id: 'alerts', label: input.openSituationsCount === 1 ? 'Alert' : 'Alerts', value: input.openSituationsCount, tone: input.openSituationsCount > 0 ? 'warning' : 'positive', href: '/workspace/capabilities/MONITORING' },
    );
    if (isPaygo || input.outOfCreditCount > 0) {
      metrics.push({ id: 'ooc', label: input.outOfCreditCount === 1 ? 'Kit locked' : 'Kits locked', value: input.outOfCreditCount, tone: input.outOfCreditCount > 0 ? 'warning' : 'default', href: '/workspace/capabilities/PAYGO?filter=OUT_OF_CREDIT' });
    }
  } else {
    if (isPaygo || input.activePaygoCount > 0 || input.outOfCreditCount > 0 || input.awaitingDepositCount > 0) {
      metrics.push(
        { id: 'ooc', label: 'Out of credit', value: input.outOfCreditCount, tone: input.outOfCreditCount > 0 ? 'warning' : 'positive', href: '/workspace/capabilities/PAYGO?filter=OUT_OF_CREDIT' },
        { id: 'deposit', label: 'Waiting deposit', value: input.awaitingDepositCount, tone: input.awaitingDepositCount > 0 ? 'default' : 'default', href: '/workspace/capabilities/PAYGO?filter=AWAITING_DEPOSIT' },
        { id: 'paying', label: input.activePaygoCount === 1 ? 'Active plan' : 'Active plans', value: input.activePaygoCount, tone: 'positive', href: '/workspace/capabilities/PAYGO?filter=ACTIVE' },
      );
    } else {
      metrics.push(
        { id: 'customers', label: input.customerCount === 1 ? 'Customer' : 'Customers', value: input.customerCount, tone: 'default', href: '/workspace/capabilities/CUSTOMER_MANAGEMENT' },
        { id: 'work', label: input.openWorkCount === 1 ? 'Open job' : 'Open jobs', value: input.openWorkCount, tone: input.openWorkCount > 0 ? 'warning' : 'default' },
      );
    }
    if (input.overduePaymentsCount !== undefined) metrics.push({
      id: 'overdue', label: 'Overdue', value: overdue, tone: overdue > 0 ? 'warning' : 'positive', href: '/workspace/capabilities/COLLECTIONS',
    });
    if (input.unmatchedPaymentsCount !== undefined) metrics.push({
      id: 'checks', label: 'To check', value: unmatched, tone: unmatched > 0 ? 'warning' : 'positive', href: '/workspace/capabilities/PAYMENT_RECONCILIATION',
    });
  }

  return {
    headline,
    metrics: metrics.slice(0, 4),
    allClear: urgentParts.length === 0,
    isEmptyStart: false,
  };
}

export function selectUniqueSituationalCues(
  signals: readonly SituationalSignal[],
  limit: number = 2,
): SituationalSignal[] {
  const rank = (kind: SituationalSignal['kind']) =>
    kind === 'OUT_OF_PLACE' ? 0 : kind === 'MISSING' ? 1 : kind === 'ATTENTION' ? 2 : 3;
  return [...signals]
    .filter(item => item.kind !== 'READY')
    .sort((a, b) => rank(a.kind) - rank(b.kind))
    .slice(0, Math.max(0, limit));
}

export function smartPromptsForModel(
  models: readonly string[],
  signals: readonly SituationalSignal[] = [],
): string[] {
  const validModels = normalizeBusinessModelKeys(models);
  const prompts: string[] = [
    'What needs my attention today?',
  ];
  if (signals.some(s => s.kind === 'OUT_OF_PLACE')) {
    prompts.push('What looks out of place across our records?');
  }
  if (validModels.includes('PAYGO_PROVIDER')) {
    prompts.push('Check locked PAYGo kits and pending payments');
  }
  if (validModels.includes('DISTRIBUTOR')) {
    prompts.push('Check low stock and open quotes');
  }
  if (validModels.includes('SOLAR_INSTALLER') || validModels.includes('OPERATIONS_AND_MAINTENANCE') || validModels.includes('MINI_GRID')) {
    prompts.push('Which sites or equipment need follow-up?');
  }
  if (prompts.length < 3) {
    prompts.push('How should I prioritize the rest of today?');
  }
  return prompts.slice(0, 3);
}
