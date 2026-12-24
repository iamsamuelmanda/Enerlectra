export type OrganizationMembershipLink = {
  status?: unknown;
  organizations?: unknown;
};

/** PostgREST returns many-to-one embedded relationships as a single object. */
export function hasActiveOrganizationMembership(
  membership: OrganizationMembershipLink | null | undefined,
): boolean {
  if (!membership || membership.status !== 'ACTIVE') return false;
  const linked = membership.organizations;
  const organizations = Array.isArray(linked)
    ? linked
    : linked && typeof linked === 'object'
      ? [linked]
      : [];
  return organizations.some((organization) =>
    organization !== null &&
    typeof organization === 'object' &&
    !Array.isArray(organization) &&
    (organization as { status?: unknown }).status === 'ACTIVE'
  );
}

export const ELLIE_CONSEQUENCE_CLASSES = [
  'OBSERVATIONAL',
  'COMMUNICATION',
  'OPERATIONAL',
  'FINANCIAL',
  'PHYSICAL',
  'EXTERNAL_SYSTEM',
] as const;

export function isValidEllieGovernancePolicy(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const policy = value as Record<string, unknown>;
  if (Object.keys(policy).some(key => key !== 'blockedConsequenceClasses')) return false;
  const blocked = policy.blockedConsequenceClasses ?? [];
  return Array.isArray(blocked) &&
    blocked.length <= ELLIE_CONSEQUENCE_CLASSES.length &&
    blocked.every(item => typeof item === 'string' && ELLIE_CONSEQUENCE_CLASSES.includes(item as typeof ELLIE_CONSEQUENCE_CLASSES[number])) &&
    new Set(blocked).size === blocked.length;
}

export function isEllieConsequenceClassBlocked(policyValue: unknown, consequenceClass: string): boolean {
  if (policyValue == null) return false;
  if (!isValidEllieGovernancePolicy(policyValue)) return true;
  const policy = policyValue as { blockedConsequenceClasses?: string[] };
  return (policy.blockedConsequenceClasses ?? []).includes(consequenceClass);
}
