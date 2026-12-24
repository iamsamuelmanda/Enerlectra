import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export type EllieInitiativeCandidate = {
  initiativeType: 'SITUATION_RESPONSE' | 'WORK_FOLLOW_UP';
  sourceKind: 'SITUATION' | 'WORK_ITEM';
  sourceRef: string;
  title: string;
  summary: string;
  nextAction: string;
  priorityScore: number;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'UNKNOWN';
  evidenceRefs: string[];
  context: Record<string, unknown>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TERMINAL = new Set(['COMPLETED', 'DISMISSED', 'STALE']);

function boundedText(value: unknown, max: number, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback;
}

function reasonText(value: unknown): string {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join('; ') : '';
}

function severity(value: unknown): EllieInitiativeCandidate['severity'] {
  const normalized = String(value ?? '').toUpperCase();
  return ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(normalized)
    ? normalized as EllieInitiativeCandidate['severity'] : 'UNKNOWN';
}

function priority(value: unknown, severityValue: EllieInitiativeCandidate['severity']): number {
  const rank: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
  const source = typeof value === 'number' && Number.isFinite(value) ? value : rank[severityValue] * 20;
  return Math.max(0, Math.min(100, Math.round(source)));
}

export function buildEllieInitiativeCandidates(input: {
  findings: Array<Record<string, unknown>>;
  independentWorkFindings: Array<Record<string, unknown>>;
}): EllieInitiativeCandidate[] {
  const candidates: EllieInitiativeCandidate[] = [];
  for (const finding of input.findings.slice(0, 50)) {
    if (typeof finding.situationId !== 'string' || !UUID.test(finding.situationId)) continue;
    const sev = severity(finding.severity);
    const refs = Array.isArray(finding.evidenceRefs)
      ? [...new Set(finding.evidenceRefs.filter((v): v is string => typeof v === 'string' && UUID.test(v)))].slice(0, 50)
      : [];
    if (!refs.includes(finding.situationId)) refs.unshift(finding.situationId);
    candidates.push({
      initiativeType: 'SITUATION_RESPONSE',
      sourceKind: 'SITUATION',
      sourceRef: finding.situationId,
      title: boundedText(finding.title, 240, `Respond to ${sev.toLowerCase()} operational situation`),
      summary: boundedText(finding.summary, 2000, boundedText(reasonText(finding.reasons), 2000, 'Evidence indicates an unresolved operational situation.')),
      nextAction: boundedText(finding.recommendedNextStep, 1000, 'Review the latest evidence and decide the next operational step.'),
      priorityScore: priority(finding.priorityScore, sev),
      severity: sev,
      evidenceRefs: refs,
      context: { activeWorkCount: finding.activeWorkCount ?? null, unassignedWorkCount: finding.unassignedWorkCount ?? null },
    });
  }
  for (const finding of input.independentWorkFindings.slice(0, 50)) {
    if (typeof finding.workItemId !== 'string' || !UUID.test(finding.workItemId)) continue;
    const sev = severity(finding.severity);
    const refs = Array.isArray(finding.evidenceRefs)
      ? [...new Set(finding.evidenceRefs.filter((v): v is string => typeof v === 'string' && UUID.test(v)))].slice(0, 50)
      : [finding.workItemId];
    if (!refs.includes(finding.workItemId)) refs.unshift(finding.workItemId);
    candidates.push({
      initiativeType: 'WORK_FOLLOW_UP',
      sourceKind: 'WORK_ITEM',
      sourceRef: finding.workItemId,
      title: boundedText(finding.title, 240, 'Follow up outstanding work'),
      summary: boundedText(finding.summary, 2000, `Work remains ${boundedText(finding.status, 80, 'active').toLowerCase()}.`),
      nextAction: boundedText(finding.recommendedNextStep, 1000, 'Review the work record and confirm its accountable owner.'),
      priorityScore: priority(finding.priorityScore, sev),
      severity: sev,
      evidenceRefs: refs,
      context: { status: finding.status ?? 'UNKNOWN', assigned: Boolean(finding.assigned) },
    });
  }
  return candidates.sort((a, b) => b.priorityScore - a.priorityScore).slice(0, 100);
}

export async function persistEllieInitiatives(
  serviceDb: SupabaseClient,
  input: { organizationId: string; runId: string; candidates: EllieInitiativeCandidate[] },
): Promise<{ persisted: number; skipped: number }> {
  if (!UUID.test(input.organizationId) || !UUID.test(input.runId)) throw new Error('ELLIE_INITIATIVE_TENANT_AND_RUN_REQUIRED');
  let persisted = 0;
  let skipped = 0;
  for (const candidate of input.candidates.slice(0, 100)) {
    if (!UUID.test(candidate.sourceRef)) { skipped += 1; continue; }
    const dedupeKey = createHash('sha256')
      .update(`${candidate.sourceKind}:${candidate.sourceRef}`)
      .digest('hex');
    const detected = new Date();
    const projection = {
      initiative_type: candidate.initiativeType,
      source_kind: candidate.sourceKind,
      source_ref: candidate.sourceRef,
      title: candidate.title,
      summary: candidate.summary,
      next_action: candidate.nextAction,
      priority_score: candidate.priorityScore,
      severity: candidate.severity,
      last_detected_by_agent_run_id: input.runId,
      last_detected_at: detected.toISOString(),
      next_review_at: new Date(detected.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    };
    let saved = false;
    for (let attempt = 0; attempt < 3 && !saved; attempt += 1) {
      const { data: existing, error: readError } = await serviceDb.from('ellie_initiatives')
        .select('id,context,updated_at').eq('organization_id', input.organizationId)
        .eq('dedupe_key', dedupeKey).maybeSingle();
      if (readError) throw new Error('ELLIE_INITIATIVE_PERSISTENCE_FAILED');
      const priorMarker = existing?.context?.nativeWorkEvent as { eventId?: string; occurredAt?: string } | undefined;
      const incomingMarker = candidate.context.nativeWorkEvent as { eventId?: string; occurredAt?: string } | undefined;
      const keepPrior = priorMarker && (!incomingMarker || (
        priorMarker.occurredAt && (!incomingMarker.occurredAt || Date.parse(priorMarker.occurredAt) > Date.parse(incomingMarker.occurredAt))
      ));
      const context = keepPrior ? { ...candidate.context, nativeWorkEvent: priorMarker } : candidate.context;
      const evidenceRefs = keepPrior && priorMarker.eventId && UUID.test(priorMarker.eventId)
        ? [...new Set([candidate.sourceRef, priorMarker.eventId, ...candidate.evidenceRefs])].slice(0, 50)
        : candidate.evidenceRefs;
      const modified = Math.max(Date.now(), existing ? Date.parse(existing.updated_at) + 1 : 0);
      const fields = { ...projection, context, evidence_refs: evidenceRefs, updated_at: new Date(modified).toISOString() };
      const result = existing
        ? await serviceDb.from('ellie_initiatives').update(fields)
          .eq('organization_id', input.organizationId).eq('id', existing.id)
          .eq('updated_at', existing.updated_at).select('id').maybeSingle()
        : await serviceDb.from('ellie_initiatives').upsert({
          ...fields, organization_id: input.organizationId, dedupe_key: dedupeKey, created_by_agent_run_id: input.runId,
        }, { onConflict: 'organization_id,dedupe_key', ignoreDuplicates: true }).select('id').maybeSingle();
      if (result.error) throw new Error('ELLIE_INITIATIVE_PERSISTENCE_FAILED');
      saved = Boolean(result.data);
    }
    if (!saved) throw new Error('ELLIE_INITIATIVE_CONCURRENT_UPDATE');
    persisted += 1;
  }
  return { persisted, skipped };
}

export function initiativeIsTerminal(status: string): boolean {
  return TERMINAL.has(status.toUpperCase());
}
