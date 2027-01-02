// Home, the native alert record, and Ellie share the same status guidance.
export const MONITORING_NEXT_STEPS: Readonly<Record<string,string>> = Object.freeze({
  OPEN: 'Review the alert and acknowledge it or start investigating.',
  ACKNOWLEDGED: 'Review the evidence and choose whether to investigate or resolve.',
  INVESTIGATING: 'Record what you find and resolve the alert when the evidence supports it.',
  ESCALATED: 'Review the escalation and update the alert with the outcome.',
});
export const MONITORING_ASSIGNMENT_NEXT_STEP = 'Assign this alert to someone who can investigate it.';

export const MONITORING_REPAIRED_NEXT_STEP = 'The repair is finished. Record what fixed it and close the alert.';

export const MONITORING_IN_REPAIR_NEXT_STEP = 'The repair is under way in a customer case. Close this alert once the case is resolved.';

export const MONITORING_VISIT_FAILED_NEXT_STEP = 'The case was closed, but its last visit did not finish. Check the equipment works before closing this alert, or reopen the case.';

/** visitFailed: the linked case was closed after a visit that did not finish, so nothing says it was repaired. inRepair: a customer case was opened from this alert, so nobody else needs to be sent to look at it. repaired: the customer case or warranty claim opened from this alert is already finished. */
export function monitoringAlertNextStep(status: unknown, ownerId: unknown, permissions: readonly string[], actorId?: string, repaired = false, inRepair = false, visitFailed = false) {
  if (typeof status !== 'string' || !Object.hasOwn(MONITORING_NEXT_STEPS, status)) return null;
  const mayAssign = permissions.includes('work.assign');
  const mayClose = permissions.includes('work.execute') && (ownerId === null || ownerId === actorId || mayAssign);
  if (repaired && mayClose) return MONITORING_REPAIRED_NEXT_STEP;
  if (visitFailed && mayClose) return MONITORING_VISIT_FAILED_NEXT_STEP;
  if (inRepair && !repaired && mayClose) return MONITORING_IN_REPAIR_NEXT_STEP;
  if (permissions.includes('work.execute') && mayAssign && ownerId === null) return MONITORING_ASSIGNMENT_NEXT_STEP;
  if (!permissions.includes('work.execute') || (ownerId !== null && ownerId !== actorId && !mayAssign)) {
    return 'Review the alert in Monitoring. Ask an authorised team member to update it.';
  }
  return MONITORING_NEXT_STEPS[status];
}

/** Alert closure tracks investigation, not physical service restoration. */
export function monitoringAlertOutcomeMeaning(status: unknown) {
  return {
    alertWorkflowClosed: status === 'RESOLVED' || status === 'IGNORED',
    serviceRestorationVerified: false as const,
  };
}
