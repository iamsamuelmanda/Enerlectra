import {
  roleBlueprintForKey,
  rolesForBusinessModels,
  type TeamStructure,
} from './operating-model-blueprints';

export const INVITABLE_WORKSPACE_ROLES = ['OPERATOR', 'TECHNICIAN', 'FINANCE', 'VIEWER'] as const;

export function workspaceRoleDetails(
  roleKey?: string,
  businessModels: readonly string[] = [],
  teamStructure: TeamStructure = 'TEAM',
) {
  const key = INVITABLE_WORKSPACE_ROLES.find(item => item === roleKey);
  if (!key) return undefined;
  const blueprint = roleBlueprintForKey(key, businessModels, teamStructure);
  if (!blueprint) return undefined;
  return {
    label: blueprint.label,
    shortLabel: blueprint.shortLabel,
    summary: blueprint.summary,
    next: blueprint.nextStep,
  };
}

export function workspaceRoleOptions(
  businessModels: readonly string[] = [],
  teamStructure: TeamStructure = 'TEAM',
) {
  return rolesForBusinessModels(businessModels, teamStructure).filter(item => item.role !== 'OWNER');
}

export function ellieRoleAccessSummary(permissions?: readonly { key: string }[]) {
  if (!permissions) return 'The role permissions could not be checked here.';
  const keys = new Set(permissions.map(permission => permission.key));
  if (!keys.has('recommendation.read')) return 'This role does not include access to Ellie conversations.';
  if (!keys.has('recommendation.generate')) return 'Can read their own saved Ellie conversations, but cannot start a chat or send messages.';
  return 'Can chat with Ellie about records their role can access.';
}
