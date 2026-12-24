import type { ChatToolDefinition } from './inference-adapter.js';

export type EllieCapabilityExecution = 'READ_ONLY' | 'MUTATING';
export type EllieCapabilityApprovalPolicy = 'NEVER' | 'ALWAYS' | 'POLICY';

export interface EllieCapabilityDefinition {
  id: string;
  version: number;
  description: string;
  permission: string;
  inputSchema: Record<string, unknown>;
  execution: EllieCapabilityExecution;
  approvalPolicy: EllieCapabilityApprovalPolicy;
  applicableOperatingContexts?: string[];
  verificationRequirements: string[];
}

export interface EllieCapabilityContext {
  organizationId: string;
  actorId: string;
  permissions: ReadonlySet<string>;
  operatingContext?: string;
}

export interface EllieCapabilityResult {
  status: 'SUCCEEDED' | 'APPROVAL_REQUIRED' | 'DENIED' | 'FAILED';
  output?: unknown;
  errorCode?: string;
}

export type EllieCapabilityHandler = (input: Record<string, unknown>, context: EllieCapabilityContext) => Promise<unknown>;
export type EllieApprovalRequester = (
  capability: EllieCapabilityDefinition,
  input: Record<string, unknown>,
  context: EllieCapabilityContext,
) => Promise<EllieCapabilityResult>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateValue(value: unknown, schema: Record<string, unknown>, path: string): void {
  const type = schema.type;
  if (type === 'object') {
    if (!isRecord(value)) throw new Error(path + ' must be an object');
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
    for (const key of required) if (!(key in value)) throw new Error(path + '.' + key + ' is required');
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in properties)) throw new Error(path + '.' + key + ' is not allowed');
    }
    for (const [key, child] of Object.entries(properties)) {
      if (key in value && isRecord(child)) validateValue(value[key], child, path + '.' + key);
    }
    return;
  }
  if (type === 'string') {
    if (typeof value !== 'string') throw new Error(path + ' must be a string');
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) throw new Error(path + ' is too long');
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw new Error(path + ' has an unsupported value');
    return;
  }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (type === 'integer' && !Number.isInteger(value))) {
      throw new Error(path + ' must be a ' + type);
    }
    if (typeof schema.minimum === 'number' && value < schema.minimum) throw new Error(path + ' is below its minimum');
    if (typeof schema.maximum === 'number' && value > schema.maximum) throw new Error(path + ' exceeds its maximum');
    return;
  }
  if (type === 'boolean' && typeof value !== 'boolean') throw new Error(path + ' must be a boolean');
  if (type === 'array') {
    if (!Array.isArray(value)) throw new Error(path + ' must be an array');
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) throw new Error(path + ' has too many items');
    if (isRecord(schema.items)) value.forEach((item, index) => validateValue(item, schema.items as Record<string, unknown>, path + '[' + index + ']'));
  }
}

/** Application-owned, versioned capability catalogue. Model requests never grant authority. */
export class EllieCapabilityRegistry {
  private readonly definitions = new Map<string, EllieCapabilityDefinition>();

  constructor(
    definitions: EllieCapabilityDefinition[] = [],
    private readonly handlers: Readonly<Record<string, EllieCapabilityHandler>> = {},
    private readonly requestApproval?: EllieApprovalRequester,
  ) {
    for (const definition of definitions) this.register(definition);
  }

  register(definition: EllieCapabilityDefinition): void {
    if (!/^[a-z][a-z0-9_.-]{2,99}$/.test(definition.id)) throw new Error('ELLIE_CAPABILITY_ID_INVALID');
    if (!Number.isInteger(definition.version) || definition.version < 1) throw new Error('ELLIE_CAPABILITY_VERSION_INVALID');
    if (!definition.permission.trim()) throw new Error('ELLIE_CAPABILITY_PERMISSION_REQUIRED');
    if (!definition.description.trim()) throw new Error('ELLIE_CAPABILITY_DESCRIPTION_REQUIRED');
    if (definition.inputSchema.type !== 'object') throw new Error('ELLIE_CAPABILITY_INPUT_SCHEMA_INVALID');
    if (definition.execution === 'MUTATING' && definition.approvalPolicy === 'NEVER') {
      throw new Error('ELLIE_MUTATION_CANNOT_BYPASS_APPROVAL_POLICY');
    }
    if (this.definitions.has(definition.id)) throw new Error('ELLIE_CAPABILITY_DUPLICATE');
    this.definitions.set(definition.id, Object.freeze({
      ...definition,
      applicableOperatingContexts: definition.applicableOperatingContexts ? [...definition.applicableOperatingContexts] : undefined,
      verificationRequirements: [...definition.verificationRequirements],
    }));
  }

  listAvailable(context: EllieCapabilityContext): EllieCapabilityDefinition[] {
    if (!context.organizationId || !context.actorId) return [];
    return [...this.definitions.values()]
      .filter((item) => context.permissions.has(item.permission))
      .filter((item) => !item.applicableOperatingContexts?.length ||
        (context.operatingContext !== undefined && item.applicableOperatingContexts.includes(context.operatingContext)))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  toolDefinitions(context: EllieCapabilityContext): ChatToolDefinition[] {
    return this.listAvailable(context).map((item) => ({
      type: 'function',
      function: {
        name: item.id,
        description: 'v' + item.version + '. ' + item.description + ' Permission: ' + item.permission +
          '. Execution: ' + item.execution + '. Approval: ' + item.approvalPolicy +
          '. Verification: ' + (item.verificationRequirements.join(', ') || 'none declared') + '.',
        parameters: item.inputSchema,
      },
    }));
  }

  async invoke(name: string, rawInput: unknown, context: EllieCapabilityContext): Promise<EllieCapabilityResult> {
    if (!context.organizationId || !context.actorId) {
      return { status: 'DENIED', errorCode: 'ELLIE_CAPABILITY_TENANT_CONTEXT_REQUIRED' };
    }
    const definition = this.definitions.get(name);
    if (!definition) return { status: 'DENIED', errorCode: 'ELLIE_CAPABILITY_NOT_REGISTERED' };
    if (!context.permissions.has(definition.permission)) return { status: 'DENIED', errorCode: 'ELLIE_CAPABILITY_PERMISSION_DENIED' };
    if (definition.applicableOperatingContexts?.length &&
        (!context.operatingContext || !definition.applicableOperatingContexts.includes(context.operatingContext))) {
      return { status: 'DENIED', errorCode: 'ELLIE_CAPABILITY_CONTEXT_NOT_APPLICABLE' };
    }
    if (!isRecord(rawInput)) return { status: 'FAILED', errorCode: 'ELLIE_CAPABILITY_INPUT_INVALID' };
    try {
      validateValue(rawInput, definition.inputSchema, 'input');
    } catch {
      return { status: 'FAILED', errorCode: 'ELLIE_CAPABILITY_INPUT_INVALID' };
    }
    if (definition.execution === 'MUTATING') {
      if (!this.requestApproval) return { status: 'DENIED', errorCode: 'ELLIE_APPROVAL_PATH_UNAVAILABLE' };
      const approval = await this.requestApproval(definition, rawInput, context);
      if (approval.status === 'SUCCEEDED') {
        return { status: 'DENIED', errorCode: 'ELLIE_APPROVAL_CALLBACK_CANNOT_EXECUTE_MUTATION' };
      }
      return approval;
    }
    const handler = this.handlers[name];
    if (!handler) return { status: 'FAILED', errorCode: 'ELLIE_CAPABILITY_HANDLER_UNAVAILABLE' };
    try {
      return { status: 'SUCCEEDED', output: await handler(rawInput, context) };
    } catch {
      return { status: 'FAILED', errorCode: 'ELLIE_CAPABILITY_EXECUTION_FAILED' };
    }
  }
}
