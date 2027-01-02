export type EllieKnowledgeType =
  | 'FACT'
  | 'PROCEDURE'
  | 'POLICY'
  | 'PATTERN'
  | 'PREFERENCE'
  | 'OUTCOME';

export interface EllieEvidence {
  id: string;
  type: string;
  summary?: string;
  occurredAt?: string;
  resourceId?: string;
  evidenceStrength?: number;
  provenance?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface EllieSituation {
  id: string;
  status: string;
  title?: string;
  severity?: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
}

export interface EllieRecommendation {
  id: string;
  situationId?: string;
  summary?: string;
  rationale?: string;
  metadata?: Record<string, unknown>;
}

export interface EllieMemory {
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
  lastConfirmedAt?: string;
  validFrom?: string;
  validUntil?: string;
  status?: string;
}

export interface EllieWorkItem {
  id: string;
  situationId?: string;
  status: string;
  type?: string;
  metadata?: Record<string, unknown>;
}

export interface EllieOrganizationSnapshot {
  customerCount: number | null;
  siteCount: number | null;
  assetCount: number | null;
  openSituationCount: number | null;
  openWorkItemCount: number | null;
  activeActionCount: number | null;
  unresolvedHighSeverityCount?: number | null;
  overdueWorkItemCount?: number | null;
  unassignedWorkItemCount?: number | null;
  oldestOpenSituationAt?: string | null;
}

export interface EllieNativeCoverage {
  sourceKey: string;
  capabilityKey: string;
  visibility: 'VISIBLE' | 'RESTRICTED' | 'NOT_ENABLED' | 'UNAVAILABLE';
  totalRecords: number | null;
  sampledRecords: number;
  sampleLimit: number;
  truncated: boolean;
}

export interface EllieOperationalDigest {
  customers?: Array<Record<string, unknown>>;
  sites?: Array<Record<string, unknown>>;
  assets?: Array<Record<string, unknown>>;
  recentEvidence?: EllieEvidence[];
  nativeEvidence?: EllieEvidence[];
  nativeCoverage?: EllieNativeCoverage[];
  activeExceptions?: EllieSituation[];
  operationalHistory?: EllieEvidence[];
  workspaceCapabilities?: Array<Record<string, unknown>>;
  workspaceConnections?: Array<Record<string, unknown>>;
  workspaceConnectionVisibility?: 'VISIBLE' | 'RESTRICTED';
  recentDocumentAnalyses?: Array<Record<string, unknown>>;
  availableResourceTypes: string[];
}

export interface EllieKnowledgeClaimView {
  id: string;
  knowledgeType: EllieKnowledgeType;
  scopeKey: string;
  statement: string;
  evidenceRefs: string[];
  resourceRefs: string[];
  confidence: number;
  evidenceStrength: number;
  occurrenceCount: number;
  contradictionCount: number;
  lastConfirmedAt?: string;
  validFrom?: string;
  validUntil?: string;
  epistemicState: 'CONTESTED' | 'REPEATED_PATTERN' | 'OUTCOME_EVIDENCED' | 'EVIDENCE_BACKED_CLAIM';
}

export interface EllieOrganizationalIntelligence {
  generatedAt: string;
  organizationId: string;
  organizationProfile: {
    profileId: string | null;
    name: string | null;
    configuration: Record<string, unknown>;
    enabledCapabilities: string[];
    capabilityStatuses?: Readonly<Record<string, string>>;
    capabilityConfiguration: Record<string, Record<string, unknown>>;
    policies: Record<string, unknown>;
  };
  operationalPosture: EllieOrganizationSnapshot | null;
  evidenceCoverage: {
    observationAccess: boolean;
    eventAccess: boolean;
    knowledgeAccess: boolean;
    situationAccess: boolean;
    workAccess: boolean;
    customerAccess: boolean;
    siteAccess: boolean;
    assetAccess: boolean;
    observationCount: number | null;
    eventCount: number | null;
    actionResultCount: number | null;
    activeSituationCount: number | null;
    activeWorkCount: number | null;
    nativeSources?: EllieNativeCoverage[];
  };
  learningSummary: {
    totalClaims: number;
    byKnowledgeType: Record<string, number>;
    contestedClaims: number;
    repeatedPatterns: number;
    outcomeRecords: number;
  };
  knowledgeClaims: EllieKnowledgeClaimView[];
  contestedClaims: EllieKnowledgeClaimView[];
  knownUnknowns: string[];
}

export interface EllieHandoffLearning {
  capability: 'FIELD_SERVICE';
  scope: 'SAME_SITE_AND_ASSET';
  openVisitEvidenceId: string;
  currentAssignedActorId: string | null;
  comparison: 'CURRENT_ASSIGNMENT_DIFFERS' | 'VARIED_HISTORY' | 'REPEATED_OBSERVATION' | 'ONE_OBSERVATION';
  observations: Array<{ visitEvidenceId: string; reportId: string; performedByActorId: string }>;
  interpretation: string;
}

export interface EllieNativeCorrection {
  sourceEvidenceId: string;
  targetEvidenceId: string;
  correctionId: string;
  acceptanceId: string;
  revision: number;
  disposition: 'WITHDRAWN' | 'RESTORED';
  interpretation: string;
}

/** Written out for the model, which otherwise has to compare dates across long lists without knowing today's. */
export interface EllieOverdueNow {
  today: string;
  meaning: string;
  records: Array<{ area: string; record: string; status: string; dueAt: string; daysOverdue: number; id: string }>;
  notListed: number;
}

export interface EllieContext {
  overdueNow: EllieOverdueNow;
  actorId: string;
  organizationId: string;
  permissions: string[];
  operatingContext: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  policies: Record<string, unknown>;
  evidence: EllieEvidence[];
  situations: EllieSituation[];
  recommendations: EllieRecommendation[];
  work: EllieWorkItem[];
  memories: EllieMemory[];
  organizationSnapshot?: EllieOrganizationSnapshot;
  operationalDigest?: EllieOperationalDigest;
  organizationalIntelligence?: EllieOrganizationalIntelligence;
  handoffLearning?: EllieHandoffLearning[];
  nativeCorrections?: EllieNativeCorrection[];
  source: 'canonical';
}
