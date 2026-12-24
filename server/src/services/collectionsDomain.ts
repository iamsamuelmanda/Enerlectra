export type CollectionObligationStatus = 'OPEN' | 'PARTIALLY_PAID' | 'PAID' | 'DISPUTED' | 'WRITTEN_OFF' | 'CANCELLED';
export type CollectionAttemptStatus = 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED' | 'REVIEW_REQUIRED';

export type CollectionObligation = {
  id: string; organizationId: string; customerId: string; amountDue: number;
  amountAllocated: number; currency: string; dueAt: string | null; status: CollectionObligationStatus;
};
export type CollectionAttempt = {
  id: string; obligationId: string; amountRequested: number; currency: string;
  status: CollectionAttemptStatus; providerReference: string | null;
};

export class CollectionDomainError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'CollectionDomainError'; }
}
export function isValidCollectionAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e12 && Number(value.toFixed(2)) === value;
}
const money = (value: unknown, code: string) => {
  if (!isValidCollectionAmount(value)) {
    throw new CollectionDomainError(code);
  }
  return value;
};
export function outstandingBalance(obligation: Pick<CollectionObligation,'amountDue'|'amountAllocated'>): number {
  if (!Number.isFinite(obligation.amountDue) || !Number.isFinite(obligation.amountAllocated) ||
      obligation.amountDue <= 0 || obligation.amountAllocated < 0 || obligation.amountAllocated > obligation.amountDue) {
    throw new CollectionDomainError('COLLECTION_BALANCE_INVALID');
  }
  return Number((obligation.amountDue - obligation.amountAllocated).toFixed(2));
}
export function validateNewCollectionObligation(input: {
  customerId: unknown; description: unknown; amountDue: unknown; currency: unknown; dueAt?: unknown;
}) {
  if (typeof input.customerId !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.customerId)) throw new CollectionDomainError('COLLECTION_CUSTOMER_REQUIRED');
  if (typeof input.description !== 'string' || input.description.trim().length < 1 || input.description.trim().length > 500) throw new CollectionDomainError('COLLECTION_DESCRIPTION_INVALID');
  const amountDue = money(input.amountDue,'COLLECTION_AMOUNT_INVALID');
  if (input.currency !== 'ZMW' && (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency))) throw new CollectionDomainError('COLLECTION_CURRENCY_INVALID');
  const dueAt = input.dueAt == null || input.dueAt === '' ? null : typeof input.dueAt === 'string' && Number.isFinite(Date.parse(input.dueAt)) ? new Date(input.dueAt).toISOString() : undefined;
  if (dueAt === undefined) throw new CollectionDomainError('COLLECTION_DUE_DATE_INVALID');
  return { customerId: input.customerId, description: input.description.trim(), amountDue, currency: input.currency as string, dueAt };
}
export function validateCollectionAttempt(input: {
  obligation: CollectionObligation; amountRequested: unknown; currency: unknown; channel: unknown;
}) {
  const amountRequested = money(input.amountRequested,'COLLECTION_AMOUNT_INVALID');
  const balance = outstandingBalance(input.obligation);
  if (input.obligation.status === 'DISPUTED' || input.obligation.status === 'WRITTEN_OFF' ||
      input.obligation.status === 'CANCELLED' || input.obligation.status === 'PAID') {
    throw new CollectionDomainError('COLLECTION_OBLIGATION_NOT_COLLECTABLE');
  }
  if (input.currency !== input.obligation.currency) throw new CollectionDomainError('COLLECTION_CURRENCY_MISMATCH');
  if (amountRequested > balance) throw new CollectionDomainError('COLLECTION_ATTEMPT_EXCEEDS_BALANCE');
  if (!['MOBILE_MONEY','BANK_TRANSFER','CASH','CARD','MANUAL'].includes(String(input.channel))) throw new CollectionDomainError('COLLECTION_CHANNEL_INVALID');
  return { amountRequested, currency: input.currency, channel: input.channel };
}
export function nextCollectionAttemptStatus(current: CollectionAttemptStatus, next: CollectionAttemptStatus): CollectionAttemptStatus {
  const allowed: Record<CollectionAttemptStatus, CollectionAttemptStatus[]> = {
    CREATED:['PENDING','CANCELLED','FAILED'], PENDING:['SUCCEEDED','FAILED','EXPIRED','REVIEW_REQUIRED'],
    SUCCEEDED:[], FAILED:['REVIEW_REQUIRED'], EXPIRED:['REVIEW_REQUIRED'], CANCELLED:[], REVIEW_REQUIRED:['SUCCEEDED','FAILED'],
  };
  if (!allowed[current].includes(next)) throw new CollectionDomainError('COLLECTION_ATTEMPT_TRANSITION_INVALID');
  return next;
}
