import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieKnowledgeType } from 'enerlectra-core/domain/intelligence/ellie-context.js';

export type EllieMemory = {
  id: string;
  memoryType: string;
  knowledgeType: EllieKnowledgeType;
  scopeKey: string;
  statement: string;
  evidenceRefs: unknown[];
  resourceRefs: unknown[];
  confidence: number;
  evidenceStrength: number;
  occurrenceCount: number;
  contradictionCount: number;
  lastConfirmedAt: string;
  lastCounterEvidenceAt?: string;
  validFrom?: string;
  validUntil?: string;
  status?: string;
};

const KNOWLEDGE_WEIGHT: Record<EllieKnowledgeType, number> = {
  FACT: 1.15,
  PROCEDURE: 1.1,
  POLICY: 1.2,
  PATTERN: 1.15,
  PREFERENCE: 1,
  OUTCOME: 0.85,
};

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function normalizeTokens(queryText: string) {
  return [...new Set(
    queryText.toLowerCase().split(/[^a-z0-9_]+/).filter((token) => token.length >= 3),
  )];
}

export type EllieMemoryRetrievalOptions = {
  limit?: number;
  resourceIds?: string[];
  knowledgeTypes?: EllieKnowledgeType[];
  contextualOperationalRecall?: boolean;
};

const OPERATIONAL_STOP_WORDS = new Set([
  'agent', 'canonical', 'changed', 'created', 'deleted', 'event', 'history',
  'item', 'native', 'open', 'operational', 'record', 'recorded', 'reported',
  'source', 'state', 'status', 'updated', 'work', 'workspace',
]);
export function normalizeMonitoringRecallTerms(code: unknown): string {
  if (typeof code !== 'string') return '';
  return normalizeTokens(code.slice(0, 120).replaceAll('_', ' '))
    .filter(token => token.length <= 24 && !OPERATIONAL_STOP_WORDS.has(token)).slice(0, 4).join(' ');
}

const RESOURCE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

/**
 * Consume only the canonical context already reloaded and provenance-checked by
 * the worker. Do not search raw run input, provider text, or access-restricted
 * records, and never infer resource access from the presence of an ID.
 */
export function buildOperationalMemoryContext(
  triggeringEvent: unknown,
  permissions: ReadonlySet<string>,
): { query: string; resourceIds: string[] } | null {
  if (!permissions.has('event.read') || !permissions.has('recommendation.read')) return null;
  const context = record(triggeringEvent);
  if (context.status !== 'AVAILABLE') return null;
  const event = record(context.event);
  const workItem = permissions.has('work.read') ? record(context.sourceWorkItem) : {};
  const hasMonitoringCategory = context.sourceKind === 'native_workspace_activity' &&
    permissions.has('work.read') && permissions.has('situation.read') &&
    typeof context.monitoringRecallCode === 'string';
  const categories = hasMonitoringCategory
    ? ['MONITORING', ...normalizeMonitoringRecallTerms(context.monitoringRecallCode).split(' '), workItem.work_type, event.eventType]
    : [workItem.work_type, event.eventType];
  const tokens = [...new Set(categories.flatMap(value =>
    typeof value === 'string' && /^[a-z][a-z0-9_]{1,95}$/i.test(value)
      ? normalizeTokens(value.replaceAll('_', ' ')) : [],
  ))].filter(token => !OPERATIONAL_STOP_WORDS.has(token))
    .slice(0, 6);
  if (!tokens.length) return null;

  const resourceIds = new Set<string>();
  for (const [permission, eventKey, workKey] of [
    ['customer.read', 'customerId', 'customer_id'],
    ['site.read', 'siteId', 'site_id'],
    ['asset.read', 'assetId', 'asset_id'],
  ] as const) {
    if (!permissions.has(permission)) continue;
    const ids = [event[eventKey], workItem[workKey]].filter(
      (id): id is string => typeof id === 'string' && RESOURCE_UUID.test(id),
    );
    // A conflicting link is not permission to load either resource's history.
    if (new Set(ids).size === 1) resourceIds.add(ids[0]);
  }
  return { query: tokens.join(' '), resourceIds: [...resourceIds] };
}

export function isVerifiedOutcomeForOperationalRecall(memory: {
  knowledge_type?: string | null;
  source?: string | null;
  evidence_refs?: unknown;
  resource_refs?: unknown;
  contradiction_count?: number | null;
}): boolean {
  if (!memory.knowledge_type || !Object.hasOwn(KNOWLEDGE_WEIGHT, memory.knowledge_type)) return false;
  if (memory.knowledge_type !== 'OUTCOME') return true;
  // Historical receipt-derived outcomes often have no resource scope. Never
  // recycle one across cases until canonical evidence binds it to the resource.
  return memory.source === 'INDEPENDENT_AGENT_RECEIPT_VERIFICATION' &&
    Array.isArray(memory.resource_refs) && memory.resource_refs.length > 0 &&
    Array.isArray(memory.evidence_refs) && memory.evidence_refs.length >= 2 &&
    memory.contradiction_count === 0;
}

export function isEllieMemoryEligibleForRetrieval(
  memory: {
    status?: string | null;
    superseded_by?: string | null;
    valid_from?: string | null;
    valid_until?: string | null;
    resource_refs?: unknown[] | null;
  },
  now = Date.now(),
  resourceIds: readonly string[] = [],
): boolean {
  if (memory.status !== 'ACTIVE' || memory.superseded_by) return false;

  const validFrom = memory.valid_from ? new Date(memory.valid_from).getTime() : 0;
  const validUntil = memory.valid_until
    ? new Date(memory.valid_until).getTime()
    : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(validFrom) && validFrom !== 0) return false;
  if (Number.isNaN(validUntil) || validFrom > now || validUntil < now) return false;

  if (memory.resource_refs != null && !Array.isArray(memory.resource_refs)) return false;
  const resourceRefs = Array.isArray(memory.resource_refs)
    ? memory.resource_refs.map(String)
    : [];
  // Organization-wide knowledge is always eligible. Every resource reference on a
  // scoped memory must be present in the caller's authorized context.
  if (!resourceRefs.length) return true;
  if (!resourceIds.length) return false;
  return resourceRefs.every((id) => resourceIds.includes(id));
}

export function scoreEllieMemory(memory: { scopeKey: string; statement: string; knowledgeType: EllieKnowledgeType; resourceRefs: unknown[]; evidenceRefs: unknown[]; confidence: number; evidenceStrength: number; contradictionCount: number; lastConfirmedAt: string }, queryText: string, now = Date.now(), resourceIds: readonly string[] = []): number {
  const tokens = normalizeTokens(queryText);
  const haystack = [memory.scopeKey, memory.statement].join(' ').toLowerCase();
  const lexicalOverlap = tokens.length ? tokens.filter((token) => haystack.includes(token)).length / tokens.length : 0;
  const resourceSet = new Set(resourceIds);
  const resourceOverlap = resourceSet.size && memory.resourceRefs.length ? memory.resourceRefs.map(String).filter((id) => resourceSet.has(id)).length / Math.max(1, memory.resourceRefs.length) : 0;
  const evidenceScore = Math.min(1, memory.evidenceRefs.length / 3);
  const contradictionPenalty = Math.min(0.5, memory.contradictionCount * 0.08);
  const recencyDays = Math.max(0, (now - new Date(memory.lastConfirmedAt).getTime()) / 86400000);
  const recencyScore = Math.max(0, 1 - recencyDays / 180);
  const decayFactor = Math.pow(0.5, recencyDays / 365);
  const effectiveConfidence = memory.confidence * decayFactor;
  return lexicalOverlap * 3 + resourceOverlap * 3 + memory.evidenceStrength * 2 + evidenceScore + effectiveConfidence * 2 + recencyScore + (KNOWLEDGE_WEIGHT[memory.knowledgeType] ?? 0.8) - contradictionPenalty;
}

export async function loadTenantEllieMemories(
  db: SupabaseClient,
  organizationId: string,
  queryText: string,
  options: EllieMemoryRetrievalOptions = {},
): Promise<EllieMemory[]> {
  const limit = options.limit ?? 8;
  const resourceIds = [...new Set((options.resourceIds ?? []).filter(Boolean))];
  const knowledgeTypes = [...new Set(options.knowledgeTypes ?? [])];
  const tokens = normalizeTokens(queryText);
  if (options.contextualOperationalRecall && !tokens.length) return [];
  const now = Date.now();
  const scoped = options.contextualOperationalRecall === true;
  const pageSize = scoped ? Math.min(120, Math.max(50, limit * 10)) : Math.max(50, limit * 10);
  // Standard chat keeps one query. Background reads deterministic, bounded
  // pages if newer text matches were rejected for scope or evidence.
  const pageLimit = scoped ? 5 : 1;
  const eligible: any[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < pageLimit; page++) {
    let query = db.from('intelligence_memories')
      .select(
        'id,memory_type,knowledge_type,scope_key,statement,evidence_refs,resource_refs,confidence,evidence_strength,occurrence_count,contradiction_count,last_confirmed_at,last_counter_evidence_at,valid_from,valid_until,status,superseded_by,source',
      )
      .eq('organization_id', organizationId)
      .eq('status', 'ACTIVE')
      .order('last_confirmed_at', { ascending: false });
    if (knowledgeTypes.length) query = query.in('knowledge_type', knowledgeTypes);
    if (tokens.length) {
      query = scoped
        ? query.textSearch('search_document', tokens.slice(0, 6).join(' OR '), { type: 'websearch', config: 'simple' })
        : query.textSearch('search_document', tokens.join(' & '), { type: 'plain', config: 'simple' });
    }
    const { data, error } = await (scoped
      ? query.order('id', { ascending: true }).range(page * pageSize, (page + 1) * pageSize - 1)
      : query.limit(pageSize));
    if (error) throw error;
    const rows = data ?? [];
    for (const memory of rows) {
      if (!isEllieMemoryEligibleForRetrieval(memory, now, resourceIds) ||
          (scoped && !isVerifiedOutcomeForOperationalRecall(memory)) || seen.has(memory.id)) continue;
      seen.add(memory.id);
      eligible.push(memory);
    }
    if (!scoped || rows.length < pageSize || eligible.length >= limit * 2) break;
  }

  return eligible
    .map((memory: any) => {
      const haystack = [memory.scope_key, memory.statement].join(' ').toLowerCase();
      const lexicalOverlap = tokens.length
        ? tokens.filter((token) => haystack.includes(token)).length / tokens.length
        : 0;
      const contradictionPenalty = Math.min(0.5, Number(memory.contradiction_count || 0) * 0.08);
      const recencyDays = Math.max(
        0,
        (now - new Date(memory.last_confirmed_at).getTime()) / 86_400_000,
      );
      const recencyScore = Math.max(0, 1 - recencyDays / 180);
      const decayFactor = Math.pow(0.5, recencyDays / 365);
      const effectiveConfidence = Number(memory.confidence || 0) * decayFactor;
      const resourceRefs = Array.isArray(memory.resource_refs) ? memory.resource_refs : [];
      const evidenceRefs = Array.isArray(memory.evidence_refs) ? memory.evidence_refs : [];
      const resourceOverlap = resourceIds.length && resourceRefs.length
        ? resourceRefs.map(String).filter((id: string) => resourceIds.includes(id)).length / resourceRefs.length
        : 0;
      const evidenceScore = Math.min(1, evidenceRefs.length / 3);
      const score =
        lexicalOverlap * 3 + resourceOverlap * 3 + evidenceScore +
        Number(memory.evidence_strength || 0) * 2 +
        effectiveConfidence * 2 +
        recencyScore +
        (KNOWLEDGE_WEIGHT[memory.knowledge_type as EllieKnowledgeType] ?? 0.8) -
        contradictionPenalty;

      return {
        id: memory.id,
        memoryType: memory.memory_type,
        knowledgeType: (memory.knowledge_type ?? 'OUTCOME') as EllieKnowledgeType,
        scopeKey: memory.scope_key,
        statement: memory.statement,
        evidenceRefs: Array.isArray(memory.evidence_refs) ? memory.evidence_refs : [],
        resourceRefs: Array.isArray(memory.resource_refs) ? memory.resource_refs : [],
        confidence: Number(memory.confidence),
        evidenceStrength: Number(memory.evidence_strength ?? 0.5),
        occurrenceCount: Number(memory.occurrence_count),
        contradictionCount: Number(memory.contradiction_count ?? 0),
        lastConfirmedAt: memory.last_confirmed_at,
        lastCounterEvidenceAt: memory.last_counter_evidence_at ?? undefined,
        validFrom: memory.valid_from ?? undefined,
        validUntil: memory.valid_until ?? undefined,
        status: memory.status ?? 'ACTIVE',
        score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _score, ...memory }) => memory);
}

