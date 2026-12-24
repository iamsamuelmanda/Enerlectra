export type EventMetadata = {
  eventId: string;
  timestamp: string;
  actorId: string;
  organizationId: string;
  version: number;
};

export enum EventType {
  OPERATIONAL_EVENT_RECORDED = 'operational.event_recorded',
  ELLIE_RECOMMENDATION_CREATED = 'ellie.recommendation_created',
  SITUATION_UPDATED = 'situation.updated',
  WORK_ITEM_UPDATED = 'work_item.updated',
}

export interface BaseDomainEvent {
  type: EventType;
  metadata: EventMetadata;
  payload: Record<string, unknown>;
}

export type DomainEvent = BaseDomainEvent;
