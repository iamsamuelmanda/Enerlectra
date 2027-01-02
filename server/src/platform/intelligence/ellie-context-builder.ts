import type { TenantContext } from '../tenant/context.js';
import { isActiveWorkStatus } from './work-attention.js';
import { buildOrganizationalIntelligence } from './organizational-intelligence.js';
import { learnNativeHandoffs, recallNativeCorrections } from './native-handoff-learning.js';
import {isOverdue,scopeNativeEvidence,scopeNativeCoverage} from './native-operational-evidence.js';
import type {
  EllieContext,
  EllieEvidence,
  EllieRecommendation,
  EllieSituation,
  EllieWorkItem,
  EllieMemory,
  EllieOrganizationSnapshot,
  EllieOperationalDigest,
  EllieOverdueNow,
} from 'enerlectra-core/domain/intelligence/ellie-context.js';

type OperationalQueue = {
  workItems?: Array<{
    id: string; status: string; work_type?: string; title?: string; priority?: string;
    assigned_actor_id?: string | null; due_at?: string | null; created_at?: string | null; updated_at?: string | null;
    actions?: Array<{ id: string; action_type: string; consequence_class: string; status: string; requested_by_actor_id?: string | null; authorized_by_actor_id?: string | null; requested_at?: string | null; authorized_at?: string | null; started_at?: string | null; completed_at?: string | null; attempts?: Array<{ id: string; action_id: string; attempt_number: number; status: string; executor_type?: string | null; executor_actor_id?: string | null; started_at?: string | null; finished_at?: string | null; result_code?: string | null; result_summary?: string | null; error_code?: string | null; error_summary?: string | null }> }>;
  }>;
  situations?: Array<{
    id: string;
    status: string;
    title?: string;
    summary?: string;
    severity?: string;
    customer_id?: string | null;
    site_id?: string | null;
    asset_id?: string | null;
    opened_at?: string | null;
    updated_at?: string | null;
    workItems?: Array<{
      id: string;
      situation_id?: string | null;
      status: string;
      work_type?: string;
      title?: string;
      priority?: string;
      assigned_actor_id?: string | null;
      due_at?: string | null;
      created_at?: string | null;
      updated_at?: string | null;
      actions?: Array<{
        id: string;
        action_type: string;
        consequence_class: string;
        status: string;
        requested_by_actor_id?: string | null;
        authorized_by_actor_id?: string | null;
        requested_at?: string | null;
        authorized_at?: string | null;
        started_at?: string | null;
        completed_at?: string | null;
        attempts?: Array<{
          id: string;
          action_id: string;
          attempt_number: number;
          status: string;
          executor_type?: string | null;
          executor_actor_id?: string | null;
          started_at?: string | null;
          finished_at?: string | null;
          result_code?: string | null;
          result_summary?: string | null;
          error_code?: string | null;
          error_summary?: string | null;
        }>;
      }>;
    }>;
    recommendations?: Array<{
      id: string;
      situation_id?: string | null;
      status: string;
      recommendation_type?: string;
      summary?: string;
      rationale?: string;
      confidence?: number | null;
      created_at?: string | null;
      expires_at?: string | null;
    }>;
  }>;
};

const OVERDUE_LISTED = 15;
function overdueNow(nativeEvidence: readonly EllieEvidence[], work: readonly EllieWorkItem[]): EllieOverdueNow {
  const now = Date.now();
  const entry = (area: string, record: string, status: string, dueAt: string, id: string) =>
    ({ area, record, status, dueAt, daysOverdue: Math.floor((now - Date.parse(dueAt)) / 86_400_000), id });
  // Native evidence already alternates between work areas, so a busy area cannot fill the list by itself.
  const records = [
    ...nativeEvidence.filter(isOverdue).map(item => entry(
      String(item.metadata?.sourceKey).replaceAll('_', ' ').toLowerCase(), item.summary ?? '', String(item.metadata?.status), String(item.metadata?.dueAt), item.id)),
    ...work.filter(item => isActiveWorkStatus(item.status) && Date.parse(String(item.metadata?.dueAt ?? '')) < now).map(item => entry(
      'work', String(item.metadata?.title ?? ''), item.status, String(item.metadata?.dueAt), item.id)),
  ];
  return {
    today: new Date(now).toISOString().slice(0, 10),
    meaning: 'Records past their due date and not finished, by work area. Use this list when asked what is overdue or late, and name the record. '
      + 'overdueWorkItemCount in organizationSnapshot counts only the "work" area. Only sampled records are checked, so do not call this list complete.',
    records: records.slice(0, OVERDUE_LISTED),
    notListed: Math.max(0, records.length - OVERDUE_LISTED),
  };
}

export function buildCanonicalEllieContext(
  tenant: TenantContext,
  queue: OperationalQueue,
  memories: EllieMemory[] = [],
  organizationSnapshot?: EllieOrganizationSnapshot,
  operationalDigest?: EllieOperationalDigest,
): EllieContext {
  const situations: EllieSituation[] = [];
  const work: EllieWorkItem[] = [];
  const recommendations: EllieRecommendation[] = [];
  const evidence: EllieEvidence[] = [];

  const canReadCustomer = tenant.permissions.includes('customer.read');
  const canReadSite = tenant.permissions.includes('site.read');
  const canReadAsset = tenant.permissions.includes('asset.read');
  const canReadSituations = tenant.permissions.includes('situation.read');
  const canReadWork = tenant.permissions.includes('work.read');
  const canReadRecommendations = tenant.permissions.includes('recommendation.read');
  const visibleQueueSituations = canReadSituations ? (queue.situations ?? []) : [];
  const visibleResourceIds = new Set<string>();


  for (const situation of visibleQueueSituations) {
    const customerId = canReadCustomer ? situation.customer_id : undefined;
    const siteId = canReadSite ? situation.site_id : undefined;
    const assetId = canReadAsset ? situation.asset_id : undefined;
    for (const id of [customerId, siteId, assetId]) if (id) visibleResourceIds.add(String(id));
    situations.push({
      id: situation.id,
      status: situation.status,
      title: situation.title,
      severity: situation.severity,
      resourceId: assetId ?? siteId ?? customerId ?? undefined,
      metadata: {
        summary: situation.summary,
        ...(customerId ? { customerId } : {}),
        ...(siteId ? { siteId } : {}),
        ...(assetId ? { assetId } : {}),
        openedAt: situation.opened_at,
        updatedAt: situation.updated_at,
      },
    });

    for (const item of (canReadWork ? situation.workItems ?? [] : [])) {
      work.push({
        id: item.id,
        situationId: item.situation_id ?? situation.id,
        status: item.status,
        type: item.work_type,
        metadata: {
          title: item.title,
          priority: item.priority,
          assignedActorId: item.assigned_actor_id,
          dueAt: item.due_at,
          createdAt: item.created_at,
          updatedAt: item.updated_at,
          actions: (item.actions ?? []).map((action) => ({
            id: action.id,
            type: action.action_type,
            consequenceClass: action.consequence_class,
            status: action.status,
            requestedByActorId: action.requested_by_actor_id,
            authorizedByActorId: action.authorized_by_actor_id,
            requestedAt: action.requested_at,
            authorizedAt: action.authorized_at,
            startedAt: action.started_at,
            completedAt: action.completed_at,
            attempts: action.attempts ?? [],
          })),
        },
      });

      for (const action of item.actions ?? []) {
        for (const attempt of action.attempts ?? []) {
          evidence.push({
            id: attempt.id,
            type: 'ACTION_ATTEMPT_RESULT',
            summary: attempt.result_summary ?? attempt.error_summary ?? undefined,
            occurredAt: attempt.finished_at ?? attempt.started_at ?? undefined,
            metadata: {
              actionId: action.id,
              attemptNumber: attempt.attempt_number,
              status: attempt.status,
              executorType: attempt.executor_type,
              executorActorId: attempt.executor_actor_id,
              resultCode: attempt.result_code,
              errorCode: attempt.error_code,
            },
          });
        }
      }
    }

    for (const recommendation of (canReadRecommendations ? situation.recommendations ?? [] : [])) {
      recommendations.push({
        id: recommendation.id,
        situationId: recommendation.situation_id ?? situation.id,
        summary: recommendation.summary,
        rationale: recommendation.rationale,
        metadata: {
          status: recommendation.status,
          recommendationType: recommendation.recommendation_type,
          confidence: recommendation.confidence,
          createdAt: recommendation.created_at,
          expiresAt: recommendation.expires_at,
        },
      });
    }
  }

  const knownWorkIds = new Set(work.map((item) => item.id));
  for (const item of (canReadWork ? queue.workItems ?? [] : [])) {
    if (knownWorkIds.has(item.id)) continue;
    work.push({
      id: item.id,
      status: item.status,
      type: item.work_type,
      metadata: {
        title: item.title,
        priority: item.priority,
        assignedActorId: item.assigned_actor_id,
        dueAt: item.due_at,
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        actions: (item.actions ?? []).map((action) => ({
          id: action.id, type: action.action_type, consequenceClass: action.consequence_class,
          status: action.status, requestedByActorId: action.requested_by_actor_id,
          authorizedByActorId: action.authorized_by_actor_id, requestedAt: action.requested_at,
          authorizedAt: action.authorized_at, startedAt: action.started_at,
          completedAt: action.completed_at, attempts: action.attempts ?? [],
        })),
      },
    });
    for (const action of item.actions ?? []) {
      for (const attempt of action.attempts ?? []) {
        evidence.push({
          id: attempt.id, type: 'ACTION_ATTEMPT_RESULT',
          summary: attempt.result_summary ?? attempt.error_summary ?? undefined,
          occurredAt: attempt.finished_at ?? attempt.started_at ?? undefined,
          metadata: { actionId: action.id, attemptNumber: attempt.attempt_number, status: attempt.status,
            executorType: attempt.executor_type, executorActorId: attempt.executor_actor_id,
            resultCode: attempt.result_code, errorCode: attempt.error_code },
        });
      }
    }
  }

  const nativeEvidence=scopeNativeEvidence(operationalDigest?.nativeEvidence??[],tenant.organizationId,tenant.permissions,tenant.operatingContext.capabilities,tenant.actorId);
  const nativeCoverage=scopeNativeCoverage(operationalDigest?.nativeCoverage??[],nativeEvidence,tenant.permissions,tenant.operatingContext.capabilities);
  const digestEvidence = canReadWork ? (operationalDigest?.recentEvidence ?? []) : [];
  const knownEvidenceIds = new Set(evidence.map((item) => item.id));
  for (const item of [...digestEvidence,...nativeEvidence]) {
    if (!knownEvidenceIds.has(item.id)) evidence.push(item);
  }

  const visibleCustomers = canReadCustomer ? (operationalDigest?.customers ?? []) : [];
  const visibleSites = canReadSite ? (operationalDigest?.sites ?? []) : [];
  const visibleAssets = canReadAsset ? (operationalDigest?.assets ?? []) : [];
  for (const resource of [...visibleCustomers, ...visibleSites, ...visibleAssets]) {
    if (resource.id != null) visibleResourceIds.add(String(resource.id));
  }

  const visibleExceptions = canReadSituations ? (operationalDigest?.activeExceptions ?? []).map((item) => ({
    ...item,
    resourceId: item.resourceId && visibleResourceIds.has(String(item.resourceId)) ? item.resourceId : undefined,
    metadata: {
      ...(item.metadata ?? {}),
      ...(canReadCustomer ? {} : { customerId: undefined }),
      ...(canReadSite ? {} : { siteId: undefined }),
      ...(canReadAsset ? {} : { assetId: undefined }),
    },
  })) : [];
  const knownSituationIds = new Set(situations.map((item) => item.id));
  for (const item of visibleExceptions) {
    if (!knownSituationIds.has(item.id)) situations.push(item);
  }

  for(const item of nativeEvidence){for(const id of [item.resourceId,item.metadata?.customerId,item.metadata?.siteId,item.metadata?.assetId])if(typeof id==='string')visibleResourceIds.add(id);}

  const visibleMemories = memories.filter((memory) => {
    const refs = Array.isArray(memory.resourceRefs) ? memory.resourceRefs.map(String) : [];
    return refs.length === 0 || refs.every((id) => visibleResourceIds.has(id));
  });

  const visibleOperationalDigest: EllieOperationalDigest | undefined = operationalDigest ? {
    customers: visibleCustomers,
    sites: visibleSites,
    assets: visibleAssets,
    recentEvidence: digestEvidence,
    nativeEvidence,
    nativeCoverage,
    activeExceptions: visibleExceptions,
    operationalHistory: canReadWork ? (operationalDigest.operationalHistory ?? []) : [],
    availableResourceTypes: [
      ...(canReadCustomer ? ['CUSTOMER'] : []),
      ...(canReadSite ? ['SITE'] : []),
      ...(canReadAsset ? ['ASSET'] : []),
      ...(canReadSituations ? ['SITUATION'] : []),
      ...(canReadWork ? ['WORK', 'ACTION'] : []),
      ...(nativeEvidence.length?['NATIVE_OPERATION_STATE']:[]),
    ],
  } : undefined;

  return {
    overdueNow: overdueNow(nativeEvidence, work),
    actorId: tenant.actorId,
    organizationId: tenant.organizationId,
    permissions: [...tenant.permissions],
    operatingContext: tenant.operatingContext,
    capabilities: {
      enabled: [...tenant.operatingContext.capabilities],
      statuses: tenant.operatingContext.capabilityStatuses ?? {},
      configuration: tenant.operatingContext.capabilityConfiguration,
    },
    policies: tenant.operatingContext.policies,
    evidence,
    situations,
    recommendations,
    work,
    memories: visibleMemories,
    organizationSnapshot,
    handoffLearning: learnNativeHandoffs(nativeEvidence,tenant.organizationId,tenant.permissions),
    nativeCorrections: recallNativeCorrections(nativeEvidence,tenant.organizationId,tenant.permissions),
    operationalDigest: visibleOperationalDigest,
    organizationalIntelligence: buildOrganizationalIntelligence({ tenant, memories: visibleMemories, organizationSnapshot, operationalDigest: visibleOperationalDigest }),
    source: 'canonical',
  };
}
