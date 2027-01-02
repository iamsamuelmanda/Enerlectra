import { normalizeCustomerFields } from './customerFields.js';

export type CapabilityInvocationDefinition = {
  capabilityKey: string;
  operationKey: string;
  version: 1;
  actionType: string;
  consequenceClass: 'OPERATIONAL' | 'COMMUNICATION' | 'FINANCIAL' | 'PHYSICAL' | 'EXTERNAL_SYSTEM';
  requiredPermission: string;
  additionalPermissions?: readonly string[];
  nativeCapabilityKey?: string;
  organizationScopeKey?: string;
  executionBoundary: 'ACTION_LEDGER';
  actionScope?: 'WORK_ITEM' | 'ORGANIZATION';
  internalAdmissionOnly?: boolean;
  adapterKey: string;
  targetKeys: readonly string[];
  description?: string;
  inputSchema?: Record<string, unknown>;
  verificationRequirements?: readonly string[];
  approvalTitle?: string;
  runObjective?: string;
  runReason?: string;
  approvalReadPermissions?: readonly string[];
  approvalTargetRequired?: boolean;
};

const DEFINITIONS: readonly CapabilityInvocationDefinition[] = Object.freeze([
  Object.freeze({
    capabilityKey: 'enerlectra.customers',
    operationKey: 'create_customer',
    version: 1,
    actionType: 'CREATE_CUSTOMER',
    approvalTitle: 'Create customer',
    runObjective: 'Create the reviewed customer record',
    runReason: 'Create this customer with the reviewed details.',
    approvalReadPermissions: Object.freeze(['customer.read']),
    approvalTargetRequired: true,
    consequenceClass: 'OPERATIONAL',
    requiredPermission: 'customer.write',
    additionalPermissions: Object.freeze(['customer.read']),
    nativeCapabilityKey: 'CUSTOMER_MANAGEMENT',
    organizationScopeKey: 'CUSTOMER_MANAGEMENT',
    executionBoundary: 'ACTION_LEDGER',
    actionScope: 'ORGANIZATION',
    adapterKey: 'CREATE_CUSTOMER',
    targetKeys: Object.freeze(['name', 'email', 'phone', 'externalRef']),
    description: 'Propose a customer record using details supplied by the person. Ask for missing details. The proposal must be reviewed and independently approved before the customer is saved. A proposal is not an execution result.',
    inputSchema: Object.freeze({ type: 'object', additionalProperties: false, required: ['name'], properties: {
      name: { type: 'string', minLength: 1, maxLength: 200, description: 'The customer name supplied by the person.' },
      email: { type: 'string', maxLength: 320, description: 'An email address supplied by the person, or omit.' },
      phone: { type: 'string', maxLength: 25, description: 'A supplied phone number with at least seven digits, or omit.' },
      externalRef: { type: 'string', maxLength: 200, description: 'The business reference supplied by the person, or omit.' },
    } }),
    verificationRequirements: Object.freeze(['canonical successful execution receipt', 'independent current verifier', 'fresh outcome observation tied to the action']),
  }),
  // Prepared from the records by the server, never offered to a model: it has no tool description.
  Object.freeze({
    capabilityKey: 'enerlectra.purchasing',
    operationKey: 'draft_purchase_order',
    version: 1,
    actionType: 'CREATE_PURCHASE_ORDER_DRAFT',
    approvalTitle: 'Draft purchase order',
    runObjective: 'Save the reviewed draft purchase order',
    runReason: 'Save this draft order with the reviewed details.',
    approvalReadPermissions: Object.freeze(['purchasing.read']),
    approvalTargetRequired: true,
    consequenceClass: 'OPERATIONAL',
    requiredPermission: 'purchasing.write',
    additionalPermissions: Object.freeze(['purchasing.read', 'stock.read']),
    nativeCapabilityKey: 'STOCK',
    organizationScopeKey: 'STOCK',
    executionBoundary: 'ACTION_LEDGER',
    actionScope: 'ORGANIZATION',
    adapterKey: 'CREATE_PURCHASE_ORDER_DRAFT',
    targetKeys: Object.freeze(['supplierId', 'supplierName', 'productId', 'productName', 'quantity', 'unitCost', 'currency']),
    verificationRequirements: Object.freeze(['canonical successful execution receipt', 'independent current verifier', 'fresh outcome observation tied to the action']),
  }),
  // Prepared from the records by the server, like the order above. Booking and sending are one decision.
  Object.freeze({
    capabilityKey: 'enerlectra.field_service',
    operationKey: 'book_site_visit',
    version: 1,
    actionType: 'BOOK_SITE_VISIT',
    approvalTitle: 'Book and send a visit',
    runObjective: 'Book and send the reviewed site visit',
    runReason: 'Book this visit and send it to the technician with the reviewed details.',
    approvalReadPermissions: Object.freeze(['site.read', 'customer.read']),
    approvalTargetRequired: true,
    consequenceClass: 'OPERATIONAL',
    requiredPermission: 'work.assign',
    additionalPermissions: Object.freeze(['work.execute', 'site.read', 'customer.read']),
    nativeCapabilityKey: 'FIELD_SERVICE',
    organizationScopeKey: 'FIELD_SERVICE',
    executionBoundary: 'ACTION_LEDGER',
    actionScope: 'ORGANIZATION',
    adapterKey: 'BOOK_SITE_VISIT',
    targetKeys: Object.freeze(['source', 'sourceId', 'sourceTitle', 'customerName', 'siteId', 'siteName', 'technicianId', 'technicianName', 'scheduledStart', 'scheduledEnd']),
    verificationRequirements: Object.freeze(['canonical successful execution receipt', 'independent current verifier', 'fresh outcome observation tied to the action']),
  }),
  Object.freeze({
    capabilityKey: 'enerlectra.work',
    operationKey: 'create_follow_up',
    version: 1,
    actionType: 'CREATE_FOLLOW_UP_WORK_ITEM',
    consequenceClass: 'OPERATIONAL',
    requiredPermission: 'work.execute',
    executionBoundary: 'ACTION_LEDGER',
    actionScope: 'WORK_ITEM',
    adapterKey: 'CREATE_FOLLOW_UP_WORK_ITEM',
    targetKeys: Object.freeze(['workType', 'priority', 'title', 'description', 'dueAt']),
  }),
  Object.freeze({
    capabilityKey: 'enerlectra.support', operationKey: 'attach_evidence', version: 1,
    actionType: 'ATTACH_SUPPORT_EVIDENCE', consequenceClass: 'OPERATIONAL',
    requiredPermission: 'customer.write', executionBoundary: 'ACTION_LEDGER',
    actionScope: 'ORGANIZATION', internalAdmissionOnly: true,
    adapterKey: 'ATTACH_SUPPORT_EVIDENCE',
    targetKeys: Object.freeze(['schemaVersion','capabilityKey','operationKey','caseId','expectedCustomerId','evidence']),
  }),
]);

export class CapabilityInvocationError extends Error {
  constructor(readonly code:
    | 'CAPABILITY_INVOCATION_INVALID'
    | 'CAPABILITY_OPERATION_UNAVAILABLE'
    | 'CAPABILITY_PERMISSION_REQUIRED'
    | 'CAPABILITY_TARGET_INVALID'
    | 'CAPABILITY_INVOCATION_REQUIRED') {
    super(code);
    this.name = 'CapabilityInvocationError';
  }
}

export function listRegisteredCapabilityInvocations(): readonly CapabilityInvocationDefinition[] {
  return DEFINITIONS;
}

export function resolveCapabilityInvocation(
  input: { capabilityKey: unknown; operationKey: unknown },
  permissions: readonly string[],
): CapabilityInvocationDefinition {
  if (typeof input.capabilityKey !== 'string' || typeof input.operationKey !== 'string' ||
      !/^[a-z][a-z0-9._-]{1,79}$/.test(input.capabilityKey) ||
      !/^[a-z][a-z0-9._-]{1,79}$/.test(input.operationKey)) {
    throw new CapabilityInvocationError('CAPABILITY_INVOCATION_INVALID');
  }
  const definition = DEFINITIONS.find(item =>
    item.capabilityKey === input.capabilityKey && item.operationKey === input.operationKey);
  if (!definition || definition.internalAdmissionOnly) throw new CapabilityInvocationError('CAPABILITY_OPERATION_UNAVAILABLE');
  if (![definition.requiredPermission, ...(definition.additionalPermissions ?? [])].every(permission => permissions.includes(permission))) {
    throw new CapabilityInvocationError('CAPABILITY_PERMISSION_REQUIRED');
  }
  return definition;
}

export function validateCapabilityInvocationTarget(
  definition: CapabilityInvocationDefinition,
  value: unknown,
): Record<string, unknown> {
  if ((value === undefined || value === null) && !definition.approvalTargetRequired) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  const target = value as Record<string, unknown>;
  if (Object.keys(target).some(key => !definition.targetKeys.includes(key))) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  if (definition.adapterKey === 'CREATE_CUSTOMER') {
    const fields = normalizeCustomerFields(target);
    if (fields.problem) throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
    return { name: fields.name, email: fields.email, phone: fields.phone, externalRef: fields.externalRef };
  }
  if (definition.adapterKey === 'CREATE_PURCHASE_ORDER_DRAFT') {
    const { supplierId, supplierName, productId, productName, quantity, unitCost, currency } = target;
    const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    const places = (value: unknown, digits: number) => typeof value === 'number' && Number.isFinite(value) && Number(value.toFixed(digits)) === value;
    if (typeof supplierId !== 'string' || !id.test(supplierId) || typeof productId !== 'string' || !id.test(productId) ||
        typeof supplierName !== 'string' || !supplierName || typeof productName !== 'string' || !productName ||
        !places(quantity, 3) || Number(quantity) <= 0 || Number(quantity) > 1000000 || !places(unitCost, 2) || Number(unitCost) < 0 ||
        typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
    return { supplierId, supplierName, productId, productName, quantity, unitCost, currency };
  }
  if (definition.adapterKey === 'BOOK_SITE_VISIT') {
    const { source, sourceId, sourceTitle, customerName, siteId, siteName, technicianId, technicianName, scheduledStart, scheduledEnd } = target;
    const id = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
    const name = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 320;
    const at = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value ? Date.parse(value) : NaN;
    const minutes = (at(scheduledEnd) - at(scheduledStart)) / 60_000;
    if (!['CUSTOMER_SUPPORT', 'WARRANTY', 'WORK'].includes(String(source)) || ![sourceId, siteId, technicianId].every(id) || ![sourceTitle, siteName, technicianName].every(name) ||
        customerName !== null && !name(customerName) || !(minutes > 0 && minutes <= 1440)) throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
    return { source, sourceId, sourceTitle, customerName, siteId, siteName, technicianId, technicianName, scheduledStart, scheduledEnd };
  }
  if (target.workType !== undefined &&
      !['INVESTIGATE', 'CONTACT_CUSTOMER', 'VISIT_SITE', 'RECONCILE_PAYMENT', 'ESCALATE_EXTERNAL'].includes(String(target.workType))) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  if (target.priority !== undefined && !['LOW', 'NORMAL', 'HIGH', 'URGENT'].includes(String(target.priority))) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  if (target.title !== undefined && (typeof target.title !== 'string' || target.title.trim().length < 1 || target.title.length > 250)) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  if (target.description !== undefined && (typeof target.description !== 'string' || target.description.length > 1900)) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  if (target.dueAt !== undefined && (typeof target.dueAt !== 'string' || Number.isNaN(Date.parse(target.dueAt)))) {
    throw new CapabilityInvocationError('CAPABILITY_TARGET_INVALID');
  }
  return { ...target };
}

export function hasCapabilityInvocationBinding(
  metadata: unknown,
  definition: CapabilityInvocationDefinition,
): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const binding = (metadata as Record<string, unknown>).capabilityInvocation;
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return false;
  const value = binding as Record<string, unknown>;
  return value.capabilityKey === definition.capabilityKey &&
    value.operationKey === definition.operationKey &&
    value.contractVersion === definition.version;
}

export function getCapabilityInvocationForAction(actionType: string): CapabilityInvocationDefinition | null {
  return DEFINITIONS.find(item => item.actionType === actionType) ?? null;
}
