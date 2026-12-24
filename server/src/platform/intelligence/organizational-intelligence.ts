import type { TenantContext } from '../tenant/context.js';
import type {
  EllieMemory,
  EllieOrganizationSnapshot,
  EllieOperationalDigest,
  EllieOrganizationalIntelligence,
} from 'enerlectra-core/domain/intelligence/ellie-context.js';

type BuildInput = {
  tenant: TenantContext;
  memories: EllieMemory[];
  organizationSnapshot?: EllieOrganizationSnapshot;
  operationalDigest?: EllieOperationalDigest;
  now?: Date;
};

function countEvidence(digest: EllieOperationalDigest | undefined, prefix: string): number | null {
  if (!digest) return null;
  return digest.recentEvidence.filter((item) => item.type.startsWith(prefix)).length;
}

function claimState(memory: EllieMemory): EllieOrganizationalIntelligence['knowledgeClaims'][number]['epistemicState'] {
  if (Number(memory.contradictionCount ?? 0) > 0) return 'CONTESTED';
  const knowledgeType = memory.knowledgeType ?? 'OUTCOME';
  if (knowledgeType === 'PATTERN') return 'REPEATED_PATTERN';
  if (knowledgeType === 'OUTCOME') return 'OUTCOME_EVIDENCED';
  return 'EVIDENCE_BACKED_CLAIM';
}

function toClaim(memory: EllieMemory): EllieOrganizationalIntelligence['knowledgeClaims'][number] {
  return {
    id: memory.id,
    knowledgeType: memory.knowledgeType ?? 'OUTCOME',
    scopeKey: memory.scopeKey,
    statement: memory.statement,
    evidenceRefs: Array.isArray(memory.evidenceRefs) ? memory.evidenceRefs.map(String) : [],
    resourceRefs: Array.isArray(memory.resourceRefs) ? memory.resourceRefs.map(String) : [],
    confidence: Number.isFinite(Number(memory.confidence)) ? Number(memory.confidence) : 0,
    evidenceStrength: Number.isFinite(Number(memory.evidenceStrength)) ? Number(memory.evidenceStrength) : 0,
    occurrenceCount: Number.isFinite(Number(memory.occurrenceCount)) ? Number(memory.occurrenceCount) : 0,
    contradictionCount: Number.isFinite(Number(memory.contradictionCount)) ? Number(memory.contradictionCount) : 0,
    lastConfirmedAt: memory.lastConfirmedAt,
    validFrom: memory.validFrom,
    validUntil: memory.validUntil,
    epistemicState: claimState(memory),
  };
}

/** Compile a permission-scoped, explainable view; missing access is a blind spot, never zero. */
export function buildOrganizationalIntelligence(input: BuildInput): EllieOrganizationalIntelligence {
  const { tenant, memories, organizationSnapshot, operationalDigest } = input;
  const now = input.now ?? new Date();
  const permissions = new Set(tenant.permissions ?? []);
  const knowledgeAccess = permissions.has('recommendation.read');
  const claims = knowledgeAccess ? memories.map(toClaim) : [];
  const byKnowledgeType: Record<string, number> = {};
  for (const claim of claims) byKnowledgeType[claim.knowledgeType] = (byKnowledgeType[claim.knowledgeType] ?? 0) + 1;

  const observationAccess = permissions.has('observation.read');
  const eventAccess = permissions.has('event.read');
  const situationAccess = permissions.has('situation.read');
  const workAccess = permissions.has('work.read');
  const customerAccess = permissions.has('customer.read');
  const siteAccess = permissions.has('site.read');
  const assetAccess = permissions.has('asset.read');
  const observationCount = observationAccess ? countEvidence(operationalDigest, 'OBSERVATION:') : null;
  const eventCount = eventAccess ? countEvidence(operationalDigest, 'EVENT:') : null;
  const actionResultCount = workAccess ? countEvidence(operationalDigest, 'ACTION_ATTEMPT_RESULT') : null;
  const contestedClaims = claims.filter((claim) => claim.epistemicState === 'CONTESTED');

  const knownUnknowns: string[] = [];
  if (!tenant.operatingContext?.profileId) knownUnknowns.push('No active organisation operating profile is configured; business context may be incomplete.');
  if (!(tenant.operatingContext?.capabilities ?? []).length) knownUnknowns.push('No enabled platform capabilities are present in the current organisation context.');
  if (!situationAccess) knownUnknowns.push('Situation records are outside the current actor’s read permissions; open-situation count is unknown, not zero.');
  if (!workAccess) knownUnknowns.push('Work and action records are outside the current actor’s read permissions; work and action counts are unknown, not zero.');
  if (!customerAccess) knownUnknowns.push('Customer records are outside the current actor’s read permissions; customer count is unknown, not zero.');
  if (!siteAccess) knownUnknowns.push('Site records are outside the current actor’s read permissions; site count is unknown, not zero.');
  if (!assetAccess) knownUnknowns.push('Asset records are outside the current actor’s read permissions; asset count is unknown, not zero.');
  if (!observationAccess) knownUnknowns.push('Source observations are not visible to this actor; incoming evidence coverage is incomplete.');
  else if (!operationalDigest) knownUnknowns.push('The canonical evidence digest was not included in this observation; observation volume is unknown.');
  else if (observationCount === 0) knownUnknowns.push('No recent canonical observations were available in the current evidence window.');
  if (!eventAccess) knownUnknowns.push('Normalized events are not visible to this actor; the organisation timeline may be incomplete.');
  else if (!operationalDigest) knownUnknowns.push('The canonical evidence digest was not included in this observation; event volume is unknown.');
  else if (eventCount === 0) knownUnknowns.push('No recent normalized events were available in the current evidence window.');
  if (!knowledgeAccess) knownUnknowns.push('Organisational knowledge claims are outside the current actor’s read permissions.');
  else if (!claims.length) knownUnknowns.push('No active organisational knowledge claims were retrieved for this context.');
  if (!claims.some((claim) => claim.knowledgeType === 'PATTERN')) knownUnknowns.push('No repeated operational pattern has been formally promoted through the evidence and governance threshold.');
  if (contestedClaims.length) knownUnknowns.push('Some active knowledge claims have verified counter-evidence and must be treated as contested.');

  for(const source of operationalDigest?.nativeCoverage??[]){
    const label=source.sourceKey==='COMMISSIONING_EQUIPMENT'?'equipment acceptance':source.capabilityKey.toLowerCase().replaceAll('_',' ');
    if(source.visibility==='UNAVAILABLE')knownUnknowns.push('The '+label+' records could not be loaded. Their current status is unknown.');
    if(source.visibility==='RESTRICTED')knownUnknowns.push('Access to '+label+' records is restricted.');
    if(source.visibility==='VISIBLE'&&source.truncated)knownUnknowns.push('Only the latest '+source.sampledRecords+' '+label+' records are included. This is not the full history.');
    if(source.visibility==='VISIBLE'&&source.totalRecords===null)knownUnknowns.push('The total number of '+label+' records was not available.');
  }

  const profile = tenant.operatingContext;
  return {
    generatedAt: now.toISOString(),
    organizationId: tenant.organizationId,
    organizationProfile: {
      profileId: profile?.profileId ?? null,
      name: profile?.profileName ?? null,
      configuration: profile?.profileConfiguration ?? {},
      enabledCapabilities: [...(profile?.capabilities ?? [])],
      capabilityStatuses: profile?.capabilityStatuses ?? {},
      capabilityConfiguration: profile?.capabilityConfiguration ?? {},
      policies: profile?.policies ?? {},
    },
    operationalPosture: organizationSnapshot ?? null,
    evidenceCoverage: {
      observationAccess, eventAccess, knowledgeAccess, situationAccess, workAccess, customerAccess, siteAccess, assetAccess,
      observationCount, eventCount, actionResultCount,
      nativeSources: operationalDigest?.nativeCoverage??[],
      activeSituationCount: situationAccess ? (organizationSnapshot?.openSituationCount ?? null) : null,
      activeWorkCount: workAccess ? (organizationSnapshot?.openWorkItemCount ?? null) : null,
    },
    learningSummary: {
      totalClaims: claims.length,
      byKnowledgeType,
      contestedClaims: contestedClaims.length,
      repeatedPatterns: claims.filter((claim) => claim.epistemicState === 'REPEATED_PATTERN').length,
      outcomeRecords: claims.filter((claim) => claim.epistemicState === 'OUTCOME_EVIDENCED').length,
    },
    knowledgeClaims: claims,
    contestedClaims,
    knownUnknowns,
  };
}
