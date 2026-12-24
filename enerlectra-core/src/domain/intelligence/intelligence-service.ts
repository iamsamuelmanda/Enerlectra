// domains/intelligence/intelligence-service.ts
import { ICommandHandler } from '../../core/registry/service-registry.js';
import { Command } from '../../core/contracts/commands.js';
import { ExecutionContext } from '../../core/workflow/execution-context.js';
import { EllieWorker } from './workers/ellie-worker.js';

export class IntelligenceService implements ICommandHandler {
  private readonly ellieWorker = new EllieWorker();

  async execute(command: Command, context: ExecutionContext) {
    context.logger.info('[IntelligenceService] Dispatching to EllieWorker', {
      correlationId: context.correlationId,
      commandType: command.type,
    });

    const rawText = (command.payload as { rawText?: unknown }).rawText;
    const userText = typeof rawText === 'string' ? rawText : '';
    try {
      const response = await this.ellieWorker.execute(userText, context);
      context.logger.info('[IntelligenceService] Inference complete');
      return response;
    } catch (error) {
      context.logger.error('[IntelligenceService] Worker failure', { error });
      throw error;
    }
  }
}
