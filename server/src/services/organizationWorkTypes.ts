export type OrganizationWorkType = {
  key: string;
  label: string;
  description?: string;
  source: 'PLATFORM' | 'ORGANIZATION';
};

export const PLATFORM_WORK_TYPES: readonly OrganizationWorkType[] = Object.freeze([
  { key: 'INVESTIGATE', label: 'Investigate', source: 'PLATFORM' },
  { key: 'CONTACT_CUSTOMER', label: 'Contact customer', source: 'PLATFORM' },
  { key: 'VISIT_SITE', label: 'Visit site', source: 'PLATFORM' },
  { key: 'RECONCILE_PAYMENT', label: 'Reconcile payment', source: 'PLATFORM' },
  { key: 'ESCALATE_EXTERNAL', label: 'Escalate externally', source: 'PLATFORM' },
]);

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,79}$/;

export function resolveOrganizationWorkTypes(
  profileConfiguration: Record<string, unknown> | null | undefined,
): OrganizationWorkType[] {
  const configured = profileConfiguration?.work_types;
  const byKey = new Map(PLATFORM_WORK_TYPES.map(item => [item.key, item]));
  if (configured === undefined) return [...byKey.values()];
  if (!Array.isArray(configured) || configured.length > 100) {
    throw new Error('INVALID_ORGANIZATION_WORK_TYPES');
  }
  for (const raw of configured) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('INVALID_ORGANIZATION_WORK_TYPE');
    }
    const item = raw as Record<string, unknown>;
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    const description = typeof item.description === 'string' ? item.description.trim() : undefined;
    if (!KEY_PATTERN.test(key) || !label || label.length > 80 ||
        description !== undefined && description.length > 500 ||
        typeof item.enabled !== 'boolean') {
      throw new Error('INVALID_ORGANIZATION_WORK_TYPE');
    }
    if (byKey.has(key)) throw new Error('DUPLICATE_OR_RESERVED_WORK_TYPE');
    if (item.enabled) byKey.set(key, {
      key, label, ...(description ? { description } : {}), source: 'ORGANIZATION',
    });
  }
  return [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function isOrganizationWorkTypeAllowed(
  workType: string,
  profileConfiguration: Record<string, unknown> | null | undefined,
): boolean {
  try {
    return resolveOrganizationWorkTypes(profileConfiguration).some(item => item.key === workType);
  } catch {
    return false;
  }
}
