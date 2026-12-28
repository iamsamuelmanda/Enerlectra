// Navigation preference only. No roles, tokens, email addresses, provider access or capability writes.
export const firstWorkJobs = {
  CUSTOMER_MANAGEMENT: {
    label: 'Bring in your customers',
    workArea: 'Customers',
    description: 'Type one in, or bring a list from a notebook photo, voice note, contacts or spreadsheet',
    requiredRead: 'customer.read',
    requiredWrite: 'customer.write',
    startHint: 'Bring customers in from your phone, a handwritten notebook photo, a voice note or a spreadsheet.',
  },
  PAYGO: {
    label: 'Open a pay-as-you-go account',
    workArea: 'Pay-as-you-go accounts',
    description: 'Set up a payment plan, register a buyer account and manage unlock tokens',
    requiredRead: 'paygo.read',
    requiredWrite: 'paygo.write',
    startHint: 'Create a PAYGo payment plan and register your first customer kit account.',
  },
  SALES: {
    label: 'Create a quote or invoice',
    workArea: 'Quotes and invoices',
    description: 'Price equipment or a solar installation and send an invoice',
    requiredRead: 'sales.read',
    requiredWrite: 'sales.write',
    startHint: 'Start a quote or invoice for a walk-in, trade or project customer.',
  },
  STOCK: {
    label: 'Add your equipment stock',
    workArea: 'Stock',
    description: 'Record panels, inverters, batteries or kits with quantities and serial numbers',
    requiredRead: 'stock.read',
    requiredWrite: 'stock.write',
    startHint: 'Add what you hold in your shop or warehouse so every sale or install updates stock.',
  },
  SITE_MANAGEMENT: {
    label: 'Register a customer site',
    workArea: 'Sites and equipment',
    description: 'Find the location on the map, drop a pin and link installed equipment',
    requiredRead: 'site.read',
    requiredWrite: 'site.write',
    startHint: 'Search any address or town, drop a map pin and register the installed equipment.',
  },
  MONITORING: {
    label: 'Check site monitoring alerts',
    workArea: 'Monitoring',
    description: 'Track inverter or grid alerts by site and route faults to technicians',
    requiredRead: 'situation.read',
    requiredWrite: 'work.execute',
    startHint: 'Review active monitoring conditions and assign site checks where needed.',
  },
  CONTRACT_MANAGEMENT: {
    label: 'Record a service or power contract',
    workArea: 'Contracts',
    description: 'Save client agreement obligations, billing cadence and renewal dates',
    requiredRead: 'customer.read',
    requiredWrite: 'work.execute',
    startHint: 'Keep SLA commitments, scheduled checks and renewal dates attached to each client.',
  },
  MAINTENANCE: {
    label: 'Schedule a maintenance plan',
    workArea: 'Maintenance',
    description: 'Plan recurring or one-off servicing at a customer location',
    requiredRead: 'site.read',
    requiredWrite: 'work.execute',
    startHint: 'Create a maintenance schedule so due site checks appear on time.',
  },
  CUSTOMER_SUPPORT: {
    label: 'Help a customer',
    workArea: 'Customer support',
    description: 'Write down what they need and what happens next',
    requiredRead: 'customer.read',
    requiredWrite: 'work.execute',
    startHint: 'Start with a customer request. You don’t need to invite anyone or connect an inbox.',
  },
  FIELD_SERVICE: {
    label: 'Book a service or repair job',
    workArea: 'Service & repair jobs',
    description: 'Send a technician to a site and record the completed work',
    requiredRead: 'site.read',
    requiredWrite: 'work.execute',
    startHint: 'Start with a service or repair job. You can handle it yourself or assign it to a teammate when needed.',
  },
  WARRANTY: {
    label: 'Log a warranty return or claim',
    workArea: 'Warranty',
    description: 'Check serial coverage and track a faulty inverter, battery or panel',
    requiredRead: 'asset.read',
    requiredWrite: 'work.execute',
    startHint: 'Record the faulty unit, customer and defect so bench or supplier replacement stays clear.',
  },
} as const;

export type FirstWorkJob = keyof typeof firstWorkJobs;
export type FirstWorkChoice = FirstWorkJob | '';
export type WorkspaceFirstWork = FirstWorkChoice | 'CHOOSE';

const signupKey = 'enerlectra.signupFirstWork.v1';
const workspaceKey = 'enerlectra.workspaceFirstWork.v1';
const maxAge = 2 * 60 * 60 * 1000;

type Preference = { job: FirstWorkJob | 'CHOOSE'; userId: string; organizationId?: string; expiresAt: number };
type Storage = Pick<StorageLike, 'getItem' | 'setItem' | 'removeItem'>;
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void; }

export function isFirstWorkJob(value: unknown): value is FirstWorkJob {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(firstWorkJobs, value);
}

function browserStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; }
}

export function firstWorkIntent(storage: Storage | null = browserStorage(), now: () => number = Date.now) {
  function read(key: string): Preference | null {
    try {
      const raw = storage?.getItem(key);
      if (!raw) return null;
      const item = JSON.parse(raw) as Partial<Preference>;
      if ((!isFirstWorkJob(item.job) && !(key === workspaceKey && item.job === 'CHOOSE')) || typeof item.userId !== 'string' || !item.userId ||
        typeof item.expiresAt !== 'number' || !Number.isFinite(item.expiresAt) || item.expiresAt <= now() || item.expiresAt > now() + maxAge) return null;
      return item as Preference;
    } catch { return null; }
  }
  function write(key: string, value: Preference) {
    try { storage?.setItem(key, JSON.stringify(value)); } catch { /* Setup can ask again when tab storage is unavailable. */ }
  }
  function clear(key: string) {
    try { storage?.removeItem(key); } catch { /* Storage is optional. */ }
  }
  return {
    rememberSignup(userId: string, job: FirstWorkChoice) {
      if (userId && isFirstWorkJob(job)) write(signupKey, { userId, job, expiresAt: now() + maxAge });
      else if (read(signupKey)?.userId === userId) clear(signupKey);
    },
    signupFor(userId: string): FirstWorkChoice {
      const item = read(signupKey);
      return item?.userId === userId && isFirstWorkJob(item.job) ? item.job : '';
    },
    clearSignup(userId: string) {
      if (read(signupKey)?.userId === userId) clear(signupKey);
    },
    startWorkspace(userId: string, organizationId: string, job: FirstWorkChoice) {
      if (userId && organizationId) write(workspaceKey, { userId, organizationId, job: job || 'CHOOSE', expiresAt: now() + maxAge });
      if (read(signupKey)?.userId === userId) clear(signupKey);
    },
    workspaceFor(userId: string, organizationId: string): WorkspaceFirstWork {
      const item = read(workspaceKey);
      return organizationId && item?.organizationId === organizationId && item.userId === userId ? item.job : '';
    },
    updateWorkspace(userId: string, organizationId: string, job: Exclude<WorkspaceFirstWork, ''>) {
      const item = read(workspaceKey);
      if (item?.userId === userId && item.organizationId === organizationId) write(workspaceKey, { ...item, job });
    },
    finishWorkspace(userId: string, organizationId: string) {
      const item = read(workspaceKey);
      if (item?.userId === userId && item.organizationId === organizationId) clear(workspaceKey);
    },
    clearAll() { clear(signupKey); clear(workspaceKey); },
  };
}

export function mayStartFirstWork(job: FirstWorkJob, permissions: readonly string[]) {
  const { requiredRead, requiredWrite } = firstWorkJobs[job];
  return permissions.includes(requiredRead) && permissions.includes(requiredWrite);
}

export const firstWorkHref = (job: FirstWorkJob) =>
  '/workspace/capabilities/' + job + (job === 'CUSTOMER_MANAGEMENT' ? '?view=import' : '');

export const firstWorkSettingsHref = (job: FirstWorkJob) =>
  '/workspace/settings/capabilities?focus=' + job + '&returnTo=' + encodeURIComponent(firstWorkHref(job));
