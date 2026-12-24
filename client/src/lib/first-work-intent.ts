// Navigation preference only. No roles, tokens, email addresses, provider access or capability writes.
export const firstWorkJobs = {
  CUSTOMER_MANAGEMENT: { label: 'Add your customers', workArea: 'Customers', description: 'From a spreadsheet you already have', requiredRead: 'customer.read', requiredWrite: 'customer.write', startHint: 'Start from a CSV you already have. You can review matching customers before saving anything.' },
  CUSTOMER_SUPPORT: { label: 'Help a customer', workArea: 'Customer support', description: 'Write down what they need and what happens next', requiredRead: 'customer.read', requiredWrite: 'work.execute', startHint: 'Start with a customer request. You don’t need to invite anyone or connect an inbox.' },
  FIELD_SERVICE: { label: 'Book a site visit', workArea: 'Site visits', description: 'Send someone to a site and record what they find', requiredRead: 'site.read', requiredWrite: 'work.execute', startHint: 'Start with a site visit. You can handle it yourself or assign it to a teammate when needed.' },
} as const;
export type FirstWorkJob = keyof typeof firstWorkJobs;
export type FirstWorkChoice = FirstWorkJob | '';
export type WorkspaceFirstWork = FirstWorkChoice | 'CHOOSE';

const signupKey = 'enerlectra.signupFirstWork.v1';
const workspaceKey = 'enerlectra.workspaceFirstWork.v1';
const maxAge = 2 * 60 * 60 * 1000;

type Preference = { job: FirstWorkJob | 'CHOOSE'; userId: string; organizationId?: string; expiresAt: number };
type Storage = Pick<StorageLike, 'getItem'|'setItem'|'removeItem'>;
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
        typeof item.expiresAt !== 'number' || !Number.isFinite(item.expiresAt) || item.expiresAt <= now() || item.expiresAt > now()+maxAge) return null;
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
      if (userId && isFirstWorkJob(job)) write(signupKey, { userId, job, expiresAt: now()+maxAge });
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
      if (userId && organizationId) write(workspaceKey, { userId, organizationId, job: job || 'CHOOSE', expiresAt: now()+maxAge });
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

export const firstWorkHref = (job: FirstWorkJob) => '/workspace/capabilities/' + job + (job === 'CUSTOMER_MANAGEMENT' ? '?view=import' : '');
export const firstWorkSettingsHref = (job: FirstWorkJob) => '/workspace/settings/capabilities?focus=' + job + '&returnTo=' + encodeURIComponent(firstWorkHref(job));
