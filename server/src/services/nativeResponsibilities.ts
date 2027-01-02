import type { SupabaseClient } from '@supabase/supabase-js';
import { NATIVE_RECORD_DOMAINS } from './nativeRecordDomains.js';
import { listTeamResponsibilities } from './commerceResponsibilities.js';
import { listProjectResponsibilities } from './projectResponsibilities.js';
import { quoteCustomerReplies } from './quoteCustomerReplies.js';

// Project only responsibilities that already exist on native records. Keep
// lifecycle semantics in each source, not in a new Work or approvals table.
const SOURCES = [
  { key: 'CUSTOMER_SUPPORT', owner: 'owner_id', label: 'Customer support',
    statuses: ['OPEN', 'ASSIGNED', 'IN_PROGRESS'], next: 'Review the case and take the next support step.' },
  { key: 'PAYMENT_RECONCILIATION', owner: 'owner_id', label: 'Payment reconciliation',
    statuses: ['OPEN', 'UNMATCHED', 'PARTIALLY_MATCHED', 'DISPUTED', 'MATCHED'], next: 'Review the transaction and settlement evidence.' },
  { key: 'FIELD_SERVICE', owner: 'assigned_to', label: 'Service & repair jobs',
    statuses: ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS'], next: 'Open the assigned service job to see its next step.' },
  { key: 'WARRANTY', owner: 'owner_id', label: 'Warranty',
    statuses: ['OPEN', 'UNDER_REVIEW', 'APPROVED', 'IN_REPAIR'], next: 'Review the claim or its service disposition.' },
  { key: 'CUSTOMER_MANAGEMENT', owner: 'owner_id', label: 'Customer follow-ups',
    statuses: ['OPEN', 'CONTACTED', 'QUALIFIED', 'ACTIVE'], next: 'Follow up with the customer.' },
] as const;

const fieldNextStep: Readonly<Record<string,string>> = {
  DISPATCHED: 'Accept the visit and check the appointment.',
  ACCEPTED: 'Record your departure when you leave for the site.',
  EN_ROUTE: 'Record your arrival when you reach the site.',
  ON_SITE: 'Start the work on site.',
  IN_PROGRESS: 'Save the service report and complete the visit.',
};

export function nativeResponsibilityAssignmentColumn(capability: string) {
  return SOURCES.find(source => source.key === capability)?.owner;
}

// Support cases and warranty claims can send a technician. Their next step depends
// on the visit: still booked, or finished and waiting for the case to be resolved.
const VISIT_SOURCES = new Set(['CUSTOMER_SUPPORT', 'WARRANTY']);
const finishedVisitStep: Readonly<Record<string, Record<string, string>>> = {
  CUSTOMER_SUPPORT: {
    COMPLETED: 'The site visit is done. Review the visit report and resolve the case.',
    FAILED: 'The site visit did not finish. Arrange another visit or update the customer.',
    CANCELLED: 'The site visit was cancelled. Arrange another visit or resolve the case.',
  },
  WARRANTY: {
    COMPLETED: 'The site visit is done. Review the visit report and record the claim outcome.',
    FAILED: 'The site visit did not finish. Arrange another visit before deciding the claim.',
    CANCELLED: 'The site visit was cancelled. Arrange another visit or record the claim outcome.',
  },
};
const openVisitStep = 'A site visit is booked. Check its progress before closing this record.';

async function visitStepsFor(db: SupabaseClient, organizationId: string, capability: string,
  rows: Array<{ id: string; latestServiceVisit?: unknown }>) {
  const steps = new Map<string, string>();
  if (!VISIT_SOURCES.has(capability) || !rows.length) return steps;
  const links = await db.from('service_case_field_visits').select('source_record_id,field_service_order_id')
    .eq('organization_id', organizationId).eq('source_capability', capability)
    .in('source_record_id', rows.map(row => row.id));
  if (links.error) throw links.error;
  const visitIds = (links.data ?? []).map(link => link.field_service_order_id);
  const visits = visitIds.length
    ? await db.from('field_service_orders').select('id,status').eq('organization_id', organizationId).in('id', visitIds)
    : { data: [], error: null };
  if (visits.error) throw visits.error;
  const openVisit = new Set((visits.data ?? []).filter(visit => !['COMPLETED', 'FAILED', 'CANCELLED'].includes(visit.status)).map(visit => visit.id));
  for (const link of links.data ?? []) if (openVisit.has(link.field_service_order_id)) steps.set(link.source_record_id, openVisitStep);
  for (const row of rows) {
    if (steps.has(row.id)) continue;
    const latest = row.latestServiceVisit as { status?: unknown } | null | undefined;
    const step = typeof latest?.status === 'string' ? finishedVisitStep[capability]?.[latest.status] : undefined;
    if (step) steps.set(row.id, step);
  }
  return steps;
}

// Payment checks: the money must reach the right account and the customer must get their token.
type PaymentRow = { status?: string; collection_obligation_id?: string | null; collection_allocation_id?: string | null; service_delivery_status?: string };
function paymentNextStep(row: PaymentRow): string | undefined {
  if (row.service_delivery_status === 'FAILED') return 'The token or credit did not arrive. Follow the linked support case.';
  const settled = ['MATCHED', 'PARTIALLY_MATCHED'].includes(String(row.status));
  if (settled && row.collection_obligation_id && !row.collection_allocation_id) return 'Apply this payment to what the customer owes.';
  if (row.service_delivery_status === 'PENDING') return 'Confirm the customer received their token or credit.';
  return undefined;
}

const LIMIT = 8;
type CurrentContext = { organizationId: string; actorId: string; permissions: readonly string[];
  operatingContext: { capabilities: readonly string[] } };

// ref names the kind of record when an area has several; shared marks work the whole team sees.
type ResponsibilityItem = { id: string; ref?: string; shared?: boolean; rank?: 0 | 1; capability: string; capabilityLabel: string; title: string; nextStep: string; updatedAt: string; dueAt: string | null; href: string };
type ResponsibilityGroup = { key: string; label: string; href: string; items: ResponsibilityItem[] };

async function unassignedWork(db: SupabaseClient, organizationId: string, key: 'CUSTOMER_SUPPORT' | 'WARRANTY' | 'FIELD_SERVICE'): Promise<ResponsibilityGroup> {
  const source = SOURCES.find(entry => entry.key === key)!, base = '/workspace/capabilities/' + key, visit = key === 'FIELD_SERVICE';
  let query = db.from(NATIVE_RECORD_DOMAINS[key].table).select('id,title,updated_at,due_at' + (visit ? ',assigned_to,scheduled_start' : ',latestServiceVisit:details->latestServiceVisit'))
    .eq('organization_id', organizationId);
  // A visit is still waiting until it is sent, even when a technician was already chosen.
  query = visit ? query.eq('status', 'OPEN') : query.is('owner_id', null).in('status', source.statuses);
  const { data, error } = await query.order('updated_at', { ascending: false }).order('id').limit(LIMIT + 1);
  if (error) throw error;
  const rows = (data ?? []) as unknown as Array<{ id: string; title?: string | null; updated_at: string; due_at?: string | null; assigned_to?: string | null; scheduled_start?: string | null; latestServiceVisit?: unknown }>;
  const visitSteps = await visitStepsFor(db, organizationId, key, rows);
  return { key, label: source.label, href: base, items: rows.map(row => ({
    id: row.id, shared: true, capability: key, capabilityLabel: source.label, title: row.title?.trim() || source.label,
    nextStep: visit ? row.assigned_to ? 'The visit is booked. Send it to the technician.' : 'Choose a technician and send the visit.'
      : visitSteps.get(row.id) ?? 'Nobody has this yet. Give it to someone.',
    updatedAt: row.updated_at, dueAt: (visit ? row.scheduled_start : row.due_at) ?? null, href: base + '?recordId=' + encodeURIComponent(row.id) + (visit ? '&manageVisit=1' : '') })) };
}

/** A visit whose time has passed with nobody there. The technician may have forgotten, so whoever sends people out is told. */
async function missedVisits(db: SupabaseClient, organizationId: string, now = new Date()): Promise<ResponsibilityGroup> {
  const base = '/workspace/capabilities/FIELD_SERVICE';
  const { data, error } = await db.from('field_service_orders').select('id,title,updated_at,scheduled_start,scheduled_end').eq('organization_id', organizationId)
    .in('status', ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE']).lt('scheduled_end', now.toISOString()).order('scheduled_end').order('id').limit(LIMIT + 1);
  if (error) throw error;
  return { key: 'FIELD_SERVICE', label: 'Service & repair jobs', href: base, items: ((data ?? []) as Array<{ id: string; title?: string | null; updated_at: string; scheduled_end: string }>).map(row => ({
    id: row.id, ref: 'MISSED_VISIT', shared: true, rank: 0, capability: 'FIELD_SERVICE', capabilityLabel: 'Service & repair jobs', title: row.title?.trim() || 'Site visit',
    nextStep: 'The visit time has passed and nobody has recorded arriving. Call the technician or move the visit.', updatedAt: row.updated_at, dueAt: row.scheduled_end, href: base + '?recordId=' + encodeURIComponent(row.id) + '&manageVisit=1' })) };
}

/** A job with no case of its own, whose visit failed. It was handed to the technician, so whoever sends people out is told. */
async function failedWorkVisits(db: SupabaseClient, organizationId: string, now: Date): Promise<ResponsibilityGroup> {
  const group: ResponsibilityGroup = { key: 'WORK', label: 'Jobs', href: '/workspace', items: [] };
  const failed = await db.from('field_service_orders').select('id').eq('organization_id', organizationId).eq('status', 'FAILED')
    .gte('updated_at', new Date(now.getTime() - 30 * 86_400_000).toISOString()).order('updated_at', { ascending: false }).order('id').limit(50);
  if (failed.error) throw failed.error;
  if (!failed.data?.length) return group;
  const links = await db.from('work_item_field_visits').select('work_item_id').eq('organization_id', organizationId).in('field_service_order_id', failed.data.map(row => row.id));
  if (links.error) throw links.error;
  const ids = [...new Set((links.data ?? []).map(row => row.work_item_id as string))];
  if (!ids.length) return group;
  const [jobs, all] = await Promise.all([
    db.from('work_items').select('id,title,updated_at,due_at').eq('organization_id', organizationId).in('id', ids).in('status', ['OPEN', 'ASSIGNED', 'IN_PROGRESS']).order('updated_at', { ascending: false }).order('id'),
    db.from('work_item_field_visits').select('work_item_id,field_service_order_id').eq('organization_id', organizationId).in('work_item_id', ids)]);
  if (jobs.error || all.error) throw jobs.error ?? all.error;
  const visits = all.data?.length ? await db.from('field_service_orders').select('id').eq('organization_id', organizationId).in('id', all.data.map(row => row.field_service_order_id)).not('status', 'in', '(FAILED,CANCELLED)') : { data: [], error: null };
  if (visits.error) throw visits.error;
  const live = new Set((visits.data ?? []).map(row => row.id)), covered = new Set((all.data ?? []).filter(link => live.has(link.field_service_order_id)).map(link => link.work_item_id));
  group.items = (jobs.data ?? []).filter(row => !covered.has(row.id)).slice(0, LIMIT + 1).map(row => ({ id: row.id, ref: 'FAILED_VISIT', shared: true, rank: 0 as const, capability: 'WORK', capabilityLabel: 'Job', title: row.title?.trim() || 'Job',
    nextStep: 'The site visit did not finish. Book another visit.', updatedAt: row.updated_at, dueAt: row.due_at ?? null, href: '/workspace/work/' + encodeURIComponent(row.id) }));
  return group;
}

export async function listNativeResponsibilities(db: SupabaseClient, context: CurrentContext, now = new Date()) {
  const groups: ResponsibilityGroup[] = await Promise.all(SOURCES.filter(source => {
    const { read, write } = NATIVE_RECORD_DOMAINS[source.key];
    return context.operatingContext.capabilities.includes(source.key)
      && context.permissions.includes(read) && context.permissions.includes(write);
  }).map(async source => {
    const base = '/workspace/capabilities/' + source.key;
    // Never fetch full rows, contacts, amounts or provider evidence for Home.
    // Payment titles are also omitted because they may contain private details.
    const fields = (source.key === 'PAYMENT_RECONCILIATION' ? 'id,status,updated_at,collection_obligation_id,collection_allocation_id,service_delivery_status' : source.key === 'FIELD_SERVICE' ? 'id,title,status,updated_at'
      : VISIT_SOURCES.has(source.key) ? 'id,title,updated_at,latestServiceVisit:details->latestServiceVisit' : 'id,title,updated_at') + ',due_at';
    const { data, error } = await db.from(NATIVE_RECORD_DOMAINS[source.key].table)
      .select(fields).eq('organization_id', context.organizationId)
      .eq(source.owner, context.actorId).in('status', source.statuses)
      .order('updated_at', { ascending: false }).order('id').limit(LIMIT + 1);
    if (error) throw error;
    const rows = (data ?? []) as unknown as Array<PaymentRow & { id: string; title?: string | null; status?: string; updated_at: string; due_at?: string | null; latestServiceVisit?: unknown }>;
    const visitSteps = await visitStepsFor(db, context.organizationId, source.key, rows);
    return { key: source.key, label: source.label, href: base,
      items: rows.map(row => ({
        id: row.id, capability: source.key, capabilityLabel: source.label,
        title: row.title?.trim() || (source.key === 'PAYMENT_RECONCILIATION' ? 'Assigned payment check' : source.label),
        nextStep: source.key === 'FIELD_SERVICE' ? fieldNextStep[row.status ?? ''] ?? source.next
          : source.key === 'PAYMENT_RECONCILIATION' ? paymentNextStep(row) ?? source.next : visitSteps.get(row.id) ?? source.next, updatedAt: row.updated_at, dueAt: row.due_at ?? null, href: base + '?recordId=' + encodeURIComponent(row.id),
      })) };
  }));
  // Work nobody has been given yet: whoever hands out work sees it, so a case, claim or booked visit is never lost.
  if (context.permissions.includes('work.assign')) groups.push(...await Promise.all((['CUSTOMER_SUPPORT', 'WARRANTY', 'FIELD_SERVICE'] as const).filter(key =>
    context.operatingContext.capabilities.includes(key) && context.permissions.includes(NATIVE_RECORD_DOMAINS[key].read) && context.permissions.includes(NATIVE_RECORD_DOMAINS[key].write))
    .map(key => unassignedWork(db, context.organizationId, key))), ...(context.operatingContext.capabilities.includes('FIELD_SERVICE')
    && context.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.read) && context.permissions.includes(NATIVE_RECORD_DOMAINS.FIELD_SERVICE.write) ? [await missedVisits(db, context.organizationId, now), ...(context.permissions.includes('work.read') ? [await failedWorkVisits(db, context.organizationId, now)] : [])] : []));
  // A customer answered a quote from their own phone. Everyone who can write quotes sees it until
  // the invoice is raised or the quote is closed; without this nobody would know they had replied.
  if (context.operatingContext.capabilities.includes('SALES') && context.permissions.includes('sales.read') && context.permissions.includes('sales.write')) {
    const { data, error } = await db.from('quotes').select('id,quote_number,status,updated_at')
      .eq('organization_id', context.organizationId).eq('status', 'SENT').order('updated_at', { ascending: false }).order('id').limit(200);
    if (error) throw error;
    const quotes = (data ?? []) as Array<{ id: string; quote_number: string; status: string; updated_at: string }>;
    const replies = await quoteCustomerReplies(db, context.organizationId, quotes);
    groups.push({ key: 'SALES', label: 'Quotes and invoices', href: '/workspace/capabilities/SALES',
      items: quotes.filter(quote => replies.has(quote.id)).map(quote => {
        const reply = replies.get(quote.id)!;
        return { id: quote.id, capability: 'SALES', capabilityLabel: 'Quotes and invoices',
          title: 'Customer ' + (reply.decision === 'APPROVED' ? 'approved' : 'declined') + ' quote ' + quote.quote_number,
          nextStep: reply.decision === 'APPROVED' ? 'Raise the invoice.' : 'Call them, or close the quote.',
          updatedAt: reply.decidedAt, dueAt: null, href: '/workspace/capabilities/SALES?quoteId=' + encodeURIComponent(quote.id) };
      }) });
  }
  // The technician's own "accept the visit" gives way to the warning that its time has passed.
  const missed = new Set(groups.flatMap(group => group.items.filter(item => item.ref === 'MISSED_VISIT').map(item => item.id)));
  for (const group of groups) if (group.key === 'FIELD_SERVICE') group.items = group.items.filter(item => item.ref === 'MISSED_VISIT' || !missed.has(item.id));
  const [team, projects] = await Promise.all([listTeamResponsibilities(db, context, now), listProjectResponsibilities(db, context, now)]);
  groups.push(...team, ...projects);
  // Separate jobs assigned to this person (for example one created from a follow-up). They
  // open on their own page.
  if (context.permissions.includes('work.read')) {
    const { data, error } = await db.from('work_items').select('id,title,status,updated_at,due_at')
      .eq('organization_id', context.organizationId).eq('assigned_actor_id', context.actorId)
      .in('status', ['OPEN', 'ASSIGNED', 'IN_PROGRESS'])
      .order('updated_at', { ascending: false }).order('id').limit(LIMIT + 1);
    if (error) throw error;
    groups.push({ key: 'WORK', label: 'Jobs', href: '/workspace',
      items: (data ?? []).map((row: any) => ({
        id: row.id, capability: 'WORK', capabilityLabel: 'Job', title: row.title?.trim() || 'Job',
        nextStep: row.status === 'IN_PROGRESS' ? 'Finish the job and record what was done.' : 'Start the job when you begin.',
        updatedAt: row.updated_at, dueAt: row.due_at ?? null, href: '/workspace/work/' + encodeURIComponent(row.id),
      })) });
  }
  const unfinished = new Set(groups.flatMap(group => group.items.filter(item => item.ref === 'FAILED_VISIT').map(item => item.id)));
  for (const group of groups) if (group.key === 'WORK') group.items = group.items.filter(item => item.ref === 'FAILED_VISIT' || !unfinished.has(item.id));
  // Overdue work and customer replies first, then what is due soonest, then the rest by latest change.
  const rank = (item: ResponsibilityItem) => item.rank !== undefined ? item.rank : item.capability === 'SALES' ? 0 : item.dueAt ? (Date.parse(item.dueAt) < now.getTime() ? 0 : 1) : 2;
  // The first entry for a record wins: a customer's reply says more than the quote's expiry date.
  const keyOf = (item: ResponsibilityItem) => (item.ref ?? item.capability) + ':' + item.id;
  const all = [...new Map(groups.flatMap(group => group.items).reverse().map(item => [keyOf(item), item])).values()].reverse()
    .sort((a, b) => rank(a) - rank(b) || Number(Boolean(a.shared)) - Number(Boolean(b.shared))
      || (a.dueAt && b.dueAt ? Date.parse(a.dueAt) - Date.parse(b.dueAt) : 0)
      || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.capability.localeCompare(b.capability) || a.id.localeCompare(b.id));
  const shown = all.slice(0, LIMIT);
  const visibleKeys = new Set(shown.map(keyOf));
  return {
    organizationId: context.organizationId,
    items: shown.map(({ updatedAt: _updatedAt, rank: _rank, ...item }) => item),
    more: [...new Map(groups.filter(group => group.items.some(item => !visibleKeys.has(keyOf(item))))
      .map(({ key, label, href }) => [key, { key, label, href }])).values()],
  };
}
