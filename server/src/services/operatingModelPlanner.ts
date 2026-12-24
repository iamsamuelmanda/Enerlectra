import type { TenantContext } from '../platform/tenant/context.js';

export type OperationalFinding = {
  situationId: string;
  severity: string;
  evidenceRefs: string[];
  recommendedNextStep?: string;
  workItems?: Array<{ id: string; type?: string; work_type?: string; status?: string }>;
};

export type PlannedOperationalTask = {
  taskKey: string;
  function: string;
  operation: string;
  rationale: string;
  evidenceRefs: string[];
  requiredCapability: string | null;
  requiresApproval: true;
  consequenceClass: 'OPERATIONAL' | 'COMMUNICATION' | 'FINANCIAL' | 'EXTERNAL_SYSTEM';
};

export type OperatingModelPlan = {
  organizationId: string;
  operatingProfileId: string | null;
  capabilitySnapshot: string[];
  situationId: string;
  severity: string;
  tasks: PlannedOperationalTask[];
  executionPermitted: false;
  planningMode: 'RULE_BASED_CAPABILITY_ROUTING';
};

const WORKFLOW_BY_TYPE: Record<string, {
  function: string;
  operation: string;
  capability: string;
  consequenceClass: PlannedOperationalTask['consequenceClass'];
  rationale: string;
}> = {
  VISIT_SITE: {
    function: 'FIELD_OPERATIONS', operation: 'INSPECT_SITE_OR_ASSET', capability: 'FIELD_SERVICE',
    consequenceClass: 'OPERATIONAL', rationale: 'A site-level condition requires direct field evidence.',
  },
  INSPECT: {
    function: 'FIELD_OPERATIONS', operation: 'INSPECT_SITE_OR_ASSET', capability: 'MAINTENANCE',
    consequenceClass: 'OPERATIONAL', rationale: 'Inspection work is routed to the maintenance function.',
  },
  REPAIR: {
    function: 'FIELD_OPERATIONS', operation: 'ASSESS_REPAIR_REQUIREMENT', capability: 'MAINTENANCE',
    consequenceClass: 'OPERATIONAL', rationale: 'Repair work requires an accountable maintenance assessment.',
  },
  CONTACT_CUSTOMER: {
    function: 'CUSTOMER_OPERATIONS', operation: 'CONTACT_AND_RECORD_OUTCOME', capability: 'CUSTOMER_SUPPORT',
    consequenceClass: 'COMMUNICATION', rationale: 'Customer context is needed to resolve or qualify the reported condition.',
  },
  RECONCILE_PAYMENT: {
    function: 'FINANCE_OPERATIONS', operation: 'RECONCILE_FINANCIAL_EVIDENCE', capability: 'PAYMENT_RECONCILIATION',
    consequenceClass: 'FINANCIAL', rationale: 'Financial evidence must be reconciled by the responsible finance capability.',
  },
  ESCALATE_EXTERNAL: {
    function: 'EXTERNAL_RELATIONS', operation: 'PREPARE_TRACEABLE_ESCALATION', capability: 'EXTERNAL_ESCALATION',
    consequenceClass: 'EXTERNAL_SYSTEM', rationale: 'Resolution depends on a responsible external party.',
  },
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0);
}

/**
 * Produces a bounded, evidence-linked proposal using demonstrated tenant
 * capabilities. Business-model labels and industry taxonomies never route,
 * sequence, block, or authorise work.
 */
export function deriveOperatingModelPlan(
  tenant: TenantContext,
  finding: OperationalFinding,
): OperatingModelPlan {
  if (!tenant?.organizationId || !tenant.operatingContext ||
      !Array.isArray(tenant.permissions) || !tenant.permissions.includes('situation.read')) {
    throw new Error('OPERATING_MODEL_PLAN_CONTEXT_NOT_AUTHORIZED');
  }
  if (!finding || typeof finding.situationId !== 'string' || !finding.situationId ||
      !Array.isArray(finding.evidenceRefs) || finding.evidenceRefs.length < 1 ||
      finding.evidenceRefs.length > 50 ||
      !finding.evidenceRefs.every(ref => typeof ref === 'string' && ref.length > 0)) {
    throw new Error('OPERATING_MODEL_PLAN_EVIDENCE_REQUIRED');
  }

  const context = tenant.operatingContext;
  const capabilities = isStringArray(context.capabilities) ? context.capabilities : [];
  const workItems = Array.isArray(finding.workItems) ? finding.workItems.slice(0, 10) : [];
  const tasks: PlannedOperationalTask[] = [];
  const seen = new Set<string>();

  for (const item of workItems) {
    if (!item || (typeof item.type !== 'string' && typeof item.work_type !== 'string')) continue;
    const workType = typeof item.type === 'string' ? item.type : item.work_type!;
    const route = WORKFLOW_BY_TYPE[workType.toUpperCase()];
    if (!route) continue;
    const taskKey = `${item.id}:${route.operation}`;
    if (seen.has(taskKey)) continue;
    seen.add(taskKey);
    const enabled = capabilities.includes(route.capability);
    tasks.push({
      taskKey,
      function: enabled ? route.function : 'ORGANIZATIONAL_REVIEW',
      operation: enabled ? route.operation : 'VALIDATE_REQUIRED_CAPABILITY_AND_ASSIGN_OWNER',
      rationale: enabled
        ? route.rationale
        : `The organisation has not demonstrated the ${route.capability} capability; route to an accountable human for validation.`,
      evidenceRefs: [...new Set([...finding.evidenceRefs, item.id])].slice(0, 20),
      requiredCapability: route.capability,
      requiresApproval: true,
      consequenceClass: route.consequenceClass,
    });
  }

  if (tasks.length === 0) {
    tasks.push({
      taskKey: `${finding.situationId}:human-review`,
      function: 'ORGANIZATIONAL_REVIEW',
      operation: 'REVIEW_EVIDENCE_AND_ASSIGN_ACCOUNTABLE_OWNER',
      rationale: finding.recommendedNextStep ?? 'No supported operational route was identified; human review is required.',
      evidenceRefs: [...new Set(finding.evidenceRefs)].slice(0, 20),
      requiredCapability: null,
      requiresApproval: true,
      consequenceClass: 'OPERATIONAL',
    });
  }

  return {
    organizationId: tenant.organizationId,
    operatingProfileId: typeof context.profileId === 'string' ? context.profileId : null,
    capabilitySnapshot: [...capabilities],
    situationId: finding.situationId,
    severity: String(finding.severity ?? 'UNKNOWN').toUpperCase(),
    tasks,
    executionPermitted: false,
    planningMode: 'RULE_BASED_CAPABILITY_ROUTING',
  };
}
