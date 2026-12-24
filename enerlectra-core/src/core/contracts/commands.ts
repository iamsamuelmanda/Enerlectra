import type { MessageChannel } from './incoming-message.js';

export type CommandType = 'GENERIC_QUERY';

export interface Command<T = unknown> {
  id: string;
  type: CommandType;
  payload: T;
  timestamp: string;
  context: {
    actorId: string;
    organizationId: string;
    correlationId: string;
    source: MessageChannel;
    initiatedBy: 'user' | 'system';
  };
}
