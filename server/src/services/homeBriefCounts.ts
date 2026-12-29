import type { SupabaseClient } from '@supabase/supabase-js';
import { ACTIVE_WORK_STATUSES } from '../platform/intelligence/work-attention.js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';

type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };

/**
 * The live numbers on Home. They count the work where it is kept: a case, visit, claim or alert is open until
 * its own work area closes it. A number the person may not see, or that failed to load, is left out, never sent as 0.
 */
export type HomeBriefCounts = Partial<Record<'outOfCreditCount' | 'awaitingDepositCount' | 'activePaygoCount' | 'unmatchedPaymentsCount'
  | 'overduePaymentsCount' | 'openSituationsCount' | 'openWorkCount' | 'customerCount' | 'enabledCapabilityCount', number>>;

const CLOSED_JOBS: ReadonlyArray<{ area: string; table: string; permission: string; closed: string[] }> = [
  { area: 'CUSTOMER_SUPPORT', table: 'customer_support_cases', permission: 'customer.read', closed: ['RESOLVED', 'CLOSED'] },
  { area: 'FIELD_SERVICE', table: 'field_service_orders', permission: 'site.read', closed: ['COMPLETED', 'FAILED', 'CANCELLED'] },
  { area: 'INSTALLATION', table: 'installation_orders', permission: 'site.read', closed: ['INSTALLED', 'CANCELLED'] },
  { area: 'COMMISSIONING', table: 'commissioning_runs', permission: 'site.read', closed: ['ACCEPTED'] },
  { area: 'WARRANTY', table: 'warranty_claims', permission: 'customer.read', closed: ['REJECTED', 'RESOLVED', 'CLOSED'] },
];

export async function loadHomeBriefCounts(db: SupabaseClient, t: Caller, extra: { openSituations?: number | null } = {}, now = new Date()): Promise<HomeBriefCounts> {
  const on = (area: string, permission: string) => t.operatingContext.capabilities.includes(area) && t.permissions.includes(permission);
  const count = async (table: string, narrow: (query: any) => any): Promise<number | null> => {
    try {
      const { count: total, error } = await narrow(db.from(table).select('id', { count: 'exact' }).eq('organization_id', t.organizationId)).limit(1);
      return error || typeof total !== 'number' ? null : total;
    } catch { return null; }
  };
  const not = (values: string[]) => '(' + values.join(',') + ')';
  const when = (allowed: boolean, table: string, narrow: (query: any) => any) => allowed ? count(table, narrow) : Promise.resolve(null);
  const paygo = on('PAYGO', 'paygo.read');
  const stamp = now.toISOString();
  const visitScope = fieldVisitAssigneeScope(t);
  // A technician's jobs are the visits given to them; everyone else sees all the open work they may read.
  const jobs = CLOSED_JOBS.filter(job => on(job.area, job.permission) && (!visitScope || job.area === 'FIELD_SERVICE'));
  const soon = new Date(now.getTime() + 14 * 86_400_000).toISOString();
  const [outOfCredit, awaiting, activePaygo, unmatched, overdue, alerts, customers, otherWork, ...jobCounts] = await Promise.all([
    when(paygo, 'paygo_accounts', q => q.eq('status', 'ACTIVE').lte('paid_until', stamp)),
    when(paygo, 'paygo_accounts', q => q.eq('status', 'AWAITING_DEPOSIT')),
    when(paygo, 'paygo_accounts', q => q.eq('status', 'ACTIVE')),
    when(on('PAYMENT_RECONCILIATION', 'payments.manage'), 'payment_reconciliation_cases', q => q.neq('status', 'RESOLVED')),
    when(on('COLLECTIONS', 'payments.manage'), 'collection_obligations', q => q.in('status', ['OPEN', 'PARTIALLY_PAID']).lt('due_at', stamp)),
    when(on('MONITORING', 'situation.read'), 'monitoring_alerts', q => q.not('status', 'in', not(['RESOLVED', 'IGNORED']))),
    when(t.permissions.includes('customer.read'), 'customers', q => q),
    // Work planned further ahead, like next quarter's maintenance, is not today's open work.
    when(t.permissions.includes('work.read') && !visitScope, 'work_items', q => q.in('status', ACTIVE_WORK_STATUSES).is('situation_id', null).or('due_at.is.null,due_at.lte.' + soon)),
    ...jobs.map(job => count(job.table, q => {
      const open = q.not('status', 'in', not(job.closed));
      return job.area === 'FIELD_SERVICE' && visitScope ? open.eq('assigned_to', visitScope) : open;
    })),
  ]);
  const add = (values: Array<number | null | undefined>) => {
    const known = values.filter((value): value is number => typeof value === 'number');
    return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
  };
  const result: Record<string, number | null> = {
    outOfCreditCount: outOfCredit, awaitingDepositCount: awaiting, activePaygoCount: activePaygo, unmatchedPaymentsCount: unmatched,
    overduePaymentsCount: overdue, openSituationsCount: add([alerts, extra.openSituations]),
    openWorkCount: add([...jobCounts, otherWork]), customerCount: customers,
    enabledCapabilityCount: t.operatingContext.capabilities.length,
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== null)) as HomeBriefCounts;
}
