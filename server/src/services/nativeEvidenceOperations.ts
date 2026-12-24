import type { TenantContext } from '../platform/tenant/context.js';

export type EvidenceReference = Readonly<{ kind: string; id: string }>;
export type VerifiedEvidenceSource = Readonly<{
  organizationId: string;
  reference: EvidenceReference;
  identity: { status: 'UNVERIFIED' } | { status: 'VERIFIED'; customerId: string };
}>;

type OperationContext = Pick<TenantContext, 'organizationId' | 'actorId' | 'membershipId' | 'permissions' | 'operatingContext'>;
type EvidenceResolver = Readonly<{
  permission: string;
  load: (context: OperationContext, id: string) => Promise<VerifiedEvidenceSource | null>;
}>;

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const kindPattern = /^[a-z][a-z0-9._-]{0,63}$/;

export class NativeEvidenceError extends Error {
  constructor(public readonly code:
    | 'EVIDENCE_REFERENCE_INVALID'
    | 'EVIDENCE_SOURCE_UNAVAILABLE'
    | 'EVIDENCE_SOURCE_FORBIDDEN'
    | 'EVIDENCE_IDENTITY_UNVERIFIED'
    | 'SUPPORT_CASE_UNAVAILABLE'
    | 'SUPPORT_CASE_CUSTOMER_MISMATCH'
    | 'SUPPORT_EVIDENCE_FORBIDDEN'
  ) { super(code); }
}

function parseReference(value: unknown): EvidenceReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeEvidenceError('EVIDENCE_REFERENCE_INVALID');
  const r = value as Record<string, unknown>;
  if (Object.keys(r).length !== 2 || !Object.hasOwn(r, 'kind') || !Object.hasOwn(r, 'id') ||
      typeof r.kind !== 'string' || !kindPattern.test(r.kind) || typeof r.id !== 'string' || !uuid.test(r.id)) {
    throw new NativeEvidenceError('EVIDENCE_REFERENCE_INVALID');
  }
  return { kind: r.kind, id: r.id.toLowerCase() };
}

/** An in-process registry assembled by Enerlectra, never from submitted plugin payloads. */
export function createNativeEvidenceResolver(entries: ReadonlyMap<string, EvidenceResolver>) {
  const adapters = new Map(entries);
  return async (context: OperationContext, raw: unknown): Promise<VerifiedEvidenceSource & {
    identity: { status: 'VERIFIED'; customerId: string };
  }> => {
    const reference = parseReference(raw);
    const adapter = adapters.get(reference.kind);
    if (!adapter) throw new NativeEvidenceError('EVIDENCE_SOURCE_UNAVAILABLE');
    if (!context.permissions.includes(adapter.permission) || !context.permissions.includes('customer.read')) {
      throw new NativeEvidenceError('EVIDENCE_SOURCE_FORBIDDEN');
    }
    const source = await adapter.load(context, reference.id);
    if (!source || source.organizationId !== context.organizationId ||
        source.reference.kind !== reference.kind || source.reference.id !== reference.id) {
      throw new NativeEvidenceError('EVIDENCE_SOURCE_UNAVAILABLE');
    }
    if (source.identity.status !== 'VERIFIED' || !uuid.test(source.identity.customerId)) {
      throw new NativeEvidenceError('EVIDENCE_IDENTITY_UNVERIFIED');
    }
    // Pass only the verified reference and identity, not provider message text.
    return { organizationId: context.organizationId, reference, identity: {
      status: 'VERIFIED', customerId: source.identity.customerId.toLowerCase(),
    } };
  };
}

export function parseSupportEvidenceReviewTarget(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new NativeEvidenceError('EVIDENCE_REFERENCE_INVALID');
  const r = value as Record<string, unknown>;
  if (Object.keys(r).sort().join(',') !== 'capabilityKey,caseId,evidence,expectedCustomerId,operationKey,schemaVersion' ||
      r.schemaVersion !== 1 || r.capabilityKey !== 'CUSTOMER_SUPPORT' || r.operationKey !== 'attach_evidence' ||
      typeof r.caseId !== 'string' || !uuid.test(r.caseId) ||
      typeof r.expectedCustomerId !== 'string' || !uuid.test(r.expectedCustomerId)) {
    throw new NativeEvidenceError('EVIDENCE_REFERENCE_INVALID');
  }
  return { schemaVersion: 1, capabilityKey: 'CUSTOMER_SUPPORT', operationKey: 'attach_evidence',
    caseId: r.caseId, expectedCustomerId: r.expectedCustomerId, evidence: parseReference(r.evidence) } as const;
}

type CaseIdentity = Readonly<{ organizationId: string; id: string; customerId: string }>;
export type SupportEvidenceBinding = Readonly<{
  caseId: string;
  expectedCustomerId: string;
  evidence: EvidenceReference;
}>;
type AttachResult = Readonly<{ caseId: string; evidenceLinkId: string; duplicate: boolean }>;

export interface SupportEvidenceStore {
  loadCaseIdentity(context: OperationContext, caseId: string): Promise<CaseIdentity | null>;
  /**
   * Commit boundary, not a generic write callback. A real store must atomically
   * recheck the current actor's membership/grants, source identity and scoped case;
   * serialize a unique case/source link and its audit event; and return the same
   * link on replay. It must never change case status or send a message.
   */
  attachVerifiedEvidence(
    context: OperationContext,
    binding: SupportEvidenceBinding,
  ): Promise<AttachResult>;
}

/** Read-only domain binding used before staff execution or proposing an Ellie action. */
export function createSupportEvidenceBinder(
  resolveEvidence: ReturnType<typeof createNativeEvidenceResolver>,
  store: Pick<SupportEvidenceStore, 'loadCaseIdentity'>,
) {
  return async (context: OperationContext, rawCaseId: unknown, evidence: unknown): Promise<SupportEvidenceBinding> => {
    if (!context.operatingContext.capabilities.includes('CUSTOMER_SUPPORT') ||
        !context.permissions.includes('customer.write') || !context.permissions.includes('customer.read')) {
      throw new NativeEvidenceError('SUPPORT_EVIDENCE_FORBIDDEN');
    }
    if (typeof rawCaseId !== 'string' || !uuid.test(rawCaseId)) {
      throw new NativeEvidenceError('SUPPORT_CASE_UNAVAILABLE');
    }
    const caseId = rawCaseId.toLowerCase();
    const target = await store.loadCaseIdentity(context, caseId);
    if (!target || target.organizationId !== context.organizationId || target.id !== caseId ||
        !uuid.test(target.customerId)) throw new NativeEvidenceError('SUPPORT_CASE_UNAVAILABLE');
    const source = await resolveEvidence(context, evidence);
    if (source.identity.customerId !== target.customerId.toLowerCase()) {
      throw new NativeEvidenceError('SUPPORT_CASE_CUSTOMER_MISMATCH');
    }
    return { caseId, expectedCustomerId: source.identity.customerId, evidence: source.reference };
  };
}

export function createSupportEvidenceOperation(
  resolveEvidence: ReturnType<typeof createNativeEvidenceResolver>,
  store: SupportEvidenceStore,
) {
  const bind = createSupportEvidenceBinder(resolveEvidence, store);
  return async (context: OperationContext, caseId: unknown, evidence: unknown): Promise<AttachResult> =>
    store.attachVerifiedEvidence(context, await bind(context, caseId, evidence));
}

/**
 * Approval-target contract only: constructing it never creates a proposal or writes data.
 * An eventual caller must persist and compare the exact target on the existing action
 * ledger and rebind it under current authority before executing the atomic writer.
 */
export function createNativeSupportEvidenceIntent(
  resolveEvidence: ReturnType<typeof createNativeEvidenceResolver>,
  store: Pick<SupportEvidenceStore, 'loadCaseIdentity'>,
) {
  const bind = createSupportEvidenceBinder(resolveEvidence, store);
  return async (context: OperationContext, caseId: unknown, evidence: unknown) => {
    const binding = await bind(context, caseId, evidence);
    return {
      actionType: 'ATTACH_SUPPORT_EVIDENCE',
      consequenceClass: 'OPERATIONAL',
      scope: { type: 'ORGANIZATION', key: 'customer-support:' + binding.caseId },
      target: {
        schemaVersion: 1,
        capabilityKey: 'CUSTOMER_SUPPORT',
        operationKey: 'attach_evidence',
        ...binding,
      },
    } as const;
  };
}
