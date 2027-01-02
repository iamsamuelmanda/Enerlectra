import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';
import { NATIVE_RECORD_DOMAINS } from './nativeRecordDomains.js';
import { listTeamResponsibilities, whoseItems } from './commerceResponsibilities.js';
import { readIn } from './repairHandoffs.js';
import { ORGANIZATION_CAPABILITY_KEYS } from './organizationCapabilityRegistry.js';
import { discoverWorkspaceCapabilityRegistry } from './workspaceCapabilityDiscovery.js';
import { say } from './ellieMoneyAnswers.js';
import type { FormReply } from './ellieFormRequests.js';
import { AREA_STEPS, onDay, stepOf, type Move, type StepArea, type StepRow } from './workAreaSteps.js';

/**
 * "What is happening in Maintenance?" and "How is the business doing?" Every open record is given its exact step, the late and
 * stopped ones first, and the same customer's work in other areas is shown beside it. What could not be read is said, never skipped.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
type Line = { id: string; title: string; who: string; customerId: string | null; move: Move; text: string; to: string };
type Found = { open: Line[]; more: boolean; limits: string[]; running?: string; partial?: boolean };
type Follow = (customer: { id: string; name: string }) => Promise<{ next: Array<{ text: string; label: string; to: string }> }>;
const SCAN = 500, LISTED = 6, ORDER: Move[] = ['LATE', 'STOPPED', 'DO', 'WAITING', 'MOVING', 'DONE'];
// What each commerce area needs before its to-do list is complete for this person.
const ACTS: Record<string, readonly string[]> = { SALES: ['sales.write'], STOCK: ['stock.write', 'purchasing.write'], PAYGO: ['paygo.write'], COLLECTIONS: ['payments.manage'] };
const page = (key: string, id?: string) => '/workspace/capabilities/' + key + (id ? '?recordId=' + encodeURIComponent(id) : '');
const isStep = (key: string): key is StepArea => Object.hasOwn(AREA_STEPS, key);

async function openWork(db: SupabaseClient, tenant: Caller, key: string, now: Date, team: () => ReturnType<typeof listTeamResponsibilities>): Promise<Found> {
  const org = tenant.organizationId, limits: string[] = [];
  const all = async <T>(query: PromiseLike<unknown>): Promise<T[]> => { const { data, error } = await query as { data: T[] | null; error: unknown }; if (error) throw error; return data ?? []; };
  if (!isStep(key)) {
    // Sales, stock, payments and PAYGo have no single list of jobs: what needs someone is worked out from the records, as on Home.
    const groups = await team();
    const partial = !(ACTS[key] ?? []).every(permission => tenant.permissions.includes(permission));
    const items = await whoseItems(db, tenant, groups.find(group => group.key === key)?.items ?? []);
    return { open: items.map(item => ({ id: item.id, title: item.title, who: '', customerId: null, move: item.rank === 0 ? 'LATE' : 'DO', text: item.nextStep, to: item.href })), more: items.length >= 4, limits, running: await running(db, tenant, key, now, items.length < 4 && !partial), partial };
  }
  const table = NATIVE_RECORD_DOMAINS[key].table, done = Object.entries(AREA_STEPS[key]).filter(([, [move]]) => move === 'DONE').map(([status]) => status);
  const has = { customer: !['site_inspections', 'commissioning_runs', 'maintenance_plans', 'remote_service_sessions', 'monitoring_alerts', 'portfolio_report_definitions'].includes(table), site: !['customer_relationship_operations', 'payment_reconciliation_cases', 'portfolio_report_definitions'].includes(table) };
  const extra = key === 'FIELD_SERVICE' ? ',assigned_to,scheduled_start,scheduled_end' : key === 'CONTRACT_MANAGEMENT' ? ',effective_to,obligations' : key === 'PAYMENT_RECONCILIATION' ? ',service_delivery_status,collection_obligation_id,collection_allocation_id' : '';
  let query = db.from(table).select('id,title,status,owner_id,due_at,updated_at' + (has.customer ? ',customer_id' : '') + (has.site ? ',site_id' : '') + extra).eq('organization_id', org);
  // A settled payment whose token never reached the customer is still somebody's job.
  query = key === 'PAYMENT_RECONCILIATION' ? query.or('status.neq.RESOLVED,service_delivery_status.eq.FAILED') : query.not('status', 'in', '(' + done.join(',') + ')');
  const scope = key === 'FIELD_SERVICE' ? fieldVisitAssigneeScope(tenant) : null;
  if (scope) { query = query.eq('assigned_to', scope); limits.push('These are only the visits given to you.'); }
  const rows = await all<StepRow & { id: string; title: string | null; customer_id?: string | null; site_id?: string | null }>(query.order('updated_at', { ascending: false }).order('id').limit(SCAN + 1));
  const siteIds = tenant.permissions.includes('site.read') ? [...new Set(rows.flatMap(row => row.site_id ? [row.site_id] : []))] : [];
  const sites = new Map((await readIn<{ id: string; name: string; customer_id: string | null }>(siteIds, part => db.from('sites').select('id,name,customer_id').eq('organization_id', org).in('id', part))).map(row => [row.id, row]));
  const customerOf = (row: typeof rows[number]) => row.customer_id ?? (row.site_id ? sites.get(row.site_id)?.customer_id : null) ?? null;
  const people = tenant.permissions.includes('customer.read') ? new Map((await readIn<{ id: string; name: string }>([...new Set(rows.flatMap(row => customerOf(row) ?? []))], part => db.from('customers').select('id,name').eq('organization_id', org).in('id', part))).map(row => [row.id, row.name])) : new Map<string, string>();
  const open = rows.slice(0, SCAN).map((row): Line => {
    const { move, text } = stepOf(key, row, now), customer = customerOf(row), holder = key === 'FIELD_SERVICE' ? row.assigned_to : row.owner_id;
    return { id: row.id, title: row.title?.trim() || 'Untitled', who: customer && people.get(customer) || (row.site_id && sites.get(row.site_id)?.name) || '', customerId: customer && people.has(customer) ? customer : null, move,
      text: text + (!holder && !text.startsWith('Nobody') && ['LATE', 'STOPPED', 'DO'].includes(move) && key !== 'PORTFOLIO_REPORTING' ? key === 'FIELD_SERVICE' ? ' No technician is chosen.' : ' Nobody is responsible for it yet.' : ''), to: page(key, row.id) };
  }).filter(row => row.move !== 'DONE').sort((a, b) => ORDER.indexOf(a.move) - ORDER.indexOf(b.move));
  if (key === 'CONTRACT_MANAGEMENT') {
    // Money a customer agreed to pay, whose date has come and which nobody has billed.
    const terms = await readIn<{ contract_id: string; title: string; amount_due: number; currency: string; due_at: string }>(open.map(row => row.id), part => db.from('contract_payment_terms').select('contract_id,title,amount_due,currency,due_at').eq('organization_id', org).in('contract_id', part).eq('status', 'AGREED').is('collection_obligation_id', null).lt('due_at', now.toISOString()));
    for (const term of terms) { const line = open.find(row => row.id === term.contract_id)!; line.move = 'LATE'; line.text = '“' + term.title + '”, ' + term.currency + ' ' + Number(term.amount_due).toLocaleString('en-GB') + ', was due ' + onDay(term.due_at) + ' and has not been billed.'; }
    open.sort((a, b) => ORDER.indexOf(a.move) - ORDER.indexOf(b.move));
  }
  return { open, more: rows.length > SCAN, limits };
}

/** What is running normally in an area whose to-do list holds only problems, so "nothing to do" is never read as "nothing there". */
async function running(db: SupabaseClient, tenant: Caller, key: string, now: Date, listedAll: boolean): Promise<string> {
  const many = async (table: string, statuses: string[], one: string, several: string, more: (query: any) => any = query => query) => {
    const { data, error } = await more(db.from(table).select('id').eq('organization_id', tenant.organizationId).in('status', statuses)).limit(SCAN + 1) as { data: unknown[] | null; error: unknown };
    if (error) throw error;
    const count = data?.length ?? 0;
    return count ? (count > SCAN ? 'more than ' + SCAN : count) + ' ' + (count === 1 ? one : several) : '';
  };
  // A late payment that is already on the list is not counted again as money still to come.
  const overdue = () => many('collection_obligations', ['OPEN', 'PARTIALLY_PAID'], 'overdue payment in all', 'overdue payments in all', query => query.lt('due_at', now.toISOString()));
  const notDue = () => many('collection_obligations', ['OPEN', 'PARTIALLY_PAID'], 'payment not due yet', 'payments not due yet', query => query.gte('due_at', now.toISOString()));
  const may = (permission: string) => tenant.permissions.includes(permission), found = await Promise.all(
    key === 'SALES' ? [many('quotes', ['DRAFT'], 'quote not sent yet', 'quotes not sent yet'), many('quotes', ['SENT'], 'quote waiting for an answer', 'quotes waiting for an answer'), ...(may('payments.manage') ? [overdue(), notDue()] : [])]
      : key === 'COLLECTIONS' ? [...(listedAll ? [] : [overdue()]), notDue(), many('collection_obligations', ['DISPUTED'], 'payment disputed', 'payments disputed')]
        : key === 'STOCK' && may('purchasing.read') ? [many('purchase_orders', ['DRAFT'], 'order not sent to the supplier', 'orders not sent to the supplier'), many('purchase_orders', ['ORDERED', 'PARTLY_RECEIVED'], 'order on the way', 'orders on the way')]
          : key === 'PAYGO' ? [many('paygo_accounts', ['ACTIVE'], 'account paying', 'accounts paying'), many('paygo_accounts', ['AWAITING_DEPOSIT'], 'account waiting for a deposit', 'accounts waiting for a deposit')] : []);
  return found.filter(Boolean).join(', ');
}

const needs = (line: Line) => ['LATE', 'STOPPED', 'DO'].includes(line.move);
const counted = (found: Found, key: string) => {
  const of = (move: Move) => found.open.filter(line => line.move === move).length, parts = [[of('LATE'), 'late'], [of('STOPPED'), 'stopped'], [of('DO'), 'waiting for us'], [of('WAITING'), 'waiting for a date or someone else'], [of('MOVING'), 'under way']] as Array<[number, string]>;
  return (found.more ? 'at least ' : '') + found.open.length + (isStep(key) ? ' open: ' : ' to deal with: ') + parts.filter(([count]) => count).map(([count, word]) => count + ' ' + word).join(', ');
};
const line = (row: Line) => '“' + row.title + '”' + (row.who && !row.title.includes(row.who) ? ' for ' + row.who : '') + ': ' + row.text;
const plainLine = (row: Line, key: string) => isStep(key) ? line(row) : row.title + '. ' + row.text;

export async function areaReply(db: SupabaseClient, tenant: Caller, area: string, now: Date, follow: Follow): Promise<FormReply> {
  const areas = discoverWorkspaceCapabilityRegistry(ORGANIZATION_CAPABILITY_KEYS, [], tenant.permissions).nativeCapabilities.map(item => ({ key: item.key, name: item.label, may: item.authorized, on: tenant.operatingContext.capabilities.includes(item.key) }));
  let once: ReturnType<typeof listTeamResponsibilities> | null = null;
  const team = () => once ??= listTeamResponsibilities(db, tenant, now);
  const only = (summary: string, rationale = ''): FormReply => ({ inference: say(summary, rationale), openTools: [] });
  if (area !== 'ALL') {
    const asked = areas.find(item => item.key === area)!;
    if (!asked.on) return only(asked.name + ' is not turned on for this business.', 'The owner can turn it on in Settings.');
    if (!asked.may) return only('Your role can’t open ' + asked.name + '.', 'Ask the business owner, or a colleague who does this work.');
    let found: Found;
    try { found = await openWork(db, tenant, area, now, team); } catch { return only('I couldn’t check ' + asked.name + ' just now.', 'Nothing has changed. Ask me again in a moment.'); }
    if (found.partial) found.limits.push('Your role can’t act on everything in ' + asked.name + ', so a colleague may have work there that I haven’t listed.');
    const open = { label: 'Open ' + asked.name, to: page(area) };
    if (!found.open.length) return { inference: say(asked.name + ': ' + (isStep(area) ? 'nothing is open.' : found.partial ? 'nothing for you to act on now.' : 'nothing needs doing now.'), [found.running ? 'There ' + (/^1 [^,]*$/.test(found.running) ? 'is ' : 'are ') + found.running + '.' : '', ...found.limits].filter(Boolean).join('\n')), openTools: [open] };
    // The same customer may be waiting in another area for the same reason, so look there before advising on this one.
    const people = [...new Map(found.open.filter(row => row.customerId).map(row => [row.customerId!, { id: row.customerId!, name: row.who }])).values()].slice(0, 3);
    const beside = (await Promise.all(people.map(async person => { try { return (await follow(person)).next.filter(step => !step.to.startsWith(page(area))).slice(0, 2).map(step => '- ' + person.name + ': ' + step.text); } catch { return ['- ' + person.name + ': I couldn’t check their other work.']; } }))).flat();
    const shown = found.open.slice(0, LISTED), left = found.open.length - shown.length;
    return { inference: say(asked.name + ', ' + counted(found, area) + '.', [shown.map((row, index) => (index + 1) + '. ' + plainLine(row, area)).join('\n') + (left || found.more ? '\n' + (left ? 'And ' + left + (found.more ? ' or more' : '') + ' other' + (left === 1 ? '' : 's') : 'There may be more') + ' in ' + asked.name + '.' : ''),
      beside.length ? 'The same customers elsewhere\n' + beside.join('\n') : '', found.running ? 'Also there: ' + found.running + '.' : '', found.limits.join('\n')].filter(Boolean).join('\n\n')), openTools: [...(isStep(area) ? shown : []).filter(needs).slice(0, 2).map(row => ({ label: 'Open ' + (row.title.length > 32 ? row.title.slice(0, 31).trim() + '…' : row.title), to: row.to })), open] };
  }
  const mine = areas.filter(item => item.on && item.may), checked = await Promise.all(mine.map(async item => { try { return { ...item, found: await openWork(db, tenant, item.key, now, team) }; } catch { return { ...item, found: null }; } }));
  const urgent = (item: typeof checked[number]) => item.found?.open.filter(row => row.move === 'LATE' || row.move === 'STOPPED').length ?? 0;
  const waiting = checked.filter(item => item.found?.open.some(needs)).sort((a, b) => urgent(b) - urgent(a)), failed = checked.filter(item => !item.found);
  const calm = checked.filter(item => item.found?.open.length && !item.found.open.some(needs)), clear = checked.filter(item => item.found && !item.found.open.length), names = (list: Array<{ name: string }>) => list.map(item => item.name).join(', ');
  const nothing = (words: string, list: typeof clear) => list.length ? words + ': ' + list.map(item => item.name + (item.found!.running ? ' (' + item.found!.running + ')' : '')).join(', ') + '.' : '';
  const limits = [...new Set(checked.flatMap(item => item.found?.limits ?? []))];
  return { inference: say('I checked ' + (checked.length - failed.length) + ' of ' + areas.filter(item => item.on).length + ' work areas. ' + (waiting.length ? waiting.length + (waiting.length === 1 ? ' needs' : ' need') + ' someone.' : failed.length ? 'Nothing needs anyone in those.' : 'Nothing needs anyone now.'), [
    waiting.map(item => '- ' + item.name + ', ' + counted(item.found!, item.key) + '. First: ' + plainLine(item.found!.open[0], item.key)).join('\n'),
    calm.length ? 'Under way, with nothing for us to do: ' + names(calm) + '.' : '', nothing('Nothing to do', clear.filter(item => !item.found!.partial)), nothing('Nothing for you to act on, though a colleague may have work there', clear.filter(item => item.found!.partial)), failed.length ? 'I couldn’t check: ' + names(failed) + '. Ask me again in a moment.' : '',
    areas.some(item => item.on && !item.may) ? 'Your role can’t open: ' + names(areas.filter(item => item.on && !item.may)) + '.' : '', areas.some(item => !item.on) ? 'Turned off: ' + names(areas.filter(item => !item.on)) + '.' : '', limits.join('\n')].filter(Boolean).join('\n\n')),
    openTools: waiting.slice(0, 3).map(item => ({ label: 'Open ' + item.name, to: item.found!.open[0].to })) };
}
