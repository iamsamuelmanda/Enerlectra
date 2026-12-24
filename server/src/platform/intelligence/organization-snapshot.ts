import { countActiveWork } from './work-attention.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieOrganizationSnapshot } from 'enerlectra-core/domain/intelligence/ellie-context.js';

async function countRows(
  db: SupabaseClient,
  table: string,
  organizationId: string,
  extra?: (query: any) => any,
): Promise<number> {
  // A bounded GET retains the structured PostgREST error that HEAD discards.
  let query = db.from(table).select('id', { count: 'exact' }).eq('organization_id', organizationId).limit(1);
  if (extra) query = extra(query);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}

export async function loadOrganizationSnapshot(
  db: SupabaseClient,
  organizationId: string,
  permissions: readonly string[] = [],
): Promise<EllieOrganizationSnapshot> {
  const can = (permission: string) => permissions.includes(permission);
  const now = new Date().toISOString();
  const [
    customerCount,
    siteCount,
    assetCount,
    openSituationCount,
    activeWork,
    activeActionCount,
    unresolvedHighSeverityCount,
    oldestOpenSituation,
  ] = await Promise.all([
    can('customer.read') ? countRows(db, 'customers', organizationId) : null,
    can('site.read') ? countRows(db, 'sites', organizationId) : null,
    can('asset.read') ? countRows(db, 'assets', organizationId) : null,
    can('situation.read') ? countRows(db, 'situations', organizationId, (q) => q.in('status', ['OPEN', 'INVESTIGATING'])) : null,
    can('work.read') ? countActiveWork(db, organizationId, 'all', now) : null,
    can('work.read') ? countRows(db, 'actions', organizationId, (q) => q.in('status', ['PROPOSED', 'AUTHORIZED', 'EXECUTING'])) : null,
    can('situation.read') ? countRows(db, 'situations', organizationId, (q) => q.in('status', ['OPEN', 'INVESTIGATING']).in('severity', ['HIGH', 'CRITICAL'])) : null,
    can('situation.read')
      ? db.from('situations')
          .select('opened_at')
          .eq('organization_id', organizationId)
          .in('status', ['OPEN', 'INVESTIGATING'])
          .order('opened_at', { ascending: true })
          .limit(1)
          .maybeSingle()
          .then(({ data, error }) => {
            if (error) throw error;
            return data?.opened_at ?? null;
          })
      : null,
  ]);

  return {
    customerCount,
    siteCount,
    assetCount,
    openSituationCount,
    openWorkItemCount: activeWork?.open ?? null,
    activeActionCount,
    unresolvedHighSeverityCount,
    overdueWorkItemCount: activeWork?.overdue ?? null,
    unassignedWorkItemCount: activeWork?.unassigned ?? null,
    oldestOpenSituationAt: oldestOpenSituation,
  };
}
