import { ExecutionContext } from '../../../core/workflow/execution-context.js';
import { askEllie } from '../../../ai/ellie.js';
import {googleSafeInferenceEnv} from '../../../ai/inference-adapter.js';

export class EllieWorker {
  async execute(userText: string, context: ExecutionContext): Promise<string> {
    if (typeof userText !== 'string' || userText.trim().length === 0) {
      throw new Error('ELLIE_MESSAGE_REQUIRED');
    }

    const canonical = context.ellieContext;
    if (!canonical) {
      throw new Error('CANONICAL_ELLIE_CONTEXT_REQUIRED');
    }
    if (canonical.actorId !== context.actorId || canonical.organizationId !== context.organizationId) {
      throw new Error('ELLIE_TENANT_CONTEXT_MISMATCH');
    }

    context.logger.info('[EllieWorker] Executing inference with canonical organization context', {
      actorId: context.actorId,
      organizationId: context.organizationId,
      correlationId: context.correlationId,
    });

    try {
      return await askEllie(userText.trim(), JSON.stringify(canonical), {env:googleSafeInferenceEnv()});
    } catch (error) {
      context.logger.error('[EllieWorker] Cognitive Engine Failure', { error });
      throw error;
    }
  }
}
