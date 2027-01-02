import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function zeroChanges(row: Record<string, unknown>, names: string[]): boolean {
  return names.every(name => row[name] === 0);
}
const ISSUE_MEASURES = new Set(['overdue_amount', 'out_of_credit', 'below_reorder', 'open_cases',
  'overdue_visits', 'overdue_maintenance', 'open_serious_alerts']);
export function quietPulse(value: unknown): boolean {
  const pulse = record(value);
  if (!pulse || !Array.isArray(pulse.measures) || !Array.isArray(pulse.worse) || pulse.worse.length) return false;
  // A zero situation count alone can miss overdue money, visits or equipment.
  // Unknown/malformed measures are not evidence that the business is quiet.
  return pulse.measures.every(item => {
    const measure = record(item);
    return !!measure && typeof measure.key === 'string' && typeof measure.current === 'number' &&
      Number.isFinite(measure.current) && ['NO_HISTORY','STEADY','BETTER'].includes(String(measure.status)) &&
      (!ISSUE_MEASURES.has(measure.key) || measure.current === 0);
  });
}

/**
 * Suppress only a proven routine incremental sync, never a general event or a
 * change in actionable work. The historical occurrence is authoritative for
 * the particular event; the live run may already have advanced. An initial
 * sync, recovery, incomplete sync, unknown predecessor, missing permission,
 * or disagreement all retain the existing model admission behavior.
 * The deterministic observation, findings, planning and learning still run.
 */
export async function isRoutineSync(input: {
  serviceDb: SupabaseClient; organizationId: string; permissions: Set<string> | null;
  triggeringEvent: unknown;
}): Promise<boolean> {
  if (!['organization.read', 'event.read', 'situation.read', 'work.read'].every(key => input.permissions?.has(key))) return false;
  const context = record(input.triggeringEvent);
  if (context?.status !== 'AVAILABLE' || context.sourceKind !== 'connected_provider_activity') return false;
  const event = record(context.event);
  const activity = record(context.sourceActivity);
  const connection = record(activity?.connection);
  const occurrence = record(activity?.occurrence);
  const current = record(activity?.record);
  const payload = record(occurrence?.payload);
  const eventPayload = record(event?.payload);
  if (!event || !activity || !connection || !occurrence || !current || !payload || !eventPayload ||
      occurrence.source_table !== 'integration_sync_runs' || typeof current.id !== 'string' ||
      typeof connection.id !== 'string' || connection.id !== occurrence.connection_id ||
      current.connection_id !== connection.id || occurrence.source_record_id !== current.id ||
      event.eventType !== occurrence.activity_type ||
      payload.syncRunId !== current.id || eventPayload.syncRunId !== current.id ||
      eventPayload.runKind !== payload.runKind || eventPayload.status !== payload.status ||
      payload.runKind !== 'INCREMENTAL' || current.run_kind !== 'INCREMENTAL' ||
      connection.status !== 'ACTIVE' || connection.sync_status !== 'HEALTHY' ||
      current.error_code !== null || current.retry_at !== null ||
      payload.errorCode !== null || payload.retryAt !== null ||
      eventPayload.errorCode !== null || eventPayload.retryAt !== null ||
      !zeroChanges(payload, ['recordsCreated', 'recordsUpdated', 'recordsConflicted']) ||
      !zeroChanges(eventPayload, ['recordsCreated', 'recordsUpdated', 'recordsConflicted']) ||
      !zeroChanges(current, ['records_created', 'records_updated', 'records_conflicted'])) return false;
  const start = occurrence.activity_type === 'INTEGRATION_SYNC_STARTED' && payload.status === 'RUNNING' &&
    ['RUNNING', 'SUCCEEDED'].includes(String(current.status));
  const success = occurrence.activity_type === 'INTEGRATION_SYNC_STATUS_CHANGED' && payload.status === 'SUCCEEDED' &&
    current.status === 'SUCCEEDED';
  if (!start && !success) return false;
  if (current.status === 'SUCCEEDED' && (typeof current.completed_at !== 'string' ||
      !Number.isFinite(Date.parse(current.completed_at)) || typeof current.started_at !== 'string' ||
      Date.parse(current.completed_at) < Date.parse(current.started_at))) return false;
  // Previous run must be completed successfully before this one starts.
  // Query the immediately preceding run using the tenant/connection index;
  // never infer recovery from just the current (possibly already green) row.
  if (typeof current.created_at !== 'string' || typeof current.started_at !== 'string' ||
      !Number.isFinite(Date.parse(current.created_at)) || !Number.isFinite(Date.parse(current.started_at))) return false;
  try {
    const { data, error } = await input.serviceDb.from('integration_sync_runs')
      .select('status,completed_at,error_code,retry_at')
      .eq('organization_id', input.organizationId)
      .eq('connection_id', connection.id)
      .lt('created_at', current.created_at)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return !error && data?.status === 'SUCCEEDED' && data.error_code === null && data.retry_at === null &&
      typeof data.completed_at === 'string' && Number.isFinite(Date.parse(data.completed_at)) &&
      Date.parse(data.completed_at) <= Date.parse(current.started_at);
  } catch {
    return false;
  }
}


// Keep only bounded in-process digests, never the model answer, customer data,
// prompts, or identifiers in a remote store. A restart merely causes one
// additional budget-gated assessment. This cache is an optimization, never
// an execution authority or a substitute for deterministic observation.
const REASSESS_MS = 30 * 60_000;
const MAX_RECENT_STATES = 512;
const recentlyAssessed = new Map<string, number>();
function stableJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJson);
  const row = record(value);
  return row ? Object.fromEntries(Object.keys(row).sort().map(key=>[key,stableJson(row[key])])) : value;
}
function omitSyncClock(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitSyncClock);
  const row = record(value);
  return row ? Object.fromEntries(Object.entries(row).filter(([key])=>key!=='lastSyncAt').map(([key,v])=>[key,omitSyncClock(v)])) : value;
}
function workState(value: unknown, observedAt: number) {
  const row = record(value);
  if (!row || typeof row.id !== 'string' || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) return null;
  const due = typeof row.due_at === 'string' ? Date.parse(row.due_at) : null;
  if (typeof row.due_at === 'string' && !Number.isFinite(due)) return null;
  return {...row, overdue:due !== null && due <= observedAt};
}

/** A proof of identical scoped operational state, not a reused AI response.
 * Unknown or truncated evidence does not receive a reusable fingerprint.
 * High/critical situations remain admitted even if unchanged.
 */
export function routineAssessmentKey(input: {
  organizationId:string; actorId:string; provider:string; model:string; permissions:Set<string>|null;
  observation:Record<string,unknown>;
}): string | null {
  if (!input.actorId || !input.provider || !input.model || !input.permissions?.has('recommendation.read')) return null;
  const o=input.observation, intel=record(o.organizationalIntelligence), pulse=record(o.businessPulse);
  const inventory=record(o.workspaceCapabilityInventory);
  const observedAt=typeof o.observedAt==='string' ? Date.parse(o.observedAt) : NaN;
  if (!Number.isFinite(observedAt) || !intel || !pulse || !Array.isArray(pulse.measures) || !Array.isArray(pulse.worse) ||
      !inventory || inventory.status!=='AVAILABLE' || inventory.connectionsVisible!==true ||
      !Array.isArray(o.situations) || !Array.isArray(o.independentWorkItems) ||
      o.situations.length>=50 || o.independentWorkItems.length>=50) return null;
  const openWork=o.independentWorkItems.filter(item=>!['COMPLETED','CANCELLED','VERIFIED'].includes(String(record(item)?.status)))
    .map(item=>workState(item,observedAt));
  const situations=o.situations.map(item=>{
    const row=record(item);
    if(!row || typeof row.id!=='string' || typeof row.updatedAt!=='string' || !Number.isFinite(Date.parse(row.updatedAt)) ||
       ['HIGH','CRITICAL'].includes(String(row.severity).toUpperCase()) || !Array.isArray(row.workItems) || row.workItems.length>=50) return null;
    const work=row.workItems.filter(item=>!['COMPLETED','CANCELLED','VERIFIED'].includes(String(record(item)?.status)))
      .map(item=>workState(item,observedAt));
    if(work.some(item=>item===null))return null;
    return {...row,workItems:work};
  });
  if(situations.some(item=>item===null)||openWork.some(item=>item===null))return null;
  const {generatedAt: _generatedAt,...intelligence}=intel;
  const {measuredAt: _measuredAt,...pulseState}=pulse;
  const state={organizationId:input.organizationId,actorId:input.actorId,provider:input.provider,model:input.model,
    permissions:[...input.permissions].sort(),situations,openWork,intelligence,pulseState,inventory:omitSyncClock(inventory)};
  // All values are from a durable JSON observation. Do not retain this JSON.
  return createHash('sha256').update(JSON.stringify(stableJson(state))).digest('hex');
}
export function hasRecentRoutineAssessment(key:string,now=Date.now()):boolean {
  const assessedAt=recentlyAssessed.get(key);
  return assessedAt!==undefined && now>=assessedAt && now-assessedAt<REASSESS_MS;
}
export function rememberRoutineAssessment(key:string,now=Date.now()):void {
  for(const [digest,assessedAt] of recentlyAssessed) if(now<assessedAt||now-assessedAt>=REASSESS_MS)recentlyAssessed.delete(digest);
  recentlyAssessed.delete(key);
  recentlyAssessed.set(key,now);
  while(recentlyAssessed.size>MAX_RECENT_STATES) {
    const first=recentlyAssessed.keys().next().value;
    if(first===undefined)break;
    recentlyAssessed.delete(first);
  }
}
export async function isRoutineQuietSync(input: {
  serviceDb: SupabaseClient; organizationId: string; permissions: Set<string> | null;
  triggeringEvent: unknown; businessPulse: unknown; findingCount: number; independentWorkCount: number;
}): Promise<boolean> {
  return input.findingCount===0 && input.independentWorkCount===0 && quietPulse(input.businessPulse) && await isRoutineSync(input);
}
