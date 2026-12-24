import crypto from 'node:crypto';
import type { EventStore } from './event-store.js';
import { eventBus } from './event-bus.js';
import type { BaseDomainEvent, EventType, EventMetadata } from './event-types.js';

export class EventPublisher {
  constructor(private readonly store: EventStore) {}

  async publish(event: BaseDomainEvent): Promise<void> {
    if (!event.metadata?.actorId || !event.metadata?.organizationId) {
      throw new Error('TRUSTED_EVENT_CONTEXT_REQUIRED');
    }
    await this.store.append(event);
    await eventBus.publish(event.type, event.payload);
  }

  subscribe(type: string, callback: (payload: any) => void) {
    return eventBus.subscribe(type, callback);
  }

  createEvent(
    type: EventType,
    organizationId: string,
    actorId: string,
    payload: Record<string, any>,
  ): BaseDomainEvent {
    if (!organizationId || !actorId) throw new Error('TRUSTED_EVENT_CONTEXT_REQUIRED');
    const metadata: EventMetadata = {
      eventId: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      actorId,
      organizationId,
      version: 1,
    };
    return { type, metadata, payload };
  }
}
