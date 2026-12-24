import type { OutgoingMessagePayload } from '../contracts/outgoing-message.js';

export class ResultMapper {
  map(result: unknown): OutgoingMessagePayload {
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
