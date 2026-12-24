import type { EllieEvidence, EllieHandoffLearning, EllieNativeCorrection } from 'enerlectra-core/domain/intelligence/ellie-context.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id = (value: unknown): string | null => typeof value === 'string' && uuid.test(value) ? value : null;
const historicalWindow = 90 * 24 * 60 * 60 * 1000;
const active = new Set(['OPEN', 'DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS']);

type Episode = {
  evidenceId: string; visitId: string; siteId: string; assetId: string;
  status: string; assignedActorId: string | null; reportId: string | null;
  performedByActorId: string | null; recordedAt: number;
};

function bindNative(record: EllieEvidence, organizationId: string, source: string, evidenceType: string) {
  const metadata = record.metadata;
  if (!metadata || metadata.organizationId !== organizationId || metadata.sourceKey !== source ||
    record.type !== evidenceType || record.provenance?.source !== 'NATIVE_DOMAIN_RECORD') return null;
  const recordId = id(metadata.recordId), siteId = id(metadata.siteId), assetId = id(metadata.assetId);
  if (!recordId || !siteId || !assetId || record.id !== 'native:' + source + ':' + recordId) return null;
  return { metadata, recordId, siteId, assetId };
}
type Scope = {siteId:string;assetId:string};
const sameScope = (a:Scope,b:Scope) => a.siteId === b.siteId && a.assetId === b.assetId;
const canRead = (permissions:readonly string[], extra:readonly string[] = []) =>
  ['recommendation.read','site.read','asset.read',...extra].every(key=>permissions.includes(key));

function fromNative(record: EllieEvidence, organizationId: string): Episode | null {
  const bound = bindNative(record, organizationId, 'FIELD_SERVICE', 'NATIVE_OPERATION_STATE');
  if (!bound) return null;
  const { metadata: m, recordId: visitId, siteId, assetId } = bound;
  if (!Object.hasOwn(m, 'assignedActorId') || typeof m.status !== 'string') return null;
  const report = m.serviceReport && typeof m.serviceReport === 'object' ? m.serviceReport as Record<string,unknown> : {};
  const assignedActorId = id(m.assignedActorId);
  const reportId = id(m.completedReportId);
  const performer = id(report.performedByActorId);
  const boundCompletion = m.status === 'COMPLETED' && reportId && reportId === report.id
    && performer && performer === assignedActorId;
  return { evidenceId: record.id, visitId, siteId, assetId, status: m.status, assignedActorId,
    reportId: boundCompletion ? reportId : null, performedByActorId: boundCompletion ? performer : null,
    recordedAt: boundCompletion && typeof report.recordedAt === 'string' ? Date.parse(report.recordedAt) : NaN };
}

/**
 * Relearn from current authoritative visit/report links on each observation.
 * No mutable default, promoted role, permission, instruction or execution is
 * produced. Contradictory history is labelled, never resolved by guessing.
 * Only already-projected native evidence may enter this derivation.
 */
export function learnNativeHandoffs(evidence: readonly EllieEvidence[], organizationId: string,
  permissions: readonly string[], now = Date.now()): EllieHandoffLearning[] {
  if (!canRead(permissions,['work.read'])) return [];
  const episodes = evidence.flatMap(record => {
    const result = fromNative(record, organizationId);
    return result ? [result] : [];
  });
  return episodes.filter(item => active.has(item.status)).flatMap(target => {
    const matching = episodes.filter(sample => sample.visitId !== target.visitId &&
      sameScope(sample,target) &&
      sample.reportId && sample.performedByActorId && sample.recordedAt <= now &&
      sample.recordedAt >= now - historicalWindow).sort((a,b) => b.recordedAt-a.recordedAt);
    const distinct: Episode[] = [];
    for (const candidate of matching) {
      if (!distinct.some(prior => prior.visitId === candidate.visitId || prior.reportId === candidate.reportId)) distinct.push(candidate);
      if (distinct.length === 5) break;
    }
    if (!distinct.length) return [];
    const performers = new Set(distinct.map(sample => sample.performedByActorId));
    const changed = target.assignedActorId !== null && !performers.has(target.assignedActorId);
    return [{
      capability: 'FIELD_SERVICE' as const, scope: 'SAME_SITE_AND_ASSET' as const,
      openVisitEvidenceId: target.evidenceId, currentAssignedActorId: target.assignedActorId,
      comparison: changed ? 'CURRENT_ASSIGNMENT_DIFFERS' as const :
        performers.size > 1 ? 'VARIED_HISTORY' as const :
        distinct.length >= 2 ? 'REPEATED_OBSERVATION' as const : 'ONE_OBSERVATION' as const,
      observations: distinct.map(sample => ({
        visitEvidenceId: sample.evidenceId, reportId: sample.reportId!, performedByActorId: sample.performedByActorId!,
      })),
      interpretation: 'Historical human report-backed visits, not a default assignee or proof of access. Use current assignment and permission; confirm missing decisions.',
    }];
  });
}

/** A corrected equipment link is a new fact about that exact link, not approval
 * to work on equipment. No history is copied into a mutable authority record. */
export function recallNativeCorrections(evidence: readonly EllieEvidence[], organizationId: string,
  permissions: readonly string[]): EllieNativeCorrection[] {
  if (!canRead(permissions)) return [];
  const corrections = evidence.flatMap(record => {
    const bound = bindNative(record,organizationId,'COMMISSIONING_EQUIPMENT','NATIVE_EQUIPMENT_ACCEPTANCE_STATE');
    if (!bound) return [];
    const m=bound.metadata, correctionId=id(m.correctionId), acceptanceId=id(m.acceptanceId);
    if (!correctionId || !acceptanceId || !id(m.commissioningRunId) || m.runStatus !== 'ACCEPTED' ||
      typeof m.correctionRevision !== 'number' || !Number.isSafeInteger(m.correctionRevision) || m.correctionRevision < 1 ||
      !((m.correctionAction === 'WITHDRAW' && m.linkStatus === 'WITHDRAWN') ||
        (m.correctionAction === 'RESTORE' && m.linkStatus === 'ACTIVE'))) return [];
    return [{ ...bound, sourceEvidenceId:record.id, correctionId, acceptanceId, revision:m.correctionRevision,
      disposition:m.correctionAction === 'WITHDRAW' ? 'WITHDRAWN' as const : 'RESTORED' as const }];
  });
  return evidence.flatMap(record => {
    const source = record.metadata?.sourceKey;
    if (source !== 'FIELD_SERVICE' && source !== 'MAINTENANCE') return [];
    const target = bindNative(record,organizationId,source,'NATIVE_OPERATION_STATE');
    if (!target) return [];
    return corrections.filter(item=>sameScope(item,target)).map(item=>({
      sourceEvidenceId:item.sourceEvidenceId, targetEvidenceId:record.id, correctionId:item.correctionId,
      acceptanceId:item.acceptanceId, revision:item.revision, disposition:item.disposition,
      interpretation:'Applies only to this equipment link. It does not change the commissioning run, actual equipment condition, or permission to act.',
    }));
  });
}
