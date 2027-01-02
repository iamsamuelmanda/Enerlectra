import type { SupabaseClient } from '@supabase/supabase-js';
import { linkedRepairs } from './repairHandoffs.js';
import { monitoringAlertNextStep, MONITORING_NEXT_STEPS } from './monitoringAlertGuidance.js';

type Reader = { organizationId: string; actorId: string; permissions: readonly string[] };

/** The alerts given to this person and, for someone who hands out work, the ones nobody has yet. */
export async function loadMonitoringAttention(db: SupabaseClient, t: Reader) {
  const alerts = () => db.from('monitoring_alerts').select('id,title,status,severity,observed_at,caseId:details->>caseId,warrantyClaimId:details->>warrantyClaimId')
    .eq('organization_id', t.organizationId).in('status', Object.keys(MONITORING_NEXT_STEPS))
    .order('observed_at', { ascending: false }).order('id').limit(6);
  const canRoute = t.permissions.includes('work.assign') && t.permissions.includes('work.execute');
  const [mine, routing] = await Promise.all([
    alerts().eq('owner_id', t.actorId),
    canRoute ? alerts().is('owner_id', null) : Promise.resolve({ data: [], error: null }),
  ]);
  if (mine.error || routing.error) throw mine.error ?? routing.error;
  const { finished: repaired, visitFailed } = await linkedRepairs(db, t.organizationId, [...(mine.data ?? []), ...(routing.data ?? [])]);
  const project = (rows: NonNullable<typeof mine.data>, queue: boolean) => rows.slice(0, 5).map(row => ({
    id: row.id, title: row.title, status: row.status, severity: row.severity, observedAt: row.observed_at,
    nextStep: monitoringAlertNextStep(row.status, queue ? null : t.actorId, t.permissions, t.actorId, repaired.has(row.id), Boolean(row.caseId), visitFailed.has(row.id)),
    href: '/workspace/capabilities/MONITORING?recordId=' + encodeURIComponent(row.id),
  }));
  return { organizationId: t.organizationId, items: project(mine.data ?? [], false), more: (mine.data ?? []).length > 5,
    ...(canRoute ? { routing: { items: project(routing.data ?? [], true), more: (routing.data ?? []).length > 5 } } : {}) };
}
