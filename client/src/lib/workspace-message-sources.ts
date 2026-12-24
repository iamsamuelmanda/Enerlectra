import type { WorkspaceCapability } from '@/lib/operational-api';

const messageResources = new Set(['whatsapp_messages', 'gmail_messages']);

export function isWorkspaceMessageCapability(capability: WorkspaceCapability) {
  return capability.resourceKeys.some(resource => messageResources.has(resource));
}
