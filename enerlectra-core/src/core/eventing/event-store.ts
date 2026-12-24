import type { BaseDomainEvent } from './event-types.js';

/**
 * Persistence port owned by Core. Implementations belong to trusted server
 * infrastructure and must enforce actor and organization authorization.
 */
export interface EventStore {
  append(event: BaseDomainEvent): Promise<void>;
}
