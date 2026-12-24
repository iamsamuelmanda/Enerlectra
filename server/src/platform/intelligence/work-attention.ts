import type { SupabaseClient } from '@supabase/supabase-js';

// work_items has a separate lifecycle from actions and proposals.
export const ACTIVE_WORK_STATUSES = ['OPEN', 'ASSIGNED', 'IN_PROGRESS'] as const;
const activeStatuses = new Set<string>(ACTIVE_WORK_STATUSES);
export const isActiveWorkStatus = (status: string) => activeStatuses.has(status);

export async function countActiveWork(
  db: SupabaseClient,
  organizationId: string,
  scope: 'all' | 'independent',
  now = new Date().toISOString(),
) {
  const count = () => {
    // The count stays exact; fetch at most one ID so a DB timeout preserves
    // its structured error instead of becoming an opaque HEAD failure.
    const query = db.from('work_items').select('id', { count: 'exact' })
      .eq('organization_id', organizationId).in('status', ACTIVE_WORK_STATUSES).limit(1);
    return scope === 'independent' ? query.is('situation_id', null) : query;
  };
  const [open, unassigned, overdue] = await Promise.all([
    count(), count().is('assigned_actor_id', null), count().lt('due_at', now),
  ]);
  for (const result of [open, unassigned, overdue]) {
    if (result.error) throw result.error;
  }
  return {
    open: open.count ?? 0,
    unassigned: unassigned.count ?? 0,
    overdue: overdue.count ?? 0,
  };
}
