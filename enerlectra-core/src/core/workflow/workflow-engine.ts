import crypto from 'node:crypto';
import type { IncomingMessageEvent } from '../contracts/incoming-message.js';
import type { Command } from '../contracts/commands.js';
import type { ExecutionContext } from './execution-context.js';
import type { ICommandBus } from '../bus/command-bus.js';
import type { MessageRouter } from '../routing/message-router.js';
import type { OutgoingMessageEvent, OutgoingMessagePayload } from '../contracts/outgoing-message.js';
import { logger } from '../services/logger.js';
import { IntentResolver } from '../../domain/intelligence/intent-resolver.js';
import { CommandFactory } from '../translation/command-factory.js';

export class WorkflowEngine {
  private readonly intentResolver = new IntentResolver();
  private readonly commandFactory = new CommandFactory();

  constructor(
    private readonly commandBus: ICommandBus,
    private readonly messageRouter: MessageRouter,
  ) {}

  async processIncomingMessage(event: IncomingMessageEvent, context: ExecutionContext): Promise<void> {
    const startedAt = performance.now();
    try {
      const intent = this.intentResolver.resolve(event);
      const command = this.commandFactory.create(intent, event);
      const result = await this.commandBus.dispatch(command, context);
      if (result === undefined || result === null) return;

      const payload = this.mapResultToPayload(result);
      const outgoing: OutgoingMessageEvent = {
        eventId: crypto.randomUUID(),
        correlationId: command.context.correlationId,
        timestamp: new Date().toISOString(),
        channel: event.channel,
        recipient: {
          id: event.sender.id,
          organizationId: event.sender.organizationId,
        },
        payload,
        metadata: { sourceCommandId: command.id, interactionType: event.interaction },
      };
      await this.messageRouter.route(outgoing, context);
    } catch (error) {
      logger.error({ error, correlationId: context.correlationId }, 'Failed to process trusted channel event');
      throw error;
    } finally {
      context.logger.info('Channel workflow completed', {
        correlationId: context.correlationId,
        durationMs: Number((performance.now() - startedAt).toFixed(2)),
      });
    }
  }

  private mapResultToPayload(result: unknown): OutgoingMessagePayload {
    if (typeof result === 'string') return { type: 'text', text: result };
    if (typeof result === 'object' && result !== null && 'text' in result &&
        typeof (result as { text?: unknown }).text === 'string') {
      return { type: 'text', text: (result as { text: string }).text };
    }
    return {
      type: 'text',
      text: JSON.stringify(result, null, 2),
      metadata: { format: 'json' },
    };
  }
}
