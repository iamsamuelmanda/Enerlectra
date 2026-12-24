import { ServiceRegistry } from '../core/registry/service-registry.js';
import { CommandBus } from '../core/bus/command-bus.js';
import { MessageRouter } from '../core/routing/message-router.js';
import { WorkflowEngine } from '../core/workflow/workflow-engine.js';
import { IntelligenceService } from '../domain/intelligence/intelligence-service.js';

export interface EnerlectraKernel {
  workflowEngine: WorkflowEngine;
  commandBus: CommandBus;
  messageRouter: MessageRouter;
  serviceRegistry: ServiceRegistry;
}

export function createKernel(): EnerlectraKernel {
  const serviceRegistry = new ServiceRegistry();
  serviceRegistry.register('GENERIC_QUERY', new IntelligenceService());
  const commandBus = new CommandBus(serviceRegistry);
  const messageRouter = new MessageRouter();
  const workflowEngine = new WorkflowEngine(commandBus, messageRouter);
  return { workflowEngine, commandBus, messageRouter, serviceRegistry };
}
