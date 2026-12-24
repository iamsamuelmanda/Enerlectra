import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieInitiativeCandidate } from './ellieInitiativeEngine.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const object = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const active = ['OPEN', 'ASSIGNED', 'IN_PROGRESS'];

// Only the worker's provenance-checked event can mark a candidate as observed.
// A similar title, matching customer, or a model suggestion is insufficient.
export function bindNativeWorkEvent(
  candidates: EllieInitiativeCandidate[], awareness: unknown,
): EllieInitiativeCandidate[] {
  const event = object(awareness);
  const work = object(event.sourceWorkItem);
  if (event.status !== 'AVAILABLE' || event.sourceKind !== 'native_workspace_activity' ||
      !isId(event.eventId) || !isId(work.id) || !active.includes(String(work.status))) return candidates;
  const eventId = event.eventId;
  const workId = work.id;
  const occurredAt = typeof event.occurredAt === 'string' && Number.isFinite(Date.parse(event.occurredAt)) ? event.occurredAt : null;
  return candidates.map(candidate => {
    const expectedRef = candidate.sourceKind === 'SITUATION' ? work.situation_id : work.situation_id === null ? workId : null;
    if (candidate.sourceRef !== expectedRef || !candidate.evidenceRefs.includes(workId)) return candidate;
    return {
      ...candidate,
      evidenceRefs: [...new Set([candidate.sourceRef, workId, eventId, ...candidate.evidenceRefs])].slice(0, 50),
      context: { ...candidate.context, nativeWorkEvent: { workId, eventId, occurredAt } },
    };
  });
}

type HomeActor = { organizationId: string; actorId: string; permissions: readonly string[] };
export const canReadNativeEventAttention = (tenant: HomeActor) =>
  ['recommendation.read', 'work.read', 'event.read'].every(permission => tenant.permissions.includes(permission));

export async function loadNativeEventAttention(db: SupabaseClient, tenant: HomeActor) {
  if (!canReadNativeEventAttention(tenant)) return [];
  const { data, error } = await db.from('ellie_initiatives')
    .select('id,source_kind,source_ref,context,last_detected_at')
    .eq('organization_id', tenant.organizationId)
    .in('status', ['OPEN', 'IN_PROGRESS'])
    .in('source_kind', tenant.permissions.includes('situation.read') ? ['SITUATION', 'WORK_ITEM'] : ['WORK_ITEM'])
    .not('last_detected_by_agent_run_id', 'is', null)
    .not('context->nativeWorkEvent', 'is', null)
    .order('priority_score', { ascending: false })
    .order('last_detected_at', { ascending: false }).limit(30);
  if (error) throw error;
  const candidates = (data ?? []).flatMap(row => {
    const marker = object(object(row.context).nativeWorkEvent);
    return isId(marker.workId) && isId(marker.eventId) ? [{ row, workId: marker.workId }] : [];
  });
  if (!candidates.length) return [];
  const workIds = [...new Set(candidates.map(item => item.workId))];
  const situationIds = [...new Set(candidates.flatMap(({ row }) => row.source_kind === 'SITUATION' && isId(row.source_ref) ? [row.source_ref] : []))];
  const [work, situations] = await Promise.all([
    db.from('work_items').select('id,situation_id,title,status,assigned_actor_id')
      .eq('organization_id', tenant.organizationId).in('id', workIds).in('status', active),
    situationIds.length && tenant.permissions.includes('situation.read')
      ? db.from('situations').select('id,title,status').eq('organization_id', tenant.organizationId)
        .in('id', situationIds).in('status', ['OPEN', 'INVESTIGATING'])
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (work.error || situations.error) throw work.error ?? situations.error;
  const byWork = new Map((work.data ?? []).map(row => [row.id, row]));
  const bySituation = new Map((situations.data ?? []).map(row => [row.id, row]));
  const seen = new Set<string>();
  return candidates.flatMap(({ row, workId }) => {
    const item = byWork.get(workId);
    if (!item || seen.has(workId)) return [];
    const mine = item.assigned_actor_id === tenant.actorId;
    const unassigned = item.assigned_actor_id === null;
    // Only the current work owner or someone who can route unassigned work.
    if (!mine && !(unassigned && tenant.permissions.includes('work.assign'))) return [];
    const linked = row.source_kind === 'SITUATION';
    const situation = linked ? bySituation.get(row.source_ref) : null;
    if (linked ? !situation || item.situation_id !== situation.id : item.situation_id !== null || row.source_ref !== workId) return [];
    seen.add(workId);
    return [{
      id: row.id,
      workId,
      title: situation?.title || item.title,
      href: '/workspace/work/' + encodeURIComponent(workId),
      reason: mine ? 'Assigned to you' : 'Needs an owner',
      nextStep: mine ? 'Open the record and check the latest evidence before acting.' : 'Open the record to review and route it.',
      detectedAt: row.last_detected_at,
    }];
  }).slice(0, 3);
}
