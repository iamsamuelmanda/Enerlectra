import type { IncomingMessageEvent } from '../../core/contracts/incoming-message.js';

export type Intent = 'GenericQuery';

export class IntentResolver {
  resolve(event: IncomingMessageEvent): Intent {
    if (typeof event.text !== 'string' || event.text.trim().length === 0) {
      throw new Error('COMMAND_INPUT_REQUIRED');
    }
    return 'GenericQuery';
  }
}
