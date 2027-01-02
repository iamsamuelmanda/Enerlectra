/**
 * What every step in every work area means for the person reading it: who must move next, and what they do.
 * One table, so Ellie says the same about a job whether she is asked about the customer, the area or the whole business.
 */
export type Move = 'LATE' | 'STOPPED' | 'DO' | 'WAITING' | 'MOVING' | 'DONE';
export type StepArea = 'CUSTOMER_MANAGEMENT' | 'SITE_MANAGEMENT' | 'INSTALLATION' | 'COMMISSIONING' | 'WARRANTY' | 'MAINTENANCE' | 'FIELD_SERVICE'
  | 'PAYMENT_RECONCILIATION' | 'CUSTOMER_SUPPORT' | 'REMOTE_SERVICE' | 'MONITORING' | 'CONTRACT_MANAGEMENT' | 'PORTFOLIO_REPORTING';
export const AREA_STEPS: Record<StepArea, Record<string, readonly [Move, string]>> = {
  CUSTOMER_MANAGEMENT: { OPEN: ['DO', 'Contact the customer.'], CONTACTED: ['DO', 'They were contacted. Record their answer.'], QUALIFIED: ['DO', 'They are interested. Agree the next step or send a quote.'],
    ACTIVE: ['MOVING', 'The follow-up is under way.'], INACTIVE: ['DONE', 'Not active.'], CLOSED: ['DONE', 'Closed.'] },
  SITE_MANAGEMENT: { OPEN: ['DO', 'Set a date for the inspection.'], SCHEDULED: ['WAITING', 'The inspection has a date.'], IN_PROGRESS: ['MOVING', 'The inspection has started. Record what was found.'],
    INSPECTED: ['DO', 'Inspected. Review it and close it.'], ISSUES_FOUND: ['STOPPED', 'Problems were found. Fix them, then inspect again.'], CLOSED: ['DONE', 'Closed.'] },
  INSTALLATION: { OPEN: ['DO', 'Plan the installation.'], PLANNED: ['DO', 'Set a date, or start the work.'], SCHEDULED: ['WAITING', 'The installation has a date.'], IN_PROGRESS: ['MOVING', 'Finish the steps, then record the handover.'],
    ON_HOLD: ['STOPPED', 'On hold. Find out what is stopping it, then restart or cancel it.'], INSTALLED: ['DONE', 'Installed.'], CANCELLED: ['DONE', 'Cancelled.'] },
  COMMISSIONING: { OPEN: ['DO', 'Start the safety checks.'], IN_PROGRESS: ['MOVING', 'Finish the checks and record the results.'], FAILED: ['STOPPED', 'The safety check did not pass. Do not treat the system as safe until it is fixed and tested again.'],
    REQUIRES_RETEST: ['STOPPED', 'Test again after the failed safety check.'], PASSED: ['DO', 'Passed, but nobody has signed it off.'], ACCEPTED: ['DONE', 'Signed off.'] },
  WARRANTY: { OPEN: ['DO', 'Review the claim.'], UNDER_REVIEW: ['DO', 'Check the cover and decide the claim.'], APPROVED: ['DO', 'Approved. Arrange the repair or replacement.'], IN_REPAIR: ['MOVING', 'The repair is under way.'],
    RESOLVED: ['DONE', 'Resolved.'], REJECTED: ['DONE', 'Refused.'], CLOSED: ['DONE', 'Closed.'] },
  MAINTENANCE: { OPEN: ['DO', 'The plan is not switched on, so no servicing will happen yet.'], ACTIVE: ['WAITING', 'The next service has a date.'], PAUSED: ['STOPPED', 'Paused, so no servicing is happening. Restart it or cancel it.'],
    COMPLETED: ['DONE', 'Completed.'], CANCELLED: ['DONE', 'Cancelled.'] },
  FIELD_SERVICE: { OPEN: ['DO', 'Booked but not sent to a technician.'], DISPATCHED: ['WAITING', 'Sent. The technician has not accepted it yet.'], ACCEPTED: ['WAITING', 'The technician accepted it and has not left yet.'],
    EN_ROUTE: ['MOVING', 'The technician is on the way.'], ON_SITE: ['MOVING', 'The technician is on site.'], IN_PROGRESS: ['MOVING', 'Work has started. The report is still to come.'],
    COMPLETED: ['DONE', 'The visit is done.'], FAILED: ['DONE', 'The visit did not finish.'], CANCELLED: ['DONE', 'Cancelled.'] },
  PAYMENT_RECONCILIATION: { OPEN: ['DO', 'Not checked against the statement yet, so do not count it as paid.'], UNMATCHED: ['STOPPED', 'No matching money was found. Check the reference with the customer or provider.'],
    PARTIALLY_MATCHED: ['DO', 'Only part of the money was found. Follow up the rest.'], DISPUTED: ['STOPPED', 'Disputed. Settle it before counting it as paid.'], MATCHED: ['DO', 'The money was found. Finish the check.'], RESOLVED: ['DONE', 'Settled.'] },
  CUSTOMER_SUPPORT: { OPEN: ['DO', 'Give the case to someone and start on it.'], ASSIGNED: ['DO', 'Someone has it but has not started.'], IN_PROGRESS: ['MOVING', 'Someone is working on it.'], WAITING_CUSTOMER: ['WAITING', 'Waiting for the customer to answer.'],
    RESOLVED: ['DONE', 'Resolved.'], CLOSED: ['DONE', 'Closed.'] },
  REMOTE_SERVICE: { REQUESTED: ['DO', 'Review the request and send it for approval.'], APPROVAL_PENDING: ['WAITING', 'Waiting for approval. Nothing may start before that.'], APPROVED: ['DO', 'Approved. Pass every safety check before starting.'],
    ACTIVE: ['MOVING', 'The session is running. End it when the work is done.'], COMPLETED: ['DONE', 'Completed.'], REJECTED: ['DONE', 'Refused.'], ABORTED: ['DONE', 'Stopped early.'] },
  MONITORING: { OPEN: ['DO', 'Nobody has looked at this alert yet.'], ACKNOWLEDGED: ['DO', 'Seen, but nobody has started looking into it.'], INVESTIGATING: ['MOVING', 'Someone is looking into it.'], ESCALATED: ['STOPPED', 'Passed up because it could not be solved. Decide what happens next.'],
    RESOLVED: ['DONE', 'Closed.'], IGNORED: ['DONE', 'Ignored.'] },
  CONTRACT_MANAGEMENT: { DRAFT: ['DO', 'Finish the draft and send it for review.'], IN_REVIEW: ['WAITING', 'Being reviewed. It is not in force yet.'], ACTIVE: ['MOVING', 'In force.'], EXPIRED: ['DONE', 'Ended.'], TERMINATED: ['DONE', 'Terminated.'] },
  PORTFOLIO_REPORTING: { ACTIVE: ['MOVING', 'In use.'], PAUSED: ['STOPPED', 'Paused, so it is not being produced.'], ARCHIVED: ['DONE', 'Archived.'] },
};

/** A date as people here read it. The year is shown only when it could be mistaken for this one. */
export const onDay = (value: string, now = new Date()) => { const when = new Date(value.length === 10 ? value + 'T00:00:00Z' : value);
  return when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(Math.abs(when.getTime() - now.getTime()) > 300 * 86_400_000 ? { year: 'numeric' } : {}), timeZone: 'Africa/Lusaka' }); };

export type StepRow = { status: string; due_at?: string | null; scheduled_start?: string | null; scheduled_end?: string | null; owner_id?: string | null; assigned_to?: string | null;
  effective_to?: string | null; obligations?: unknown; service_delivery_status?: string | null; collection_obligation_id?: string | null; collection_allocation_id?: string | null };
/** Where one record stands. A step nobody has described is said to be unknown, never passed off as fine. */
export function stepOf(area: StepArea, row: StepRow, now: Date): { move: Move; text: string } {
  const known = AREA_STEPS[area][row.status];
  if (!known) return { move: 'DO', text: 'I don’t recognise its step (' + row.status.toLowerCase().replaceAll('_', ' ') + '), so open it and check.' };
  const [move, text] = known, today = new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
  if (area === 'PAYMENT_RECONCILIATION') {
    if (row.service_delivery_status === 'FAILED') return { move: 'STOPPED', text: 'The money arrived but the customer did not get their token or credit.' };
    if (['MATCHED', 'PARTIALLY_MATCHED'].includes(row.status) && row.collection_obligation_id && !row.collection_allocation_id) return { move: 'DO', text: 'The money was found but not taken off what the customer owes.' };
  }
  if (move === 'DONE') return { move, text };
  if (area === 'FIELD_SERVICE') {
    const end = row.scheduled_end ?? row.scheduled_start, over = end && Date.parse(end) < now.getTime();
    if (!over) return { move, text: row.scheduled_start ? text + ' It is set for ' + onDay(row.scheduled_start) + '.' : 'No date is set. ' + text };
    return { move: 'LATE', text: row.status === 'OPEN' ? 'It was never sent to a technician. Choose a new time and send it.' : ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE'].includes(row.status) ? 'The time has passed and nobody has recorded arriving.' : 'It started, but the report is still missing.' };
  }
  if (area === 'CONTRACT_MANAGEMENT' && row.status === 'ACTIVE') {
    if (row.effective_to && row.effective_to.slice(0, 10) < today) return { move: 'LATE', text: 'It ended on ' + onDay(row.effective_to) + ' but is still marked active. Renew it or close it.' };
    const late = (Array.isArray(row.obligations) ? row.obligations : []).filter((item: any) => item && typeof item.id === 'string' && !['COMPLETED', 'CANCELLED'].includes(item.status) && typeof item.dueAt === 'string' && item.dueAt.slice(0, 10) < today) as Array<{ title: string; dueAt: string }>;
    if (late.length) return { move: 'LATE', text: '“' + late[0].title + '” was promised by ' + onDay(late[0].dueAt) + ' and is not done' + (late.length > 1 ? ', with ' + (late.length - 1) + ' more like it.' : '.') };
    if (row.effective_to && Date.parse(row.effective_to) < now.getTime() + 30 * 86_400_000) return { move: 'DO', text: 'It ends on ' + onDay(row.effective_to) + '. Renew it or agree to stop.' };
  }
  if (row.due_at && row.due_at.slice(0, 10) < today) return { move: move === 'STOPPED' ? 'STOPPED' : 'LATE', text: 'It was due ' + onDay(row.due_at) + '. ' + (area === 'MAINTENANCE' && row.status === 'ACTIVE' ? 'Schedule the service.' : text) };
  return { move, text: text + (row.due_at && move !== 'STOPPED' ? ' It is due ' + onDay(row.due_at) + '.' : '') };
}

/** The everyday names people use for each work area. */
const NAMES: ReadonlyArray<readonly [string, string]> = [
  ['CUSTOMER_MANAGEMENT', 'customers?|customer (?:management|follow-?ups)|leads'], ['SITE_MANAGEMENT', 'sites?|sites? and equipment|site management|(?:site )?inspections?'], ['INSTALLATION', 'installations?|installs'],
  ['COMMISSIONING', 'commissioning|safety checks?'], ['WARRANTY', 'warrant(?:y|ies)|warranty claims?|claims'], ['MAINTENANCE', 'maintenance|servicing|services?'],
  ['FIELD_SERVICE', 'field service|service (?:&|and) repair(?: jobs)?|repairs?|(?:(?:site|field|technician|service|repair|customer) )?visits?|(?:service|repair) jobs?|call-?outs?|technicians?|dispatch'], ['PAYMENT_RECONCILIATION', 'payment (?:reconciliation|checks?|matching)|reconciliation'],
  ['COLLECTIONS', 'collections?|payment follow-?ups?|late payments'], ['CUSTOMER_SUPPORT', '(?:customer )?support|(?:support )?cases'], ['REMOTE_SERVICE', 'remote (?:service|support|sessions?)'], ['MONITORING', 'monitoring|(?:equipment )?alerts|(?:equipment )?faults'],
  ['CONTRACT_MANAGEMENT', 'contracts?|contract management|agreements'], ['PORTFOLIO_REPORTING', '(?:portfolio )?report(?:s|ing)'], ['STOCK', 'stock|inventory|purchasing|suppliers|purchase orders'], ['PAYGO', 'pay-?go|pay[- ]as[- ]you[- ]go(?: accounts)?|paygo accounts'], ['SALES', 'sales|quotes?(?: and invoices)?|quotes|invoices|invoicing'],
];
const WHOLE = '(?:the |our |my )?(?:whole |entire )?(?:business|company|workspace|operations?)|(?:all|every|each)(?: of)?(?: the| our| my)? (?:work )?areas?|everywhere|everything';
const LATE = '(?:open|late|overdue|outstanding|stuck|blocked|on hold|pending|unfinished|waiting)';
/** A question about one work area, or about all of them. Returns the area’s key, or ALL. */
export function areaQuestion(text: string): string | null {
  const clean = text.toLowerCase().replace(/[’]/g, '\''), a = '(?:the |our |my )?(.{2,60}?)(?: work area| area)?(?: now| today| at the moment| right now)?';
  const hit = [
    '(?:what\'s|what is|whats|anything|is there anything|is anything) (?:happening|going on|new|next|left|' + LATE + '|the (?:status|situation|position|state))(?: now)? (?:with|for|in|on|at|of|across) ' + a,
    '(?:what|anything|is there anything)(?: that)? needs? (?:doing|attention|my attention|to be done|to happen|fixing)(?: next)? (?:with|for|in|on|across) ' + a,
    '(?:what should (?:we|i) do|what do (?:we|i) (?:need to )?do)(?: next| first)? (?:with|for|in|on|about|across) ' + a, 'how (?:is|are) ' + a + '(?: doing| going| looking| getting on)?',
    '(?:give|get|show) me (?:an? )?(?:full |quick )?(?:update|summary|overview|report) (?:on|about|for|of) ' + a, '(?:update|brief) me on ' + a, '(?:go|run|walk|take me|walk me|talk me) through ' + a,
    '(?:are there |is there |do we have )?any (?:problems?|issues?|delays?|work|jobs|' + LATE + ' (?:work|jobs|items)) (?:with|in|on|across) ' + a, '(?:which|what) ' + a + ' (?:is|are) ' + LATE, '(?:what\'s|what is) (?:wrong|the problem) (?:with|in) ' + a,
    '(?:are|is) (?:there )?any ' + a + ' ' + LATE, a + ' (?:status|update|summary|overview)',
  ].map(pattern => new RegExp('^' + pattern + '$').exec(clean)).find(Boolean);
  const name = hit?.[1]?.trim();
  if (!name) return null;
  if (new RegExp('^(?:' + WHOLE + ')$').test(name)) return 'ALL';
  return NAMES.find(([, words]) => new RegExp('^(?:' + words + ')$').test(name))?.[0] ?? null;
}
