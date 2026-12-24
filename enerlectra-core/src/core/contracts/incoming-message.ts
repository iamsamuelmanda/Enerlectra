export type MessageChannel = 'web' | 'api' | 'system';
export type InteractionType = 'text' | 'command' | 'system_event';

export interface UnifiedUser {
  id: string;
  organizationId: string;
}

export interface IncomingMessageEvent {
  eventId: string;
  correlationId: string;
  conversationId: string;
  timestamp: string;
  channel: MessageChannel;
  interaction: InteractionType;
  sender: UnifiedUser;
  text?: string;
  metadata?: Record<string, unknown>;
}
