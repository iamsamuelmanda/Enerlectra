import crypto from 'node:crypto';
import type { IncomingMessageEvent } from '../contracts/incoming-message.js';
import type { Command } from '../contracts/commands.js';
import type { Intent } from '../../domain/intelligence/intent-resolver.js';

export class CommandFactory {
  create(_intent: Intent, event: IncomingMessageEvent): Command {
    const actorId = event.sender?.id;
    const organizationId = event.sender?.organizationId;
    if (!actorId || !organizationId) throw new Error('TRUSTED_TENANT_CONTEXT_REQUIRED');
    const rawText = (event.text ?? '').trim();
    if (!rawText) throw new Error('COMMAND_INPUT_REQUIRED');
    return {
      id: crypto.randomUUID(),
      type: 'GENERIC_QUERY',
      payload: {
        rawText,
        channel: event.channel,
        interaction: event.interaction,
        metadata: event.metadata ?? {},
      },
      timestamp: new Date().toISOString(),
      context: {
        actorId,
        organizationId,
        correlationId: event.correlationId || crypto.randomUUID(),
        source: event.channel,
        initiatedBy: 'user',
      },
    };
  }
}
