import { loadHomeBriefCounts } from '../services/homeBriefCounts.js';
import {canReadProjectFunding,fundingIntent,fundingSummary,readProjectFundingEvidence} from '../services/projectFundingEvidence.js';
import { readCuratedMarketReviews } from '../platform/intelligence/market-source-review.js';
import { tenantEllieInferenceEnv } from '../services/ellieModelSetting.js';
import { OrganizationReadError, readOrganizationData } from '../platform/intelligence/organization-read-recovery.js';
import { countActiveWork, isActiveWorkStatus } from '../platform/intelligence/work-attention.js';
import { attachConversationSources, citeMentionedMonitoringAlerts, workspaceRecordSource } from '../platform/intelligence/conversation-sources.js';
import { conversationRecordLookup, recordLookupReference, recordLookupReply, scopeRecordLookup } from '../platform/intelligence/conversation-record-lookup.js';
import { formReply, formRequest } from '../services/ellieFormRequests.js';
import { visitAnswer, visitReply, visitRequest, type VisitAsk, type VisitReply } from '../services/ellieVisitBooking.js';
import { moneyReply, moneyRequest } from '../services/ellieMoneyAnswers.js';
import { loadWholeBusiness, wholeReply, wholeRequest } from '../services/ellieWholeBusiness.js';
import { businessAnswer, businessQuestion } from '../services/ellieBusinessAnswers.js';
import { toolReply, toolRequest, withGaps } from '../services/ellieTools.js';
import { replyDraft, replyReply, replyRequest } from '../services/ellieReplies.js';
import { changesReply, changesRequest, homeChanges } from '../services/ellieChanges.js';
import { attentionReply, isAttentionQuestion } from '../services/ellieAttention.js';
import { searchWorkspaceRecords } from '../services/workspaceRecordSearch.js';
import { canReadNativeEventAttention, loadNativeEventAttention } from '../services/ellieNativeEventAttention.js';
import crypto from 'node:crypto';
import { Router } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { askEllieStructured } from 'enerlectra-core/ai/ellie.js';
import type { EllieOperationalDigest } from 'enerlectra-core/domain/intelligence/ellie-context.js';
import { createTenantContextResolver, TenantContextError } from '../platform/tenant/resolver.js';
import { buildCanonicalEllieContext } from '../platform/intelligence/ellie-context-builder.js';
import { loadOrganizationSnapshot } from '../platform/intelligence/organization-snapshot.js';
import {loadNativeOperationalEvidence} from '../platform/intelligence/native-operational-evidence.js';
import { loadTenantEllieMemories } from '../platform/intelligence/ellie-learning.js';
import { projectConnectedProviderEvidence, projectCommunicationMessageEvidence } from '../services/connectedProviderEvidence.js';
import { loadConversationToolGuidance } from '../services/capabilityProviderRecommendations.js';
import { discoverWorkspaceCapabilityRegistry, providerAuthorizationMissing, type WorkspaceConnectionProjection } from '../services/workspaceCapabilityDiscovery.js';
import {reviewedNativeOperationsEnabled} from '../services/nativeOperationRollout.js';
import {startEllieNativeRequest,readEllieNativeRequest,EllieNativeRequestError} from '../services/ellieNativeRequests.js';
import {CapabilityInvocationError} from '../services/capabilityInvocationRegistry.js';
import { ellieProviderErrorResponse } from '../services/ellieProviderErrors.js';
import {createRequestScopedSupabaseClient} from '../platform/supabase/request-client.js';
import { loadEllieConnectedAppTools } from './connectedApps.js';
import { loadEllieToolContext } from '../services/ellieToolContext.js';
import {createConversationActionProposalWriter,createEllieConversationOperationRegistry,
 readConversationActionReferences,canProposeOperation,type EllieConversationActionProposal} from '../services/ellieConversationOperations.js';
// Ellie's platform model choice (migration 248); empty means the environment decides.
const ellieInferenceOptions = async (db: SupabaseClient, organizationId:string) => ({env:await tenantEllieInferenceEnv(db,organizationId)});

function bearer(req: any): string {
  const value = req.headers.authorization;
  return typeof value === 'string' && value.startsWith('Bearer ') ? value.slice(7).trim() : '';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function loadQueue(
  db: SupabaseClient,
  organizationId: string,
  permissions: readonly string[],
) {
  const canReadSituations = permissions.includes('situation.read');
  const canReadWork = permissions.includes('work.read');
  const canReadRecommendations = permissions.includes('recommendation.read');
  const canReadCustomers = permissions.includes('customer.read');
  const canReadSites = permissions.includes('site.read');
  const canReadAssets = permissions.includes('asset.read');

  const { data: situations, error } = canReadSituations
    ? await db.from('situations')
        .select('id,organization_id,situation_type,status,severity,title,summary,customer_id,site_id,asset_id,opened_at,resolved_at,updated_at')
        .eq('organization_id', organizationId)
        .in('status', ['OPEN', 'INVESTIGATING'])
        .order('opened_at', { ascending: false })
        .limit(50)
    : { data: [], error: null };
  if (error) throw error;

  const ids = (situations ?? []).map((s: any) => s.id);
  const [{ data: work, error: workError }, { data: recommendations, error: recError }] = await Promise.all([
    canReadWork
      ? db.from('work_items')
          .select('id,situation_id,work_type,status,priority,title,assigned_actor_id,due_at,created_at,updated_at')
          .eq('organization_id', organizationId).order('updated_at', { ascending: false }).limit(200)
      : Promise.resolve({ data: [], error: null }),
    canReadRecommendations
      ? db.from('recommendations')
          .select('id,situation_id,status,recommendation_type,summary,rationale,confidence,created_at,expires_at')
          .eq('organization_id', organizationId).in('situation_id', ids)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (workError) throw workError;
  if (recError) throw recError;

  const workIds = (work ?? []).map((item: any) => item.id);
  const { data: actions, error: actionsError } = canReadWork && workIds.length
    ? await db.from('actions')
        .select('id,work_item_id,action_type,consequence_class,status,requested_by_actor_id,authorized_by_actor_id,requested_at,authorized_at,started_at,completed_at,created_at,updated_at')
        .eq('organization_id', organizationId).in('work_item_id', workIds)
    : { data: [], error: null };
  if (actionsError) throw actionsError;

  const actionIds = (actions ?? []).map((a: any) => a.id);
  const { data: attempts, error: attemptsError } = canReadWork && actionIds.length
    ? await db.from('action_attempts')
        .select('id,action_id,attempt_number,status,executor_type,executor_actor_id,started_at,finished_at,result_code,result_summary,error_code,error_summary')
        .eq('organization_id', organizationId).in('action_id', actionIds)
    : { data: [], error: null };
  if (attemptsError) throw attemptsError;

  return {
    workItems: (work ?? []).filter((w: any) => !w.situation_id).map((w: any) => ({
      ...w,
      actions: (actions ?? []).filter((a: any) => a.work_item_id === w.id).map((a: any) => ({
        ...a,
        attempts: (attempts ?? []).filter((attempt: any) => attempt.action_id === a.id),
      })),
    })),
    situations: (situations ?? []).map((s: any) => ({
      ...s,
      customer_id: canReadCustomers ? s.customer_id : null,
      site_id: canReadSites ? s.site_id : null,
      asset_id: canReadAssets ? s.asset_id : null,
      workItems: (work ?? []).filter((w: any) => w.situation_id === s.id).map((w: any) => ({
        ...w,
        actions: (actions ?? []).filter((a: any) => a.work_item_id === w.id).map((a: any) => ({
          ...a,
          attempts: (attempts ?? []).filter((attempt: any) => attempt.action_id === a.id),
        })),
      })),
      recommendations: (recommendations ?? []).filter((r: any) => r.situation_id === s.id),
    })),
  };
}

// The latest authorized connected records feed Ellie’s cross-provider context.
// Spreadsheet cells and calendar events are read live, for the question asked (ellieToolContext).
export function readEllieConnectedSourceRecords(db: SupabaseClient, organizationId: string, connectionIds: string[]) {
  return db.from('integration_source_records')
    .select('id,connection_id,resource_key,external_record_id,entity_type,source_uri,current_normalized,last_seen_at')
    .eq('organization_id', organizationId)
    .in('connection_id', connectionIds)
    // Exclude privately scoped, per-run rows before choosing the newest 100.
    .neq('resource_key','google_sheets')
    .order('last_seen_at', { ascending: false })
    .limit(100);
}

async function loadOperationalDigest(
  db: SupabaseClient,
  organizationId: string,
  permissions: readonly string[],
  enabledCapabilities: readonly string[] = [],
  actorId?: string,
  onConnectionLookupUnavailable?: () => void,
): Promise<EllieOperationalDigest> {
  const can = (permission: string) => permissions.includes(permission);
  const [customers, sites, assets, situations, attempts, observations, events] = await Promise.all([
    can('customer.read')
      ? db.from('customers')
          .select('id,external_ref,name,status,metadata,created_at,updated_at')
          .eq('organization_id', organizationId)
          .order('updated_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null }),
    can('site.read')
      ? db.from('sites')
          .select('id,customer_id,name,address,status,metadata,created_at,updated_at')
          .eq('organization_id', organizationId)
          .order('updated_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null }),
    can('asset.read')
      ? db.from('assets')
          .select('id,site_id,customer_id,asset_type,manufacturer,model,status,installed_at,metadata,created_at,updated_at')
          .eq('organization_id', organizationId)
          .order('updated_at', { ascending: false })
          .limit(75)
      : Promise.resolve({ data: [], error: null }),
    can('situation.read')
      ? db.from('situations')
          .select('id,situation_type,status,severity,title,summary,customer_id,site_id,asset_id,opened_at,updated_at')
          .eq('organization_id', organizationId)
          .in('status', ['OPEN','INVESTIGATING'])
          .order('updated_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null }),
    can('work.read')
      ? db.from('action_attempts')
          .select('id,action_id,attempt_number,status,executor_type,executor_actor_id,started_at,finished_at,result_code,result_summary,error_code,error_summary')
          .eq('organization_id', organizationId)
          .order('finished_at', { ascending: false, nullsFirst: false })
          .limit(50)
      : Promise.resolve({ data: [], error: null }),
    can('observation.read')
      ? db.from('observations')
          .select('id,source,observation_type,observed_at,received_at,customer_id,site_id,asset_id,value,correlation_id,provenance')
          .eq('organization_id', organizationId)
          .order('observed_at', { ascending: false })
          .limit(75)
      : Promise.resolve({ data: [], error: null }),
    can('event.read')
      ? db.from('events')
          .select('id,event_type,occurred_at,recorded_at,source,customer_id,site_id,asset_id,source_observation_id,correlation_id,causation_id,payload,provenance')
          .eq('organization_id', organizationId)
          .order('occurred_at', { ascending: false })
          .limit(75)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (customers.error) throw customers.error;
  if (sites.error) throw sites.error;
  if (assets.error) throw assets.error;
  if (situations.error) throw situations.error;
  if (attempts.error) throw attempts.error;
  if (observations.error) throw observations.error;
  if (events.error) throw events.error;
  // Don't fan out native source queries while the core reads are still in flight.
  const native = await loadNativeOperationalEvidence(db,organizationId,permissions,enabledCapabilities,actorId);

  // Connected provider data enters Ellie only through active connections that explicitly
  // grant read scope. Entity-level permissions still control which records can be exposed.
  const canReadAnyConnectedEntity = can('customer.read') || can('site.read') || can('asset.read') || can('payment.read') || can('event.read') || can('observation.read') || can('communication.read') || can('organization.read');
  const { data: readableConnections, error: connectionsError } = canReadAnyConnectedEntity ? await db.from('integration_connections')
    .select('id,provider_key,connector_key,display_name,status,sync_status,last_sync_at,access_scopes,configuration,credential_ciphertext')
    .eq('organization_id', organizationId)
    .eq('status', 'ACTIVE')
    .in('sync_status', ['HEALTHY', 'CONNECTED'])
    .contains('access_scopes', { read: true })
    .limit(50) : { data: [], error: null };
  if (connectionsError) {
    if (!onConnectionLookupUnavailable) throw connectionsError;
    onConnectionLookupUnavailable();
  }
  const verifiedReadableConnections = connectionsError ? [] : (readableConnections ?? []);
  const workspaceCapabilityRegistry = discoverWorkspaceCapabilityRegistry(
    enabledCapabilities,
    verifiedReadableConnections as WorkspaceConnectionProjection[],
    permissions,
  );
  const authorisedConnections = (verifiedReadableConnections as WorkspaceConnectionProjection[]).filter(connection => !providerAuthorizationMissing(connection));
  const connectionIds = authorisedConnections.map((connection: any) => String(connection.id));
  const { data: connectedRecords, error: connectedRecordsError } = connectionIds.length
    ? await readEllieConnectedSourceRecords(db, organizationId, connectionIds)
    : { data: [], error: null };
  if (connectedRecordsError) throw connectedRecordsError;
  const sourceRecordIds = (connectedRecords ?? []).map((record: any) => String(record.id));
  const { data: connectedIdentityLinks, error: identityLinksError } = sourceRecordIds.length
    ? await db.from('integration_identity_links')
        .select('source_record_id,canonical_entity_type,canonical_entity_id,status,confidence')
        .eq('organization_id', organizationId)
        .in('source_record_id', sourceRecordIds)
    : { data: [], error: null };
  if (identityLinksError) throw identityLinksError;
  const providerByConnection = new Map(authorisedConnections.map((connection: any) => [String(connection.id), String(connection.provider_key)]));
  const configurationByConnection = new Map(authorisedConnections.map((connection: any) => [String(connection.id), connection.configuration && typeof connection.configuration === 'object' ? connection.configuration as Record<string, unknown> : {}]));
  const identityBySource = new Map<string, any>();
  for (const link of connectedIdentityLinks ?? []) {
    const key = String(link.source_record_id);
    const current = identityBySource.get(key);
    if (!current || link.status === 'CONFIRMED' || (current.status !== 'CONFIRMED' && link.status === 'PROPOSED')) identityBySource.set(key, link);
  }
  const connectedSourceEvidence = projectConnectedProviderEvidence(
    (connectedRecords ?? []) as Array<{
      id: string; connection_id: string; resource_key: string; external_record_id: string;
      entity_type: string | null; source_uri: string | null;
      current_normalized: Record<string, unknown> | null; last_seen_at: string;
    }>,
    providerByConnection,
    configurationByConnection,
    identityBySource,
    permissions,
  );
  const { data: communicationMessages, error: communicationMessagesError } = can('communication.read')
    ? await db.from('communication_messages')
        .select('id,connection_id,contact_id,channel,direction,provider_message_id,message_type,text_body,content,delivery_status,occurred_at,provenance')
        .eq('organization_id',organizationId)
        .order('occurred_at',{ascending:false})
        .limit(50)
    : { data:[], error:null };
  if (communicationMessagesError) throw communicationMessagesError;
  const communicationContactIds = [...new Set((communicationMessages ?? []).map((message:any)=>message.contact_id).filter(Boolean))] as string[];
  const { data: communicationContacts, error: communicationContactsError } = communicationContactIds.length
    ? await db.from('communication_contacts')
        .select('id,customer_id,verification_status,display_name,external_contact_id')
        .eq('organization_id',organizationId).in('id',communicationContactIds)
    : { data:[], error:null };
  if (communicationContactsError) throw communicationContactsError;
  const communicationEvidence = projectCommunicationMessageEvidence(
    (communicationMessages ?? []) as Array<{
      id:string; connection_id:string|null; contact_id:string|null; channel:string; direction:string;
      provider_message_id:string|null; message_type:string; text_body:string|null; content:Record<string,unknown>|null;
      delivery_status:string; occurred_at:string; provenance:Record<string,unknown>|null;
    }>,
    (communicationContacts ?? []) as Array<{id:string;customer_id:string|null;verification_status:string;display_name?:string|null;external_contact_id?:string|null}>,
    permissions,
  );
  const connectedEvidence = [...connectedSourceEvidence,...communicationEvidence];

  const activeExceptions = (situations.data ?? []).map((s: any) => ({
    id: s.id,
    type: s.situation_type,
    status: s.status,
    title: s.title,
    severity: s.severity,
    resourceId: (can('asset.read') ? s.asset_id : null) ?? (can('site.read') ? s.site_id : null) ?? (can('customer.read') ? s.customer_id : null) ?? undefined,
    metadata: {
      summary: s.summary,
      customerId: can('customer.read') ? s.customer_id : undefined,
      siteId: can('site.read') ? s.site_id : undefined,
      assetId: can('asset.read') ? s.asset_id : undefined,
      openedAt: s.opened_at,
      updatedAt: s.updated_at,
    },
  }));

  const attemptEvidence = (attempts.data ?? []).map((a: any) => ({
    id: a.id,
    type: 'ACTION_ATTEMPT_RESULT',
    summary: a.result_summary ?? a.error_summary ?? undefined,
    occurredAt: a.finished_at ?? a.started_at ?? undefined,
    metadata: {
      actionId: a.action_id,
      attemptNumber: a.attempt_number,
      status: a.status,
      executorType: a.executor_type,
      executorActorId: a.executor_actor_id,
      resultCode: a.result_code,
      errorCode: a.error_code,
    },
  }));
  const observationEvidence = (observations.data ?? []).map((o: any) => {
    const observationProvenance = o.provenance && typeof o.provenance === 'object'
      ? o.provenance as Record<string, unknown> : {};
    const observationSourceRecordId = typeof observationProvenance.sourceRecordId === 'string'
      ? observationProvenance.sourceRecordId : null;
    const observationIdentity = observationSourceRecordId ? identityBySource.get(observationSourceRecordId) : null;
    const linkedObservationCustomerId = can('customer.read')
      && observationIdentity?.status === 'CONFIRMED'
      && observationIdentity.canonical_entity_type === 'CUSTOMER'
      ? String(observationIdentity.canonical_entity_id) : null;
    const value = o.value && typeof o.value === 'object' ? o.value as Record<string, unknown> : {};
    const isReviewedDocumentClaim = o.source === 'evidence_document' || o.observation_type === 'DOCUMENT_CLAIM_REVIEWED';
    const claim = isReviewedDocumentClaim ? value.claim : undefined;
    const serializedClaim = typeof claim === 'string' ? claim
      : claim !== undefined ? JSON.stringify(claim) : undefined;
    const boundedClaim = typeof serializedClaim === 'string' ? serializedClaim.slice(0, 8000) : undefined;
    const summary = [boundedClaim, value.summary, value.description, value.message]
      .find((item) => typeof item === 'string' && item.trim().length > 0);
    const evidenceMetadata = isReviewedDocumentClaim ? {
      candidateType: typeof value.candidateType === 'string' ? value.candidateType.slice(0, 80) : undefined,
      fieldKey: typeof value.fieldKey === 'string' ? value.fieldKey.slice(0, 120) : undefined,
      claim: boundedClaim,
      claimTruncated: typeof serializedClaim === 'string' && serializedClaim.length > 8000,
      epistemicStatus: typeof observationProvenance.epistemic_status === 'string'
        ? observationProvenance.epistemic_status.slice(0, 40) : 'reported',
      evidenceDocumentId: typeof observationProvenance.evidence_document_id === 'string' ? observationProvenance.evidence_document_id : undefined,
      extractionId: typeof observationProvenance.extraction_id === 'string' ? observationProvenance.extraction_id : undefined,
      evidenceCandidateId: typeof observationProvenance.evidence_candidate_id === 'string' ? observationProvenance.evidence_candidate_id : undefined,
      evidenceReviewId: typeof observationProvenance.evidence_review_id === 'string' ? observationProvenance.evidence_review_id : undefined,
      sourceLocator: observationProvenance.source_locator && typeof observationProvenance.source_locator === 'object'
        ? observationProvenance.source_locator : undefined,
      reviewDecision: typeof observationProvenance.review_decision === 'string' ? observationProvenance.review_decision : undefined,
    } : {};
    return {
      id: o.id,
      type: 'OBSERVATION:' + o.observation_type,
      summary: typeof summary === 'string' ? summary.trim().slice(0, 500) : undefined,
      occurredAt: o.observed_at,
      resourceId: (can('asset.read') ? o.asset_id : null) ?? (can('site.read') ? o.site_id : null) ?? (can('customer.read') ? o.customer_id : null) ?? linkedObservationCustomerId ?? undefined,
      provenance: {
        source: o.source, receivedAt: o.received_at, correlationId: o.correlation_id,
        sourceEventId: typeof (o.provenance as any)?.source_event_id === 'string' ? (o.provenance as any).source_event_id : undefined,
        sourceRecordId: typeof (o.provenance as any)?.sourceRecordId === 'string' ? (o.provenance as any).sourceRecordId : undefined,
        ...(isReviewedDocumentClaim ? evidenceMetadata : {}),
      },
      metadata: {
        observationType: o.observation_type,
        source: o.source,
        customerId: can('customer.read') ? o.customer_id : undefined,
        siteId: can('site.read') ? o.site_id : undefined,
        assetId: can('asset.read') ? o.asset_id : undefined,
        ...evidenceMetadata,
      },
    };
  });
  const eventEvidence = (events.data ?? []).map((e: any) => {
    const eventProvenance = e.provenance && typeof e.provenance === 'object'
      ? e.provenance as Record<string, unknown> : {};
    const eventSourceRecordId = typeof eventProvenance.sourceRecordId === 'string'
      ? eventProvenance.sourceRecordId : null;
    const eventIdentity = eventSourceRecordId ? identityBySource.get(eventSourceRecordId) : null;
    const linkedEventCustomerId = can('customer.read')
      && eventIdentity?.status === 'CONFIRMED'
      && eventIdentity.canonical_entity_type === 'CUSTOMER'
      ? String(eventIdentity.canonical_entity_id) : null;
    const payload = e.payload && typeof e.payload === 'object' ? e.payload as Record<string, unknown> : {};
    const summary = [payload.summary, payload.description, payload.message]
      .find((item) => typeof item === 'string' && item.trim().length > 0);
    return {
      id: e.id,
      type: 'EVENT:' + e.event_type,
      summary: typeof summary === 'string' ? summary.trim().slice(0, 500) : undefined,
      occurredAt: e.occurred_at,
      resourceId: (can('asset.read') ? e.asset_id : null) ?? (can('site.read') ? e.site_id : null) ?? (can('customer.read') ? e.customer_id : null) ?? linkedEventCustomerId ?? undefined,
      provenance: {
        source: e.source,
        sourceEventId: typeof (e.provenance as any)?.source_event_id === 'string' ? (e.provenance as any).source_event_id : undefined,
        sourceRecordId: typeof (e.provenance as any)?.sourceRecordId === 'string' ? (e.provenance as any).sourceRecordId : undefined,
        recordedAt: e.recorded_at,
        sourceObservationId: can('observation.read') ? e.source_observation_id : undefined,
        correlationId: e.correlation_id,
        causationId: e.causation_id,
      },
      metadata: {
        eventType: e.event_type,
        source: e.source,
        customerId: can('customer.read') ? e.customer_id : undefined,
        siteId: can('site.read') ? e.site_id : undefined,
        assetId: can('asset.read') ? e.asset_id : undefined,
      },
    };
  });
  const { data: recentDocumentAnalyses, error: documentAnalysesError } = can('observation.read')
    ? await db.from('evidence_document_analyses')
        .select('id,evidence_document_id,extraction_id,status,analysis,analyzed_at')
        .eq('organization_id', organizationId)
        .order('analyzed_at', { ascending: false })
        .limit(20)
    : { data: [], error: null };
  if (documentAnalysesError) throw documentAnalysesError;
  const recentEvidence = [...attemptEvidence, ...observationEvidence, ...eventEvidence, ...connectedEvidence]
    .sort((a: any, b: any) => new Date(b.occurredAt ?? 0).getTime() - new Date(a.occurredAt ?? 0).getTime())
    .slice(0, 150);

  return {
    customers: customers.data ?? [],
    sites: sites.data ?? [],
    assets: assets.data ?? [],
    activeExceptions,
    recentEvidence,
    operationalHistory: recentEvidence,
    nativeEvidence: native.evidence,
    nativeCoverage: native.coverage,
    recentDocumentAnalyses: (recentDocumentAnalyses ?? []).map((item: any) => ({
      id: item.id, documentId: item.evidence_document_id, extractionId: item.extraction_id,
      status: item.status, analyzedAt: item.analyzed_at,
      analysis: item.analysis && typeof item.analysis === 'object' ? {
        documentType: item.analysis.documentType, summary: item.analysis.summary,
        attention: item.analysis.attention, confidence: item.analysis.confidence,
        facts: Array.isArray(item.analysis.facts) ? item.analysis.facts.slice(0, 20) : [],
        claimsToVerify: Array.isArray(item.analysis.claimsToVerify) ? item.analysis.claimsToVerify.slice(0, 10) : [],
        implications: Array.isArray(item.analysis.implications) ? item.analysis.implications.slice(0, 10) : [],
        conflicts: Array.isArray(item.analysis.conflicts) ? item.analysis.conflicts.slice(0, 10) : [],
        recommendedUpdates: Array.isArray(item.analysis.recommendedUpdates) ? item.analysis.recommendedUpdates.slice(0, 10) : [],
        recommendedWork: Array.isArray(item.analysis.recommendedWork) ? item.analysis.recommendedWork.slice(0, 10) : [],
      } : null,
    })),
    workspaceCapabilities: workspaceCapabilityRegistry.entries,
    workspaceConnections: workspaceCapabilityRegistry.connections,
    workspaceConnectionVisibility: workspaceCapabilityRegistry.connectionsVisible ? 'VISIBLE' : 'RESTRICTED',
    availableResourceTypes: [
      ...(can('customer.read') ? ['CUSTOMER'] : []),
      ...(can('site.read') ? ['SITE'] : []),
      ...(can('asset.read') ? ['ASSET'] : []),
      ...(can('situation.read') ? ['SITUATION'] : []),
      ...(can('work.read') ? ['WORK', 'ACTION', 'WORK_ITEM_EVIDENCE', 'EXECUTION_RECEIPT'] : []),
      ...(can('verification.read') ? ['VERIFICATION'] : []),
      ...(can('communication.read') ? ['COMMUNICATION', 'CONNECTED_PROVIDER_ACTIVITY'] : []),
      ...(can('organization.read') ? ['CONNECTION', 'CONNECTED_PROVIDER_ACTIVITY'] : []),
      ...(can('observation.read') ? ['OBSERVATION'] : []),
      ...(can('event.read') ? ['EVENT'] : []),
    ],
  };
}

/**
 * Conversation can reference an authorised record, but it does not create
 * operational proposals or learning. Model output cannot grant write intent.
 */
const INTERNAL_NAMES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bcustomerMoney(?: status)?\b/g, 'payment record'], [/\bcustomerRecord\b/g, 'customer’s record'], [/\bwaitingNow\b/g, 'list of work on Home'], [/\b(?:businessPulse|business pulse)\b/gi, 'last 30 days of records'],
  [/\bworkspaceTools\b/g, 'connected tools'], [/\bwholeBusiness\b/g, 'business records'], [/\bworkAreas\b/g, 'work areas'], [/\bellieProposals\b/g, 'suggested work'], [/\b(?:NOT_CHECKED|notChecked)\b/g, 'not checked'],
];
/** The names our own code gives to what Ellie reads mean nothing to the person reading her answer. */
export const withoutInternalNames = (text: string) => INTERNAL_NAMES.reduce((words, [name, plain]) => words.replace(name, plain), text);

export function normalizeInferenceForConversation(
  inference: Awaited<ReturnType<typeof askEllieStructured>>,
) {
  return {
    ...inference,
    summary: withoutInternalNames(inference.summary),
    rationale: withoutInternalNames(inference.rationale),
    proposedWorkType: undefined,
    learningSignal: undefined,
  };
}

/**
 * Conversation only (no writes): drop references to records that are not in the context Ellie
 * was given, instead of discarding her whole answer. Unknown IDs are never kept; the checks in
 * validateInferenceAgainstContext still run afterwards.
 */
export function dropUnknownInferenceReferences(
  inference: Awaited<ReturnType<typeof askEllieStructured>>,
  context: ReturnType<typeof buildCanonicalEllieContext>,
) {
  const evidenceIds = new Set<string>([
    ...context.evidence.map((item) => item.id), ...context.situations.map((item) => item.id),
    ...context.work.map((item) => item.id), ...context.memories.map((item) => item.id),
  ]);
  const resourceIds = new Set<string>([
    ...context.situations.flatMap((s) => s.resourceId ? [s.resourceId] : []),
    ...context.evidence.flatMap((e) => e.resourceId ? [e.resourceId] : []),
    ...context.memories.flatMap((m) => m.resourceRefs.map(String)),
    ...(context.operationalDigest?.customers ?? []).map((r) => String(r.id)),
    ...(context.operationalDigest?.sites ?? []).map((r) => String(r.id)),
    ...(context.operationalDigest?.assets ?? []).map((r) => String(r.id)),
  ]);
  inference.evidenceUsed = inference.evidenceUsed.filter((id) => evidenceIds.has(id));
  inference.targetResourceIds = inference.targetResourceIds.filter((id) => resourceIds.has(id));
  if (inference.targetSituationId && !context.situations.some((s) => s.id === inference.targetSituationId)) {
    inference.targetSituationId = '';
  }
  if (inference.targetSituationId && inference.targetResourceIds.length) {
    const situation = context.situations.find((item) => item.id === inference.targetSituationId);
    if (situation?.resourceId) inference.targetResourceIds = inference.targetResourceIds.filter((id) => id === situation.resourceId);
  }
  if (!inference.targetSituationId) { inference.proposedWorkType = undefined; inference.learningSignal = undefined; }
  return inference;
}

export function validateInferenceAgainstContext(
  inference: Awaited<ReturnType<typeof askEllieStructured>>,
  context: ReturnType<typeof buildCanonicalEllieContext>,
) {
  const validEvidenceIds = new Set<string>([
    ...context.evidence.map((item) => item.id),
    ...context.situations.map((item) => item.id),
    ...context.work.map((item) => item.id),
    ...context.memories.map((item) => item.id),
  ]);
  const invalidEvidence = inference.evidenceUsed.filter((id) => !validEvidenceIds.has(id));
  if (invalidEvidence.length) throw new Error('ELLIE_EVIDENCE_REFERENCE_INVALID');

  if (inference.targetSituationId && !context.situations.some((s) => s.id === inference.targetSituationId)) {
    throw new Error('ELLIE_TARGET_SITUATION_INVALID');
  }

  if (inference.summary.length < 1 || inference.summary.length > 2000 ||
      inference.rationale.length < 1 || inference.rationale.length > 4000) {
    throw new Error('ELLIE_INFERENCE_TEXT_INVALID');
  }

  if (inference.proposedWorkType && inference.proposedWorkType.length > 120) {
    throw new Error('ELLIE_WORK_TYPE_INVALID');
  }

  if (inference.proposedWorkType && !inference.targetSituationId) {
    throw new Error('ELLIE_WORK_PROPOSAL_TARGET_REQUIRED');
  }

  if (inference.learningSignal && inference.learningSignal.length > 2000) {
    throw new Error('ELLIE_LEARNING_SIGNAL_INVALID');
  }

  if (inference.learningSignal && !inference.targetSituationId) {
    throw new Error('ELLIE_LEARNING_TARGET_REQUIRED');
  }

  const validResourceIds = new Set<string>([
    ...context.situations.flatMap((s) => s.resourceId ? [s.resourceId] : []),
    ...context.evidence.flatMap((e) => e.resourceId ? [e.resourceId] : []),
    ...context.memories.flatMap((m) => m.resourceRefs.map(String)),
    ...(context.operationalDigest?.customers ?? []).map((r) => String(r.id)),
    ...(context.operationalDigest?.sites ?? []).map((r) => String(r.id)),
    ...(context.operationalDigest?.assets ?? []).map((r) => String(r.id)),
  ]);
  const invalidResources = inference.targetResourceIds.filter((id) => !validResourceIds.has(id));
  if (invalidResources.length) throw new Error('ELLIE_TARGET_RESOURCE_INVALID');

  if (inference.targetSituationId && inference.targetResourceIds.length) {
    const situation = context.situations.find((item) => item.id === inference.targetSituationId);
    const situationResourceIds = new Set<string>([
      ...(situation?.resourceId ? [situation.resourceId] : []),
      ...(situation?.metadata?.customerId ? [String(situation.metadata.customerId)] : []),
      ...(situation?.metadata?.siteId ? [String(situation.metadata.siteId)] : []),
      ...(situation?.metadata?.assetId ? [String(situation.metadata.assetId)] : []),
    ]);
    const unrelatedTargets = inference.targetResourceIds.filter((id) => !situationResourceIds.has(id));
    if (unrelatedTargets.length) throw new Error('ELLIE_TARGET_RESOURCE_SITUATION_MISMATCH');
  }
}

// Only the latest unanswered turn may be reclaimed. Leave time for a slow
// provider to finish, and restart the window on each explicit retry.
function isStalledQuestion(item: any, latestId: string | undefined): boolean {
  return item?.role === 'USER' && item.id === latestId && item.metadata?.deliveryStatus === 'PENDING'
    && Date.parse(item.metadata.retryStartedAt ?? item.created_at) <= Date.now() - 5 * 60_000;
}

export function createEllieRouter(
  db: SupabaseClient,
  infer: typeof askEllieStructured = askEllieStructured,
  lookupRecords: typeof searchWorkspaceRecords = searchWorkspaceRecords,
): Router {
  const router = Router();
  const resolver = createTenantContextResolver(db);

  router.get('/ellie/market-review', async (req: any, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({ error: 'Market review is not available to this role.', code: 'MISSING_PERMISSION' });
      }
      return res.json({ organizationId: tenant.organizationId, ...readCuratedMarketReviews() });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(503).json({ error: 'Market review is temporarily unavailable.', code: 'ELLIE_MARKET_UNAVAILABLE' });
    }
  });

  // The reply Ellie wrote, read fresh when the reply box opens. Reading it sends nothing and saves nothing.
  router.get('/ellie/reply-draft', async (req: any, res) => {
    try {
      const contactId = String(req.query.contactId ?? '');
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(contactId)) return res.status(400).json({ error: 'Choose a conversation.' });
      const tenant = await resolver.resolve({ accessToken: bearer(req), organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(), requestId: req.id || crypto.randomUUID(), source: 'api' });
      const draft = await replyDraft(db, tenant, contactId);
      return draft ? res.set('Cache-Control', 'no-store').json(draft) : res.status(404).json({ error: 'This conversation is not available to you.' });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(503).json({ error: 'Ellie could not write a reply just now. Write your own.' });
    }
  });

  router.get('/ellie/home-attention', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!canReadNativeEventAttention(tenant)) {
        return res.status(403).json({ error: 'Attention is not available to this role.', code: 'MISSING_PERMISSION' });
      }
      const items = await loadNativeEventAttention(db, tenant);
      return res.json({ organizationId: tenant.organizationId, items });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(503).json({ error: 'Ellie’s attention list is temporarily unavailable.', code: 'ELLIE_ATTENTION_UNAVAILABLE' });
    }
  });

  router.get('/ellie/execution-requests/:actionId',async(req:any,res)=>{
    try{
      const tenant=await resolver.resolve({accessToken:bearer(req),organizationId:req.header('x-organization-id')||undefined,
        correlationId:crypto.randomUUID(),requestId:req.id||crypto.randomUUID(),source:'api'});
      return res.json({...await readEllieNativeRequest(db,tenant,req.params.actionId),organizationId:tenant.organizationId});
    }catch(error){
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:'Please check your account access.',code:error.code});
      if(error instanceof EllieNativeRequestError)return res.status(error.status).json({error:'This request could not be found with your current access.',code:error.code});
      return res.status(503).json({error:'Could not check this request. Try again.',code:'ELLIE_REQUEST_LOOKUP_FAILED'});
    }
  });

  router.post('/ellie/execution-requests/:actionId',async(req:any,res)=>{
    try{
      const tenant=await resolver.resolve({accessToken:bearer(req),organizationId:req.header('x-organization-id')||undefined,
        correlationId:crypto.randomUUID(),requestId:req.id||crypto.randomUUID(),source:'api'});
      const body=req.body??{};
      if(Object.keys(body).some(key=>key!=='conversationId')||body.conversationId!==undefined&&typeof body.conversationId!=='string'){
        return res.status(400).json({error:'Provide the conversation reference only.',code:'ELLIE_REQUEST_INPUT_INVALID'});
      }
      const request=await startEllieNativeRequest(db,tenant,req.params.actionId,body.conversationId);
      return res.status(202).json({...request,organizationId:tenant.organizationId});
    }catch(error){
      if(error instanceof TenantContextError)return res.status(error.code==='UNAUTHENTICATED'?401:403).json({error:'Please check your account access.',code:error.code});
      if(error instanceof EllieNativeRequestError&&error.code==='ELLIE_REQUEST_ROLLOUT_PAUSED')return res.status(503).json({error:'Ellie can’t start new approval requests here yet. For now, add the customer directly in Customers.',code:error.code});
      if(error instanceof EllieNativeRequestError)return res.status(error.status).json({error:'This request could not be started. Check its details and your current access.',code:error.code});
      if(error instanceof CapabilityInvocationError)return res.status(error.code==='CAPABILITY_PERMISSION_REQUIRED'?403:422).json({error:'This operation is not available with the supplied details and access.',code:error.code});
      if(error instanceof Error&&['AGENT_RUN_IDEMPOTENCY_CONFLICT','AGENT_PLAN_IDEMPOTENCY_CONFLICT'].includes(error.message))return res.status(409).json({error:'This request was already started with different details.',code:error.message});
      return res.status(503).json({error:'The request could not be confirmed. Retry the same request to check its progress.',code:'ELLIE_REQUEST_START_UNCONFIRMED'});
    }
  });

  router.get('/ellie/initiatives', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }
      const canReadSituations = tenant.permissions.includes('situation.read');
      const canReadWork = tenant.permissions.includes('work.read');
      const canReadEvidence = tenant.permissions.includes('observation.read');
      const { data, error } = await db.from('ellie_initiatives')
        .select('id,initiative_type,source_kind,source_ref,title,summary,next_action,priority_score,severity,status,evidence_refs,context,capability_key,assigned_actor_id,created_by_agent_run_id,last_detected_by_agent_run_id,first_detected_at,last_detected_at,next_review_at,resolved_at,created_at,updated_at')
        .eq('organization_id', tenant.organizationId)
        .order('priority_score', { ascending: false })
        .order('last_detected_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      const initiatives = (data ?? [])
        .filter((item: any) => item.source_kind === 'ORGANIZATION' ||
          (item.source_kind === 'SITUATION' && canReadSituations) ||
          (item.source_kind === 'WORK_ITEM' && canReadWork) ||
          (item.source_kind === 'EVENT' && tenant.permissions.includes('event.read')) ||
          (item.source_kind === 'OBSERVATION' && tenant.permissions.includes('observation.read')))
        .map((item: any) => ({
          ...item,
          // Source identity is the minimum evidence needed to explain the initiative.
          // Additional evidence identifiers require explicit observation-read authority.
          evidence_refs: canReadEvidence ? item.evidence_refs : (item.source_ref ? [item.source_ref] : []),
        }));
      return res.json({ organizationId: tenant.organizationId, initiatives, count: initiatives.length });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
          .json({ error: error.message, code: error.code });
      }
      console.error(JSON.stringify({ event: 'ellie_initiatives_read_failed' }));
      return res.status(500).json({ error: 'Failed to load Ellie initiatives', code: 'ELLIE_INITIATIVES_READ_FAILED' });
    }
  });

  router.patch('/ellie/initiatives/:initiativeId', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      const initiativeId = String(req.params.initiativeId ?? '');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(initiativeId)) {
        return res.status(400).json({ error: 'Invalid initiative identifier', code: 'ELLIE_INITIATIVE_ID_INVALID' });
      }
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
      const hasStatus = Object.prototype.hasOwnProperty.call(body, 'status');
      const hasAssignee = Object.prototype.hasOwnProperty.call(body, 'assignedActorId');
      if (!hasStatus && !hasAssignee) {
        return res.status(400).json({ error: 'Provide status or assignedActorId', code: 'ELLIE_INITIATIVE_UPDATE_EMPTY' });
      }
      if (hasStatus && !tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({ error: 'Initiative lifecycle permission required', code: 'MISSING_PERMISSION' });
      }
      if (hasAssignee && !tenant.permissions.includes('work.assign')) {
        return res.status(403).json({ error: 'Work assignment permission required', code: 'MISSING_PERMISSION' });
      }

      const { data: current, error: currentError } = await db.from('ellie_initiatives')
        .select('id,status,assigned_actor_id')
        .eq('id', initiativeId)
        .eq('organization_id', tenant.organizationId)
        .maybeSingle();
      if (currentError) throw currentError;
      if (!current) return res.status(404).json({ error: 'Initiative not found', code: 'ELLIE_INITIATIVE_NOT_FOUND' });

      const patch: Record<string, unknown> = {};
      if (hasStatus) {
        const nextStatus = body.status;
        const transitions: Record<string, string[]> = {
          OPEN: ['IN_PROGRESS', 'BLOCKED', 'DISMISSED', 'STALE'],
          IN_PROGRESS: ['OPEN', 'WAITING_APPROVAL', 'BLOCKED', 'COMPLETED', 'DISMISSED', 'STALE'],
          WAITING_APPROVAL: ['IN_PROGRESS', 'BLOCKED', 'COMPLETED', 'DISMISSED'],
          BLOCKED: ['OPEN', 'IN_PROGRESS', 'DISMISSED', 'STALE'],
        };
        if (typeof nextStatus !== 'string' || !transitions[current.status]?.includes(nextStatus)) {
          return res.status(409).json({ error: 'Initiative status transition is not permitted', code: 'ELLIE_INITIATIVE_TRANSITION_INVALID', currentStatus: current.status });
        }
        patch.status = nextStatus;
        patch.resolved_at = ['COMPLETED', 'DISMISSED', 'STALE'].includes(nextStatus) ? new Date().toISOString() : null;
      }
      if (hasAssignee) {
        const actorId = body.assignedActorId;
        if (actorId !== null && (typeof actorId !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actorId))) {
          return res.status(400).json({ error: 'Invalid assignee', code: 'ELLIE_INITIATIVE_ASSIGNEE_INVALID' });
        }
        if (actorId !== null) {
          const { data: membership, error: membershipError } = await db.from('memberships')
            .select('id')
            .eq('organization_id', tenant.organizationId)
            .eq('actor_id', actorId)
            .eq('status', 'ACTIVE')
            .maybeSingle();
          if (membershipError) throw membershipError;
          if (!membership) return res.status(400).json({ error: 'Assignee must be an active member of this organisation', code: 'ELLIE_INITIATIVE_ASSIGNEE_NOT_MEMBER' });
          const { data: assigneeActor, error: assigneeActorError } = await db.from('actors')
            .select('id,status')
            .eq('id', actorId)
            .maybeSingle();
          if (assigneeActorError) throw assigneeActorError;
          if (!assigneeActor || assigneeActor.status !== 'ACTIVE') {
            return res.status(400).json({ error: 'Assignee actor must be active', code: 'ELLIE_INITIATIVE_ASSIGNEE_ACTOR_INACTIVE' });
          }
        }
        patch.assigned_actor_id = actorId;
      }
      patch.updated_at = new Date().toISOString();
      let update = db.from('ellie_initiatives').update(patch)
        .eq('id', initiativeId).eq('organization_id', tenant.organizationId);
      if (hasStatus) update = update.eq('status', current.status);
      const { data: updated, error: updateError } = await update
        .select('id,initiative_type,title,status,priority_score,assigned_actor_id,resolved_at,updated_at')
        .maybeSingle();
      if (updateError) throw updateError;
      if (!updated) return res.status(409).json({ error: 'Initiative changed concurrently; reload before retrying', code: 'ELLIE_INITIATIVE_CONCURRENT_UPDATE' });
      return res.json({ organizationId: tenant.organizationId, initiative: updated });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
          .json({ error: error.message, code: error.code });
      }
      console.error(JSON.stringify({ event: 'ellie_initiative_update_failed' }));
      return res.status(500).json({ error: 'Failed to update Ellie initiative', code: 'ELLIE_INITIATIVE_UPDATE_FAILED' });
    }
  });

  router.post('/ellie/monitoring', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.generate') ||
          (!tenant.permissions.includes('situation.read') && !tenant.permissions.includes('work.read'))) {
        return res.status(403).json({ error: 'Monitoring requires initiative-generation and operational read permissions', code: 'MISSING_PERMISSION' });
      }
      if (req.body?.enabled !== undefined && typeof req.body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'enabled must be a boolean', code: 'ELLIE_MONITORING_ENABLED_INVALID' });
      }
      const enabled = req.body?.enabled !== false;
      const intervalSeconds = req.body?.intervalSeconds ?? 3600;
      if (!Number.isInteger(intervalSeconds) || ![3600, 21600, 86400].includes(intervalSeconds)) {
        return res.status(400).json({ error: 'intervalSeconds must be 3600, 21600 or 86400', code: 'ELLIE_MONITORING_INTERVAL_INVALID' });
      }
      const context = tenant.operatingContext;
      if (enabled && (!context || !Array.isArray(context.capabilities) || !context.policies || typeof context.policies !== 'object')) {
        return res.status(409).json({ error: 'A trusted operating context must be configured before monitoring can start', code: 'ELLIE_MONITORING_CONTEXT_REQUIRED' });
      }
      const objective = 'Ellie continuous organisational operations review';
      const { data: existing, error: lookupError } = await db.from('agent_schedule_trigger_rules')
        .select('id,enabled,interval_seconds,next_run_at,occurrence_count')
        .eq('organization_id', tenant.organizationId)
        .eq('agent_key', 'ellie')
        .eq('objective', objective)
        .maybeSingle();
      if (lookupError) throw lookupError;
      if (!enabled) {
        if (!existing) return res.json({ organizationId: tenant.organizationId, monitoring: { enabled: false, configured: false } });
        const { data, error } = await db.from('agent_schedule_trigger_rules')
          .update({ enabled: false, updated_at: new Date().toISOString() })
          .eq('id', existing.id).eq('organization_id', tenant.organizationId)
          .select('id,enabled,interval_seconds,next_run_at,occurrence_count').maybeSingle();
        if (error) throw error;
        return res.json({ organizationId: tenant.organizationId, monitoring: data });
      }
      const now = new Date().toISOString();
      const plan = [
        { step_key: 'observe', sequence_number: 0, step_type: 'OBSERVE_OPERATIONAL_STATE', input: { limit: 50 }, max_attempts: 3 },
        { step_key: 'analyse', sequence_number: 1, step_type: 'ANALYZE_OPERATIONAL_STATE', input: {}, max_attempts: 3 },
        { step_key: 'plan', sequence_number: 2, step_type: 'PLAN_OPERATIONAL_RESPONSE', input: {}, max_attempts: 3 },
        { step_key: 'approval', sequence_number: 3, step_type: 'REQUEST_APPROVAL', input: {}, max_attempts: 3 },
      ];
      const operatingContext = {
        profileId: context?.profileId ?? null,
        profileName: context?.profileName ?? null,
        profileConfiguration: context?.profileConfiguration ?? {},
        capabilities: context?.capabilities ?? [],
        policies: context?.policies ?? {},
      };
      const values = {
        enabled: true,
        interval_seconds: intervalSeconds,
        next_run_at: now,
        operating_context: operatingContext,
        created_by_actor_id: tenant.actorId,
        plan,
        updated_at: now,
      };
      let monitoring: any;
      if (existing) {
        const { data, error } = await db.from('agent_schedule_trigger_rules').update(values)
          .eq('id', existing.id).eq('organization_id', tenant.organizationId)
          .select('id,enabled,interval_seconds,next_run_at,occurrence_count').maybeSingle();
        if (error) throw error;
        monitoring = data;
      } else {
        const { data, error } = await db.from('agent_schedule_trigger_rules').insert({
          organization_id: tenant.organizationId,
          agent_key: 'ellie',
          objective,
          interval_seconds: intervalSeconds,
          starts_at: now,
          next_run_at: now,
          max_occurrences: 10000,
          occurrence_count: 0,
          plan,
          created_by_actor_id: tenant.actorId,
          operating_context: operatingContext,
          enabled: true,
        }).select('id,enabled,interval_seconds,next_run_at,occurrence_count').maybeSingle();
        if (error) throw error;
        monitoring = data;
      }
      return res.json({ organizationId: tenant.organizationId, monitoring });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403)
          .json({ error: error.message, code: error.code });
      }
      console.error(JSON.stringify({ event: 'ellie_monitoring_configuration_failed' }));
      return res.status(500).json({ error: 'Failed to configure Ellie monitoring', code: 'ELLIE_MONITORING_CONFIGURATION_FAILED' });
    }
  });


  router.get('/ellie/organization', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('recommendation.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }

      const [queue, organizationSnapshot] = await Promise.all([
        readOrganizationData('queue', () => loadQueue(db, tenant.organizationId, tenant.permissions)),
        readOrganizationData('snapshot', () => loadOrganizationSnapshot(db, tenant.organizationId, tenant.permissions)),
      ]);
      const operationalDigest = await readOrganizationData('operational-digest',
        () => loadOperationalDigest(db, tenant.organizationId, tenant.permissions, tenant.operatingContext.capabilities, tenant.actorId));
      const resourceIds = [
        ...(tenant.permissions.includes('customer.read')
          ? (queue.situations ?? []).map((s: any) => s.customer_id).filter(Boolean)
          : []),
        ...(tenant.permissions.includes('site.read')
          ? (queue.situations ?? []).map((s: any) => s.site_id).filter(Boolean)
          : []),
        ...(tenant.permissions.includes('asset.read')
          ? (queue.situations ?? []).map((s: any) => s.asset_id).filter(Boolean)
          : []),
        ...(operationalDigest.customers ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.sites ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.assets ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.nativeEvidence??[]).flatMap(item=>item.resourceId?[item.resourceId]:[]),
      ];
      const memories = await readOrganizationData('memory', () => loadTenantEllieMemories(db, tenant.organizationId, '', {
        limit: 50,
        resourceIds: [...new Set(resourceIds)],
      }));
      const context = buildCanonicalEllieContext(tenant, queue, memories, organizationSnapshot, operationalDigest);

      return res.json({
        organizationId: tenant.organizationId,
        source: 'canonical',
        organizationalIntelligence: context.organizationalIntelligence,
        handoffLearning: context.handoffLearning,
        nativeCorrections: context.nativeCorrections,
        evidence: context.evidence,
        generatedAt: context.organizationalIntelligence?.generatedAt ?? new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      if (error instanceof OrganizationReadError) {
        console.warn('[ellie-organization-read]', error.stage, error.diagnosticCode, error.retryable ? 'temporary' : 'permanent');
        if (error.retryable) {
          return res.status(503).set('Retry-After', '2').json({
            error: 'Ellie could not load current records. Try again shortly.',
            code: 'ELLIE_ORGANIZATIONAL_INTELLIGENCE_TEMPORARILY_UNAVAILABLE',
          });
        }
      }
      return res.status(500).json({
        error: 'Failed to compile organisational intelligence',
        code: 'ELLIE_ORGANIZATIONAL_INTELLIGENCE_FAILED',
      });
    }
  });

  router.get('/ellie/brief', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('recommendation.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }

      const [queue, snapshot, routineSummary] = await Promise.all([
        loadQueue(db, tenant.organizationId, tenant.permissions),
        loadOrganizationSnapshot(db, tenant.organizationId, tenant.permissions),
        tenant.permissions.includes('work.read')
          ? countActiveWork(db, tenant.organizationId, 'independent')
          : null,
      ]);

      const situations = (queue.situations ?? []).map((s: any) => ({
        id: s.id,
        title: s.title,
        severity: s.severity,
        status: s.status,
        customerId: s.customer_id ?? null,
        siteId: s.site_id ?? null,
        assetId: s.asset_id ?? null,
        openedAt: s.opened_at ?? null,
        workItemCount: (s.workItems ?? []).filter((w: any) => isActiveWorkStatus(w.status)).length,
        unassignedWorkItemCount: (s.workItems ?? []).filter((w: any) => isActiveWorkStatus(w.status) && !w.assigned_actor_id).length,
        overdueWorkItemCount: (s.workItems ?? []).filter((w: any) =>
          w.due_at && new Date(w.due_at).getTime() < Date.now() &&
          isActiveWorkStatus(w.status)
        ).length,
      })).sort((a: any, b: any) => {
        const severityRank: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };
        return (severityRank[b.severity] ?? 0) - (severityRank[a.severity] ?? 0)
          || (b.overdueWorkItemCount - a.overdueWorkItemCount)
          || (new Date(a.openedAt ?? 0).getTime() - new Date(b.openedAt ?? 0).getTime());
      });

      const priorityRank: Record<string, number> = { URGENT: 4, HIGH: 3, NORMAL: 2, LOW: 1 };
      const routineWork = (queue.workItems ?? [])
        .filter((item: any) => isActiveWorkStatus(item.status))
        .map((item: any) => ({
          id: item.id,
          title: item.title ?? item.work_type,
          workType: item.work_type,
          status: item.status,
          priority: item.priority,
          assignedActorId: item.assigned_actor_id ?? null,
          dueAt: item.due_at ?? null,
          overdue: Boolean(item.due_at && new Date(item.due_at).getTime() < Date.now()),
          updatedAt: item.updated_at ?? null,
          evidenceRef: item.id,
        }))
        .sort((a: any, b: any) =>
          Number(b.overdue) - Number(a.overdue)
          || (priorityRank[String(b.priority).toUpperCase()] ?? 0)
            - (priorityRank[String(a.priority).toUpperCase()] ?? 0)
          || new Date(a.dueAt ?? a.updatedAt ?? 0).getTime() - new Date(b.dueAt ?? b.updatedAt ?? 0).getTime()
        ).slice(0, 20);
      const attentionItems = situations.slice(0, 10);
      const [counts, changes] = await Promise.all([loadHomeBriefCounts(db, tenant, { openSituations: snapshot.openSituationCount }),
        req.query?.since ? homeChanges(db, tenant, req.query.since) : null]);
      return res.json({
        organizationId: tenant.organizationId,
        summary: {
          openSituations: snapshot.openSituationCount,
          highSeverity: snapshot.unresolvedHighSeverityCount,
          overdueWork: snapshot.overdueWorkItemCount,
          unassignedWork: snapshot.unassignedWorkItemCount,
          activeActions: snapshot.activeActionCount,
          activeWork: snapshot.openWorkItemCount,
          routineWorkInMotion: routineSummary?.open ?? null,
          unassignedRoutineWork: routineSummary?.unassigned ?? null,
          overdueRoutineWork: routineSummary?.overdue ?? null,
        },
        counts,
        ...(changes ? { changes } : {}),
        attentionItems,
        routineWork,
        generatedAt: new Date().toISOString(),
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to build Ellie brief' });
    }
  });


  // Persistent conversation history is distinct from organisational memories.
  router.get('/ellie/conversations', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }
      const { data, error } = await db.from('ellie_conversations')
        .select('id,title,status,created_at,updated_at,last_message_at')
        .eq('organization_id', tenant.organizationId)
        .eq('actor_id', tenant.actorId)
        .is('archived_at', null)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(50);
      if (error) throw error;
      return res.json({ organizationId: tenant.organizationId, conversations: data ?? [] });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not load Ellie conversations', code: 'ELLIE_CONVERSATIONS_READ_FAILED' });
    }
  });

  router.post('/ellie/conversations', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'recommendation.generate' });
      }
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 160) : 'New conversation';
      const { data, error } = await db.from('ellie_conversations').insert({
        organization_id: tenant.organizationId,
        actor_id: tenant.actorId,
        title: title || 'New conversation',
        status: 'ACTIVE',
      }).select('id,title,status,created_at,updated_at,last_message_at').single();
      if (error) throw error;
      return res.status(201).json({ organizationId: tenant.organizationId, conversation: data });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not create Ellie conversation', code: 'ELLIE_CONVERSATION_CREATE_FAILED' });
    }
  });

  router.get('/ellie/conversations/:conversationId/messages', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });
      if (!tenant.permissions.includes('recommendation.read')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }
      const { data: conversation, error: conversationError } = await db.from('ellie_conversations')
        .select('id').eq('id', req.params.conversationId)
        .eq('organization_id', tenant.organizationId).eq('actor_id', tenant.actorId)
        .is('archived_at', null).maybeSingle();
      if (conversationError) throw conversationError;
      if (!conversation) return res.status(404).json({ error: 'Conversation not found', code: 'ELLIE_CONVERSATION_NOT_FOUND' });
      const { data, error } = await db.from('ellie_conversation_messages')
        .select('id,role,content,metadata,created_at')
        .eq('organization_id', tenant.organizationId).eq('conversation_id', conversation.id)
        .order('created_at', { ascending: false }).limit(200);
      if (error) throw error;
      const messages = await attachConversationSources(db, tenant, (data ?? []).slice().reverse(), lookupRecords, req.query?.recordLinks === '1');
      const references = await readConversationActionReferences(db, tenant, conversation.id,
        messages.filter((item: any) => item.role === 'USER').map((item: any) => item.id));
      return res.json({ conversationId: conversation.id, canProposeNative: reviewedNativeOperationsEnabled() && tenant.permissions.includes('action.create') && tenant.permissions.includes('recommendation.generate'), messages: messages.map((item: any) => ({
        ...item,
        metadata: { ...item.metadata, retryStalled: isStalledQuestion(item, data?.[0]?.id), nativeActionIds: item.role === 'USER' ? (references.get(item.id) ?? []) : [] },
      })) });
    } catch (error) {
      if (error instanceof TenantContextError) return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      return res.status(500).json({ error: 'Could not load Ellie conversation', code: 'ELLIE_CONVERSATION_MESSAGES_READ_FAILED' });
    }
  });

  router.post('/ellie', async (req: any, res) => {
    let pendingConversationId: string | null = null;
    let pendingOrganizationId: string | null = null;
    let pendingUserMessageId: string | null = null;
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'MISSING_PERMISSION',
          permission: 'recommendation.generate',
        });
      }

      pendingOrganizationId = tenant.organizationId;
      let message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : null;
      const retryMessageId = typeof req.body?.retryMessageId === 'string' ? req.body.retryMessageId : null;
      if (retryMessageId && !conversationId) return res.status(400).json({ error: 'conversationId is required to retry a message', code: 'ELLIE_RETRY_CONVERSATION_REQUIRED' });
      if (!message && !retryMessageId) return res.status(400).json({ error: 'message is required', code: 'MESSAGE_REQUIRED' });
      pendingConversationId = conversationId;
      let conversationHistory: Array<{ role: string; content: string }> = [];
      let visitAsked: VisitAsk | null = null;
      if (conversationId) {
        const { data: conversation, error: conversationError } = await db.from('ellie_conversations')
          .select('id').eq('id', conversationId).eq('organization_id', tenant.organizationId)
          .eq('actor_id', tenant.actorId).eq('status', 'ACTIVE').is('archived_at', null).maybeSingle();
        if (conversationError) throw conversationError;
        if (!conversation) return res.status(404).json({ error: 'Conversation not found', code: 'ELLIE_CONVERSATION_NOT_FOUND' });
        const { data: priorMessages, error: historyError } = await db.from('ellie_conversation_messages')
          .select('id,role,content,metadata').eq('organization_id', tenant.organizationId)
          .eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(40);
        if (historyError) throw historyError;
        // Only her very last message can be the question this one answers.
        const lastTurn = (priorMessages ?? []).find((item: any) => item.id !== retryMessageId);
        visitAsked = lastTurn?.role === 'ASSISTANT' && lastTurn.metadata?.visitAsk ? lastTurn.metadata.visitAsk : null;

        // Fetch the newest turns first, then restore chronological order. Apply a
        // character budget from newest to oldest so long-running conversations
        // retain their latest context instead of silently sending the first 40 turns.
        const eligibleHistory = (priorMessages ?? []).slice().reverse()
          .filter((item: any) => item.role !== 'USER' || item.metadata?.deliveryStatus === 'COMPLETED');
        let remainingHistoryCharacters = 24000;
        const boundedHistory: Array<{ role: string; content: string }> = [];
        for (const item of eligibleHistory.slice().reverse()) {
          if (remainingHistoryCharacters <= 0) break;
          const content = String(item.content);
          const boundedContent = content.length > remainingHistoryCharacters
            ? content.slice(-remainingHistoryCharacters)
            : content;
          boundedHistory.push({ role: String(item.role), content: boundedContent });
          remainingHistoryCharacters -= boundedContent.length;
        }
        conversationHistory = boundedHistory.reverse();
        if (retryMessageId) {
          const { data: failedMessage, error: retryReadError } = await db.from('ellie_conversation_messages')
            .select('id,role,content,metadata,created_at').eq('id', retryMessageId).eq('organization_id', tenant.organizationId)
            .eq('conversation_id', conversationId).eq('actor_id', tenant.actorId).eq('role', 'USER').maybeSingle();
          if (retryReadError) throw retryReadError;
          if (!failedMessage || (failedMessage.metadata?.deliveryStatus !== 'FAILED' && !isStalledQuestion(failedMessage, priorMessages?.[0]?.id))) {
            return res.status(409).json({ error: 'Check the conversation for a reply before retrying', code: 'ELLIE_MESSAGE_NOT_RETRYABLE' });
          }
          message = String(failedMessage.content);
          // Claim this exact attempt once, even if two devices retry together.
          const previous = failedMessage.metadata;
          let claim = db.from('ellie_conversation_messages')
            .update({ metadata: { ...previous, deliveryStatus: 'PENDING', retryStartedAt: new Date().toISOString() } })
            .eq('id', retryMessageId).eq('organization_id', tenant.organizationId).eq('conversation_id', conversationId)
            .eq('actor_id', tenant.actorId).eq('role', 'USER').eq('metadata->>deliveryStatus', previous.deliveryStatus);
          claim = previous.retryStartedAt ? claim.eq('metadata->>retryStartedAt', previous.retryStartedAt)
            : claim.is('metadata->>retryStartedAt', null);
          const { data: claimed, error: retryUpdateError } = await claim.select('id').maybeSingle();
          if (retryUpdateError) throw retryUpdateError;
          if (!claimed) return res.status(409).json({ error: 'This message has changed. Check the conversation.', code: 'ELLIE_MESSAGE_NOT_RETRYABLE' });
          pendingUserMessageId = retryMessageId;
          conversationHistory = conversationHistory.filter((item: any) => item.id !== retryMessageId);
        } else {
          const { data: savedUserMessage, error: saveUserError } = await db.from('ellie_conversation_messages').insert({
            organization_id: tenant.organizationId, conversation_id: conversationId,
            actor_id: tenant.actorId, role: 'USER', content: message,
            metadata: { deliveryStatus: 'PENDING' },
          }).select('id').single();
          if (saveUserError) throw saveUserError;
          pendingUserMessageId = savedUserMessage.id;
        }
        await db.from('ellie_conversations').update({ last_message_at: new Date().toISOString() })
          .eq('id', conversationId).eq('organization_id', tenant.organizationId);
      }

      // A funding request for an exact quote invokes the same tenant-scoped evidence reader
      // as Sales. Do not ask a model to infer a contract or cash amount, or send finance data
      // to an inference provider. Store only a neutral retrieval notice in history.
      const projectFunding=fundingIntent(message);
      if(projectFunding){
        res.set('Cache-Control','private, no-store');
        let reply:{summary:string;rationale:string};
        if(!canReadProjectFunding(tenant)){
          reply={summary:'Funding evidence is restricted to authorized business managers.',rationale:'Ask the owner to open the quote and review the project evidence.'};
        }else if(!projectFunding.reference){
          reply={summary:'Which quote should I check?',rationale:'Ask me about funding evidence for a single quote number, for example Q-0001.'};
        }else{
          try{reply=fundingSummary(await readProjectFundingEvidence(db,tenant,projectFunding.reference));}
          catch(error){
            const code=String((error as any)?.message??'');
            reply=code==='PROJECT_FINANCE_NOT_FOUND'?{summary:'I could not find that quote in this business.',rationale:'Check its quote number in Sales. I have not retrieved a funding pack.'}:{summary:'I could not retrieve all current project evidence.',rationale:'No funding amount or decision has been inferred. Try the quote’s funding-evidence section again.'};
          }
        }
        const inference={...reply,recommendationType:'NO_ACTION',confidence:1,evidenceUsed:[],targetResourceIds:[]};
        if(conversationId){
          const {error:saveError}=await db.from('ellie_conversation_messages').insert({organization_id:tenant.organizationId,conversation_id:conversationId,actor_id:null,role:'ASSISTANT',content:'Project funding evidence is private. Ask me again for the current authorized records, or open the quote in Sales.',metadata:{projectFundingLookup:true}});
          if(saveError)throw saveError;
          if(pendingUserMessageId){const {error:doneError}=await db.from('ellie_conversation_messages').update({metadata:{deliveryStatus:'COMPLETED',projectFundingLookup:true}}).eq('id',pendingUserMessageId).eq('organization_id',tenant.organizationId).eq('conversation_id',conversationId).eq('actor_id',tenant.actorId);if(doneError)throw doneError;}
        }
        return res.json({recommendation:null,inference,memoryCount:0,organizationId:tenant.organizationId,conversationId});
      }

      // Work with a form of its own opens that form, filled in. The person saves it.
      // What a named customer owes, or whether a payment is recorded, is read from the records in the same way.
      // So is a customer's whole story across the work areas, and what this business has turned on.
      // So is what each connected tool is doing, and who has written and is waiting for a reply.
      const changed = changesRequest(message), tool = changed ? null : toolRequest(message), reply = changed || tool ? null : replyRequest(message);
      const money = changed || tool || reply ? null : moneyRequest(message), whole = changed || tool || reply || money ? null : wholeRequest(message);
      const answered = changed ? await changesReply(db, tenant, changed) : tool ? await toolReply(db, tenant, tool) : reply ? await replyReply(db, tenant, reply)
        : money ? await withGaps(db, tenant, await moneyReply(db, tenant, money), ['COLLECTIONS'])
        : whole ? await withGaps(db, tenant, await wholeReply(db, tenant, whole), whole.job === 'AREA' ? [whole.area] : whole.job === 'FAULTS_AND_DEBTS' ? ['MONITORING', 'COLLECTIONS'] : ['STORY', 'DONE'].includes(whole.job) ? 'ALL' : []) : null;
      const wantedForm = answered ? null : formRequest(message);
      // A visit is booked against a job that is already open. What she still needs to know is asked for, never guessed.
      const wantedVisit = answered || wantedForm ? null : visitRequest(message)
        ?? (visitAsked && !businessQuestion(message) && !isAttentionQuestion(message) ? visitAnswer(message, visitAsked) : null);
      const canAsk = Boolean(conversationId && pendingUserMessageId);
      const bookVisit = wantedVisit && canAsk ? canProposeOperation(tenant, 'BOOK_SITE_VISIT') : null;
      const visited = wantedVisit ? await visitReply(db, tenant, wantedVisit, Boolean(bookVisit)) : null;
      if (answered || wantedForm || visited) {
        const { inference, openTools, restock, visit, visitAsk }: VisitReply = answered ?? visited ?? await formReply(db, tenant, wantedForm!);
        // Where the business allows it, the same order can go to a colleague for approval and Ellie saves the draft.
        const definition = visit ? bookVisit : restock && canAsk ? canProposeOperation(tenant, 'CREATE_PURCHASE_ORDER_DRAFT') : null;
        let actionProposals: EllieConversationActionProposal[] = [];
        if (definition) {
          try {
            const writer = createConversationActionProposalWriter(() => createRequestScopedSupabaseClient(bearer(req)),
              { organizationId: tenant.organizationId, actorId: tenant.actorId, conversationId: conversationId!, messageId: pendingUserMessageId! });
            await writer.writeProposal(definition, visit ?? restock!, tenant);
            actionProposals = writer.getProposals();
          } catch (error) { console.error('ELLIE_PROPOSAL_FAILED', error instanceof Error ? error.message : 'unknown'); }
          // Without a saved request there is nothing for a colleague to approve, so she must not say there is.
          if (visit && !actionProposals.length) { inference.summary = 'I couldn’t save that visit request.'; inference.rationale = 'Nothing was booked. Ask me again in a moment, or open the job and book it there.'; }
        }
        if (conversationId) {
          const { error: saveError } = await db.from('ellie_conversation_messages').insert({
            organization_id: tenant.organizationId, conversation_id: conversationId, actor_id: null, role: 'ASSISTANT',
            content: [inference.summary, inference.rationale].filter(Boolean).join('\n\n'),
            metadata: { evidenceUsed: inference.evidenceUsed, attentionList: true, openTools, ...(visitAsk ? { visitAsk } : {}) },
          });
          if (saveError) throw saveError;
          if (pendingUserMessageId) {
            const { error: doneError } = await db.from('ellie_conversation_messages').update({ metadata: { deliveryStatus: 'COMPLETED', ...(wantedForm?.job === 'ADD_CUSTOMER' ? {} : { attentionList: true }) } })
              .eq('id', pendingUserMessageId).eq('organization_id', tenant.organizationId).eq('conversation_id', conversationId).eq('actor_id', tenant.actorId);
            if (doneError) throw doneError;
          }
        }
        return res.json({ recommendation: null, inference, memoryCount: 0, organizationId: tenant.organizationId, conversationId, openTools, ...(actionProposals.length ? { actionProposals } : {}) });
      }

      // Questions the records can answer exactly never go to a model.
      const recordQuestion = businessQuestion(message);
      if (recordQuestion || isAttentionQuestion(message)) {
        const inference = recordQuestion ? await businessAnswer(db, tenant, recordQuestion) : await attentionReply(db, tenant);
        if (conversationId) {
          const { error: saveError } = await db.from('ellie_conversation_messages').insert({
            organization_id: tenant.organizationId, conversation_id: conversationId, actor_id: null, role: 'ASSISTANT',
            content: [inference.summary, inference.rationale].filter(Boolean).join('\n\n'),
            metadata: { evidenceUsed: inference.evidenceUsed, attentionList: true },
          });
          if (saveError) throw saveError;
          if (pendingUserMessageId) {
            const { error: doneError } = await db.from('ellie_conversation_messages')
              .update({ metadata: { deliveryStatus: 'COMPLETED', attentionList: true } })
              .eq('id', pendingUserMessageId).eq('organization_id', tenant.organizationId)
              .eq('conversation_id', conversationId).eq('actor_id', tenant.actorId);
            if (doneError) throw doneError;
          }
        }
        return res.json({ recommendation: null, inference, memoryCount: 0, organizationId: tenant.organizationId, conversationId });
      }

      const lookupIntent = req.body?.recordLinks === true ? conversationRecordLookup(message) : null;
      if (lookupIntent) {
        const result = scopeRecordLookup(lookupIntent, await lookupRecords(db, tenant, lookupIntent).catch(() => ({ results: [], partial: true })));
        const inference = recordLookupReply(lookupIntent, result);
        if (conversationId) {
          // Store only canonical references, not record fields or a model-written
          // narrative. History rechecks the caller's current read authority.
          const { error: saveError } = await db.from('ellie_conversation_messages').insert({
            organization_id: tenant.organizationId, conversation_id: conversationId,
            actor_id: null, role: 'ASSISTANT',
            content: [inference.summary, inference.rationale].filter(Boolean).join('\n\n'),
            metadata: { evidenceUsed: inference.evidenceUsed, recordLookup: true },
          });
          if (saveError) throw saveError;
          if (pendingUserMessageId) {
            const { error: doneError } = await db.from('ellie_conversation_messages')
              .update({ metadata: { deliveryStatus: 'COMPLETED', recordLookup: true } })
              .eq('id', pendingUserMessageId).eq('organization_id', tenant.organizationId)
              .eq('conversation_id', conversationId).eq('actor_id', tenant.actorId);
            if (doneError) throw doneError;
          }
        }
        // Stateless callers still receive the same canonical typed records.
        const sources = result.results.filter(item => inference.evidenceUsed.includes(recordLookupReference(item))).map(workspaceRecordSource);
        return res.json({ recommendation: null, inference, sources, memoryCount: 0, organizationId: tenant.organizationId, conversationId });
      }

      let connectionEvidenceUnavailable = false;
      const previousQuestion = conversationHistory.filter(item => item.role === 'USER').at(-1)?.content ?? '';
      const [queue, organizationSnapshot, operationalDigest, checkedToolGuidance, tools, wholeBusiness] = await Promise.all([
        loadQueue(db, tenant.organizationId, tenant.permissions),
        loadOrganizationSnapshot(db, tenant.organizationId, tenant.permissions),
        loadOperationalDigest(db, tenant.organizationId, tenant.permissions, tenant.operatingContext.capabilities, tenant.actorId,
          () => { connectionEvidenceUnavailable = true; }),
        loadConversationToolGuidance(db, tenant.organizationId, tenant.operatingContext.capabilities, tenant.permissions),
        loadEllieToolContext(db, tenant, message, previousQuestion),
        loadWholeBusiness(db, tenant, message, previousQuestion).catch(() => ({ status: 'NOT_CHECKED' as const })),
      ]);
      const connectedToolGuidance = connectionEvidenceUnavailable
        ? { rule: checkedToolGuidance.rule, status: 'UNAVAILABLE' as const, workAreas: [],
            reason: 'Connection readiness could not be checked. Do not assume tools are disconnected or ready.' }
        : checkedToolGuidance;
      const resourceIds = [
        ...(queue.situations ?? []).flatMap((s: any) => [s.customer_id, s.site_id, s.asset_id].filter(Boolean)),
        ...(operationalDigest.customers ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.sites ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.assets ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.nativeEvidence??[]).flatMap(item=>item.resourceId?[item.resourceId]:[]),
      ];
      // Ellie also brings her latest patterns about the business to every conversation,
      // not only the ones whose words match the question.
      const memories = tenant.permissions.includes('recommendation.read')
        ? await loadTenantEllieMemories(db, tenant.organizationId, message, { resourceIds: [...new Set(resourceIds)] })
          .then(async matched => [...matched, ...(await loadTenantEllieMemories(db, tenant.organizationId, '', { limit: 6 }).catch(() => []))
            .filter(item => !matched.some(match => match.id === item.id))].slice(0, 12))
        : [];
      // How the business is doing (migration 247) and the work Ellie has already proposed.
      // Either can be missing; the conversation continues without them.
      const { businessPulse, ellieProposals } = await (async () => {
        try {
          const [pulseResult, proposalResult] = await Promise.all([
            db.rpc('ellie_business_pulse', { p_organization_id: tenant.organizationId }),
            tenant.permissions.includes('recommendation.read')
              ? db.from('ellie_initiatives').select('title,summary,next_action,severity,status,capability_key,last_detected_at')
                .eq('organization_id', tenant.organizationId).in('status', ['OPEN', 'IN_PROGRESS', 'BLOCKED'])
                .order('priority_score', { ascending: false }).order('last_detected_at', { ascending: false }).limit(8)
              : Promise.resolve({ data: [], error: null }),
          ]);
          return {
            businessPulse: pulseResult?.error || !pulseResult?.data ? { unavailable: true } : pulseResult.data,
            ellieProposals: proposalResult?.error ? [] : (proposalResult?.data ?? []),
          };
        } catch {
          return { businessPulse: { unavailable: true }, ellieProposals: [] as unknown[] };
        }
      })();
      const context = buildCanonicalEllieContext(
        tenant,
        queue,
        memories,
        organizationSnapshot,
        operationalDigest,
      );
      const promptWithHistory = conversationHistory.length
        ? 'Previous messages in this same conversation (oldest first):\n' +
          conversationHistory.map((item) => (item.role === 'USER' ? 'User: ' : 'Ellie: ') + item.content).join('\n') +
          '\nCurrent user message: ' + message
        : message;
      // This endpoint is conversation-only. Keep model inference separate from
      // governed proposal/execution routes: a grounded target is a reference,
      // not consent to publish a recommendation or create operational work.
      const rawInference = await infer(promptWithHistory, JSON.stringify({
        ...context,
        wholeBusiness,
        workspaceTools: tools.workspaceTools,
        connectedToolGuidance,
        businessPulse,
        ellieProposals,
      }), undefined, await ellieInferenceOptions(db,tenant.organizationId));
      const inference = normalizeInferenceForConversation(rawInference);
      dropUnknownInferenceReferences(inference, context);
      validateInferenceAgainstContext(inference, context);
      inference.evidenceUsed = citeMentionedMonitoringAlerts(
        inference.evidenceUsed, inference.summary + '\n' + inference.rationale, context.evidence,
      );

      if (conversationId) {
        const assistantText = inference.summary + '\n\n' + inference.rationale;
        const { error: saveAssistantError } = await db.from('ellie_conversation_messages').insert({
          organization_id: tenant.organizationId, conversation_id: conversationId,
          actor_id: null, role: 'ASSISTANT', content: assistantText,
          metadata: {
            evidenceUsed: inference.evidenceUsed,
            memoryCount: memories.length,
            targetSituationId: inference.targetSituationId ?? null,
            openTools: tools.openTools,
          },
        });
        if (saveAssistantError) throw saveAssistantError;
        if (pendingUserMessageId) await db.from('ellie_conversation_messages').update({ metadata: { deliveryStatus: 'COMPLETED' } }).eq('id', pendingUserMessageId).eq('organization_id', tenant.organizationId);
        await db.from('ellie_conversations').update({ last_message_at: new Date().toISOString() })
          .eq('id', conversationId).eq('organization_id', tenant.organizationId);
      }
      return res.json({
        recommendation: null,
        inference,
        openTools: tools.openTools,
        memoryCount: memories.length,
        organizationId: tenant.organizationId,
        conversationId,
      });
    } catch (error) {
      if (pendingUserMessageId && pendingOrganizationId && pendingConversationId) {
        try { await db.from('ellie_conversation_messages').update({ metadata: { deliveryStatus: 'FAILED' } }).eq('id', pendingUserMessageId).eq('organization_id', pendingOrganizationId).eq('conversation_id', pendingConversationId); } catch { /* Keep the original inference error. */ }
      }
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Ellie inference failed';
      if (message.startsWith('ELLIE_')) {
        return res.status(502).json({ error: 'Ellie produced an inference that failed canonical validation', code: message });
      }
      // Provider configuration and provider availability are reported as safe,
      // actionable codes. The provider's own message, key names and upstream
      // body are never returned to the caller.
      const providerFailure = ellieProviderErrorResponse(error);
      if (providerFailure.body.code !== 'ELLIE_INFERENCE_FAILED') {
        console.warn('[ellie] inference provider failure', { code: providerFailure.body.code });
        return res.status(providerFailure.status).json(providerFailure.body);
      }
      console.error(JSON.stringify({ event: 'ellie_inference_failed' }));
      return res.status(500).json({ error: 'Ellie could not finish this reply. Please try again.', code:'ELLIE_RESPONSE_FAILED' });
    }
  });

  // Explicit action flow. Ordinary conversation above never writes a shared
  // record and never exposes a mutation tool. A proposal is created only when
  // the reader explicitly asks for one, and the caller's authority is
  // re-checked immediately before any proposal can be saved.
  router.post('/ellie/proposals', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('recommendation.generate')) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'MISSING_PERMISSION',
          permission: 'recommendation.generate',
        });
      }

      if(!reviewedNativeOperationsEnabled())return res.status(503).json({error:'Ellie can’t prepare new approval requests here yet. You can still use the relevant business area.',code:'ELLIE_REQUEST_ROLLOUT_PAUSED'});
      const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : '';
      const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId : '';
      if (!UUID.test(conversationId) || !UUID.test(messageId)) {
        return res.status(400).json({
          error: 'A conversation and message are required',
          code: 'ELLIE_PROPOSAL_INPUT_INVALID',
        });
      }

      const { data: conversation, error: conversationError } = await db.from('ellie_conversations')
        .select('id').eq('id', conversationId).eq('organization_id', tenant.organizationId)
        .eq('actor_id', tenant.actorId).eq('status', 'ACTIVE').is('archived_at', null).maybeSingle();
      if (conversationError) throw conversationError;
      if (!conversation) return res.status(404).json({ error: 'Conversation not found', code: 'ELLIE_CONVERSATION_NOT_FOUND' });

      const { data: sourceMessage, error: messageError } = await db.from('ellie_conversation_messages')
        .select('id,role,content,metadata').eq('id', messageId).eq('organization_id', tenant.organizationId)
        .eq('conversation_id', conversation.id).eq('actor_id', tenant.actorId).eq('role', 'USER').maybeSingle();
      if (messageError) throw messageError;
      if (!sourceMessage) return res.status(404).json({ error: 'Message not found', code: 'ELLIE_MESSAGE_NOT_FOUND' });
      if (sourceMessage.metadata?.recordLookup === true || sourceMessage.metadata?.attentionList === true || conversationRecordLookup(String(sourceMessage.content))) {
        return res.status(409).json({ error: 'This was a record lookup, not a request to make a change.', code: 'ELLIE_LOOKUP_READ_ONLY' });
      }
      if (sourceMessage.metadata?.deliveryStatus !== 'COMPLETED') {
        return res.status(409).json({
          error: 'Wait for Ellie’s reply before asking for a request',
          code: 'ELLIE_MESSAGE_NOT_READY',
        });
      }

      const { data: priorMessages, error: historyError } = await db.from('ellie_conversation_messages')
        .select('id,role,content,metadata').eq('organization_id', tenant.organizationId)
        .eq('conversation_id', conversation.id).order('created_at', { ascending: false }).limit(40);
      if (historyError) throw historyError;

      // Fetch the newest turns first, then restore chronological order. Apply a
      // character budget from newest to oldest so long-running conversations
      // retain their latest context instead of silently sending the first 40 turns.
      const eligibleHistory = (priorMessages ?? []).slice().reverse()
        .filter((item: any) => item.role !== 'USER' || item.metadata?.deliveryStatus === 'COMPLETED');
      let remainingHistoryCharacters = 24000;
      const boundedHistory: Array<{ role: string; content: string }> = [];
      for (const item of eligibleHistory.slice().reverse()) {
        if (remainingHistoryCharacters <= 0) break;
        const content = String(item.content);
        const boundedContent = content.length > remainingHistoryCharacters
          ? content.slice(-remainingHistoryCharacters)
          : content;
        boundedHistory.push({ role: String(item.role), content: boundedContent });
        remainingHistoryCharacters -= boundedContent.length;
      }
      const conversationHistory = boundedHistory.reverse();

      const [queue, organizationSnapshot, operationalDigest] = await Promise.all([
        loadQueue(db, tenant.organizationId, tenant.permissions),
        loadOrganizationSnapshot(db, tenant.organizationId, tenant.permissions),
        loadOperationalDigest(db, tenant.organizationId, tenant.permissions, tenant.operatingContext.capabilities, tenant.actorId),
      ]);
      const resourceIds = [
        ...(queue.situations ?? []).flatMap((s: any) => [s.customer_id, s.site_id, s.asset_id].filter(Boolean)),
        ...(operationalDigest.customers ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.sites ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.assets ?? []).map((r: any) => String(r.id)),
        ...(operationalDigest.nativeEvidence ?? []).flatMap((item: any) => item.resourceId ? [item.resourceId] : []),
      ];
      const memories = tenant.permissions.includes('recommendation.read')
        ? await loadTenantEllieMemories(db, tenant.organizationId, String(sourceMessage.content), {
            resourceIds: [...new Set(resourceIds)],
          })
        : [];
      const context = buildCanonicalEllieContext(
        tenant,
        queue,
        memories,
        organizationSnapshot,
        operationalDigest,
      );
      const promptWithHistory = conversationHistory.length
        ? 'Previous messages in this same conversation (oldest first):\n' +
          conversationHistory.map((item) => (item.role === 'USER' ? 'User: ' : 'Ellie: ') + item.content).join('\n') +
          '\nCurrent user message: ' + sourceMessage.content
        : String(sourceMessage.content);

      // The writer is bound to the caller's own identity and to this message, so
      // the ledger records who asked and where it came from. It writes only the
      // immutable Action ledger; it never performs a domain effect.
      const proposalWriter = createConversationActionProposalWriter(
        () => createRequestScopedSupabaseClient(bearer(req)),
        {
          organizationId: tenant.organizationId,
          actorId: tenant.actorId,
          conversationId: conversation.id,
          messageId: sourceMessage.id,
        },
      );
      const operationContext = {
        organizationId: tenant.organizationId,
        actorId: tenant.actorId,
        permissions: new Set(tenant.permissions),
      };
      const registry = createEllieConversationOperationRegistry(tenant, async () => {
        const current = await resolver.resolve({
          accessToken: bearer(req),
          organizationId: tenant.organizationId,
          correlationId: tenant.correlationId,
          requestId: tenant.requestId,
          source: 'api',
        });
        if (!current.permissions.includes('recommendation.generate')) throw new Error('ELLIE_CURRENT_AUTHORITY_CHANGED');
        const owned = await db.from('ellie_conversations').select('id').eq('id', conversation.id)
          .eq('organization_id', current.organizationId).eq('actor_id', current.actorId)
          .eq('status', 'ACTIVE').is('archived_at', null).maybeSingle();
        if (owned.error || !owned.data) throw new Error('ELLIE_CONVERSATION_UNAVAILABLE');
        return current;
      }, proposalWriter.writeProposal,
      // Switched-on tools that only read, from apps this business connected (MCP).
      await loadEllieConnectedAppTools(db, tenant.organizationId, tenant.actorId).catch(() => []));

      await askEllieStructured(promptWithHistory, JSON.stringify(context), {
        registry,
        context: operationContext,
      },await ellieInferenceOptions(db,tenant.organizationId));

      const nativeActionProposals = proposalWriter.getProposals();
      return res.json({
        organizationId: tenant.organizationId,
        conversationId: conversation.id,
        messageId: sourceMessage.id,
        nativeActionProposals,
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      if (error instanceof CapabilityInvocationError) {
        return res.status(error.code === 'CAPABILITY_PERMISSION_REQUIRED' ? 403 : 422).json({
          error: 'This operation is not available with your current access.',
          code: error.code,
        });
      }
      const message = error instanceof Error ? error.message : 'Ellie inference failed';
      if (message.startsWith('ELLIE_')) {
        return res.status(502).json({ error: 'Ellie could not prepare that request.', code: message });
      }
      // Provider configuration and provider availability are reported as safe,
      // actionable codes. The provider's own message, key names and upstream
      // body are never returned to the caller.
      const providerFailure = ellieProviderErrorResponse(error);
      if (providerFailure.body.code !== 'ELLIE_INFERENCE_FAILED') {
        console.warn('[ellie] inference provider failure', { code: providerFailure.body.code });
        return res.status(providerFailure.status).json(providerFailure.body);
      }
      console.error(JSON.stringify({ event: 'ellie_proposal_failed' }));
      return res.status(500).json({ error: 'Ellie could not prepare that request. Please try again.', code: 'ELLIE_PROPOSAL_FAILED' });
    }
  });

  router.post('/ellie/memories/:memoryId/promote-pattern', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('knowledge.manage')) {
        return res.status(403).json({
          error: 'Forbidden',
          code: 'MISSING_PERMISSION',
          permission: 'knowledge.manage',
        });
      }

      const { error: promotionError } = await db.rpc('promote_ellie_memory_to_pattern', {
        p_organization_id: tenant.organizationId,
        p_actor_id: tenant.actorId,
        p_memory_id: String(req.params.memoryId),
        p_correlation_id: tenant.correlationId,
      });
      if (promotionError) throw promotionError;

      return res.json({
        ok: true,
        memoryId: String(req.params.memoryId),
        knowledgeType: 'PATTERN',
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      // Supabase/PostgREST errors are plain objects, not always Error instances.
      // Preserve only the structured message needed to map known domain errors.
      const databaseError = error && typeof error === 'object' ? error as { message?: unknown } : undefined;
      const message = error instanceof Error ? error.message
        : typeof databaseError?.message === 'string' ? databaseError.message
        : 'Failed to promote Ellie memory';
      const known = new Set([
        'ELLIE_MEMORY_NOT_FOUND',
        'ELLIE_MEMORY_NOT_ACTIVE',
        'ELLIE_MEMORY_ALREADY_CLASSIFIED',
        'ELLIE_PATTERN_EVIDENCE_INSUFFICIENT',
        'ELLIE_PATTERN_CONTRADICTED',
        'ELLIE_PATTERN_EVIDENCE_WEAK',
        'ELLIE_PATTERN_PROVENANCE_INSUFFICIENT',
      ]);
      if (message === 'ELLIE_KNOWLEDGE_MANAGE_PERMISSION_REQUIRED') {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION', permission: 'knowledge.manage' });
      }
      if (known.has(message)) return res.status(409).json({ error: message, code: message });
      return res.status(500).json({ error: message, code: 'ELLIE_MEMORY_PROMOTION_FAILED' });
    }
  });

  router.post('/ellie/:recommendationId/feedback', async (req: any, res) => {
    try {
      const tenant = await resolver.resolve({
        accessToken: bearer(req),
        organizationId: req.header('x-organization-id') || undefined,
        correlationId: req.header('x-correlation-id') || crypto.randomUUID(),
        requestId: req.id || crypto.randomUUID(),
        source: 'api',
      });

      if (!tenant.permissions.includes('recommendation.read') ||
          !tenant.permissions.includes('verification.write')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }

      const outcome = String(req.body?.outcome ?? '').toUpperCase();
      if (!['ACCEPTED', 'REJECTED', 'VERIFIED', 'FAILED', 'SUPERSEDED'].includes(outcome)) {
        return res.status(400).json({ error: 'Invalid learning outcome', code: 'INVALID_OUTCOME' });
      }

      const recommendationId = String(req.params.recommendationId);
      const verificationId = req.body?.verificationId ? String(req.body.verificationId) : null;
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (!uuidPattern.test(recommendationId)) {
        return res.status(400).json({ error: 'recommendationId must be a UUID', code: 'INVALID_RECOMMENDATION_ID' });
      }
      if (verificationId && !uuidPattern.test(verificationId)) {
        return res.status(400).json({ error: 'verificationId must be a UUID', code: 'INVALID_VERIFICATION_ID' });
      }
      if ((outcome === 'VERIFIED' || outcome === 'FAILED') && !verificationId) {
        return res.status(400).json({
          error: 'A verificationId is required for verified learning outcomes',
          code: 'VERIFICATION_REQUIRED',
        });
      }

      const { data, error } = await db.rpc('record_ellie_feedback', {
        p_organization_id: tenant.organizationId,
        p_actor_id: tenant.actorId,
        p_recommendation_id: recommendationId,
        p_verification_id: verificationId,
        p_outcome: outcome,
        p_details: { result: req.body?.result ?? null },
        p_correlation_id: tenant.correlationId,
      });
      if (error) throw error;

      const result = Array.isArray(data) ? data[0] : data;
      return res.json({
        ok: true,
        recommendationId,
        outcome,
        duplicate: Boolean(result?.duplicate),
        memoryId: result?.memory_id ?? null,
      });
    } catch (error) {
      if (error instanceof TenantContextError) {
        return res.status(error.code === 'UNAUTHENTICATED' ? 401 : 403).json({ error: error.message, code: error.code });
      }
      // Supabase/PostgREST errors are plain objects rather than Error instances.
      // Preserve their structured database message so domain errors are mapped to
      // client responses instead of being flattened into an opaque HTTP 500.
      const databaseError = error && typeof error === 'object' ? error as {
        message?: unknown; details?: unknown; hint?: unknown; code?: unknown;
      } : undefined;
      const message = [
        error instanceof Error ? error.message : undefined,
        typeof databaseError?.message === 'string' ? databaseError.message : undefined,
        typeof databaseError?.details === 'string' ? databaseError.details : undefined,
        typeof databaseError?.hint === 'string' ? databaseError.hint : undefined,
      ].filter(Boolean).join(' ');
      const normalizedMessage = message || 'Failed to record Ellie feedback';
      if (normalizedMessage.includes('ELLIE_FEEDBACK_PERMISSION_REQUIRED')) {
        return res.status(403).json({ error: 'Forbidden', code: 'MISSING_PERMISSION' });
      }
      if (normalizedMessage.includes('ELLIE_RECOMMENDATION_NOT_FOUND')) {
        return res.status(404).json({ error: 'Recommendation not found', code: message });
      }
      if (normalizedMessage.includes('ELLIE_VERIFICATION_OUTCOME_EVIDENCE_REQUIRED') ||
          normalizedMessage.includes('VERIFICATION_OUTCOME_EVIDENCE_REQUIRED')) {
        return res.status(422).json({
          error: 'Verification outcome evidence is required',
          code: 'VERIFICATION_OUTCOME_EVIDENCE_REQUIRED',
        });
      }
      if (normalizedMessage.includes('ELLIE_VERIFICATION_REQUIRED') ||
          normalizedMessage.includes('ELLIE_LEARNING_RESOURCE_SCOPE_INVALID')) {
        return res.status(422).json({ error: normalizedMessage, code: normalizedMessage });
      }
      if (normalizedMessage.includes('ELLIE_VERIFICATION_') ||
          normalizedMessage.includes('ELLIE_RECOMMENDATION_ALREADY_FINALIZED') ||
          normalizedMessage.includes('ELLIE_LEARNING_OUTCOME_INVALID')) {
        return res.status(409).json({ error: normalizedMessage, code: normalizedMessage });
      }
      const databaseCode = typeof databaseError?.code === 'string' ? databaseError.code : undefined;
      console.error(JSON.stringify({ event: 'ellie_feedback_failed', databaseCode }));
      return res.status(500).json({ error: 'Failed to record Ellie feedback', code: 'ELLIE_FEEDBACK_FAILED' });
    }
  });

  return router;
}

export default createEllieRouter;
