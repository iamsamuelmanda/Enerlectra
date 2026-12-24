export const INVITABLE_WORKSPACE_ROLES = ['OPERATOR', 'TECHNICIAN', 'FINANCE', 'VIEWER'] as const;

const JOIN_ROLE_DETAILS = {
  OPERATOR: { label: 'Operator', next: 'Start with the work areas you have access to on Home.' },
  TECHNICIAN: { label: 'Technician', next: 'Open Home to find your available field and service work.' },
  FINANCE: { label: 'Finance', next: 'Open Home to find the finance work areas available to you.' },
  VIEWER: { label: 'Viewer', next: 'You can view records your role allows, but you can’t change them. Ask a workspace administrator if you need to do more.' },
} as const;

export function workspaceRoleDetails(roleKey?: string) {
  const key = INVITABLE_WORKSPACE_ROLES.find(key => key === roleKey);
  return key ? JOIN_ROLE_DETAILS[key] : undefined;
}

export function ellieRoleAccessSummary(permissions?: readonly { key: string }[]) {
  if (!permissions) return 'The role permissions could not be checked here.';
  const keys = new Set(permissions.map(permission => permission.key));
  if (!keys.has('recommendation.read')) return 'This role does not include access to Ellie conversations.';
  if (!keys.has('recommendation.generate')) return 'Can read their own saved Ellie conversations, but cannot start a chat or send messages.';
  return 'Can chat with Ellie about records their role can access.';
}
