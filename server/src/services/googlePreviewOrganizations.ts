// Preview grants are operator-configured, exact organization UUIDs, not tenant-supplied data.
// Keep the legacy single-ID variable separate: malformed lists never broaden access.
const organizationUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PREVIEW_ORGANIZATIONS = 10;

export function previewOrganizationAllowed(
  organizationId: string | undefined,
  legacyId: string | undefined,
  explicitIds: string | undefined,
): boolean {
  if (!organizationId || !organizationUuid.test(organizationId)) return false;
  const id = organizationId.toLowerCase();
  const legacy = legacyId?.trim();
  if (legacy && organizationUuid.test(legacy) && legacy.toLowerCase() === id) return true;
  if (!explicitIds) return false;
  const ids = explicitIds.split(',').map(part => part.trim().toLowerCase());
  if (ids.length > MAX_PREVIEW_ORGANIZATIONS || !ids.every(part => organizationUuid.test(part))) return false;
  return ids.includes(id);
}
