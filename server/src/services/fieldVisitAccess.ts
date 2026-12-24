// Who may see a site visit. A technician (someone who carries out work but can't assign it) sees and
// updates only the visits assigned to them; owners, dispatchers and managers see every visit, and
// read-only roles keep their read-only view. Enforced in every API route that reads or changes visits.
type Caller = { actorId: string; permissions: readonly string[] };

/** The actor whose visits this caller is limited to, or null when the caller isn't limited. */
export function fieldVisitAssigneeScope(t: Caller): string | null {
  const p = t.permissions;
  if (p.includes('work.assign') || p.includes('organization.manage')) return null;
  return p.includes('work.execute') ? t.actorId : null;
}

/** Whether this caller may see this visit at all. A hidden visit should answer "not found". */
export function canSeeFieldVisit(t: Caller, visit: { assigned_to?: unknown } | null | undefined): boolean {
  const scope = fieldVisitAssigneeScope(t);
  return !scope || (!!visit && visit.assigned_to === scope);
}
