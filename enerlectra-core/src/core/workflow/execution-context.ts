export interface CanonicalEllieExecutionContext {
  actorId: string;
  organizationId: string;
  [key: string]: unknown;
}

export interface CoreLogger {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface ExecutionContext {
  actorId: string;
  organizationId: string;
  correlationId: string;
  logger: CoreLogger;
  ellieContext?: CanonicalEllieExecutionContext;
}

export type WorkflowContext = ExecutionContext;
