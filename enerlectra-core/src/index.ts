// Public, infrastructure-neutral Enerlectra Core API.
export { createKernel } from './bootstrap/create-kernel.js';
export type { EnerlectraKernel } from './bootstrap/create-kernel.js';
export type { ExecutionContext, CanonicalEllieExecutionContext } from './core/workflow/execution-context.js';
export type { EventStore } from './core/eventing/event-store.js';
export { EventPublisher } from './core/eventing/event-publisher.js';
export type { EllieOperationalDigest } from './domain/intelligence/ellie-context.js';
