import type { SupabaseClient } from '@supabase/supabase-js';
import { readIn } from './repairHandoffs.js';
import { customersLike, whichCustomer, type FormReply } from './ellieFormRequests.js';
import { amount, rows, say } from './ellieMoneyAnswers.js';
import { customerStory } from './ellieWholeBusiness.js';
import { AREA_STEPS, areaQuestion, onDay, type StepArea } from './workAreaSteps.js';
import { discoverWorkspaceCapabilityRegistry } from './workspaceCapabilityDiscovery.js';
import { ORGANIZATION_CAPABILITY_KEYS } from './organizationCapabilityRegistry.js';
import { aboutLine, CHANNEL as CHANNELS } from './ellieReplies.js';
import { canSeeTools, connectedTools, downLine, isDown, withGaps } from './ellieTools.js';
import { whatIsKnown } from './ellieKnownPatterns.js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';

/**
 * What is different now, not only what is waiting. Every change is read from the history the business already keeps:
 * who moved a job and when, money taken off a balance, goods in and out. Some things change because time passes and
 * nobody touches them, such as a payment becoming late, so those are worked out from their dates.
 */
type Caller = Parameters<typeof customerStory>[1];
export type ChangeKind = 'PROBLEM' | 'MESSAGE' | 'MONEY' | 'DONE' | 'SALE' | 'STOCK' | 'MOVED';
export type Change = { kind: ChangeKind; area: string; text: string; customerId: string | null; at: string };
export type Changes = { entries: Change[]; notChecked: string[]; from: Date; cutShort: boolean };
export type Period = { since: Date; until: Date | null; label: string };
export type ChangesRequest = { period: Period | 'LAST_LOOKED' | 'UNCLEAR'; about: string | null };

const HOUR = 3_600_000, DAY = 24 * HOUR, OFFSET = 2 * HOUR, SCAN = 1000, LISTED = 4;
export const LOOK_BACK_DAYS = 31;
const KINDS: ReadonlyArray<readonly [ChangeKind, string, string, string]> = [
  ['PROBLEM', 'Problems', 'problem came up', 'problems came up'], ['MESSAGE', 'Messages', 'person wrote in', 'people wrote in'], ['MONEY', 'Money in', 'payment came in', 'payments came in'], ['DONE', 'Finished', 'job finished', 'jobs finished'],
  ['SALE', 'Sales', 'sales update', 'sales updates'], ['STOCK', 'Stock', 'stock change', 'stock changes'], ['MOVED', 'Also moved on', 'other update', 'other updates'],
];
const NOUNS: Record<StepArea, string> = { CUSTOMER_MANAGEMENT: 'customer follow-up', SITE_MANAGEMENT: 'inspection', INSTALLATION: 'installation', COMMISSIONING: 'safety check', WARRANTY: 'warranty claim', MAINTENANCE: 'maintenance plan',
  FIELD_SERVICE: 'visit', PAYMENT_RECONCILIATION: 'payment to check', CUSTOMER_SUPPORT: 'support case', REMOTE_SERVICE: 'remote session', MONITORING: 'equipment alert', CONTRACT_MANAGEMENT: 'contract', PORTFOLIO_REPORTING: 'report' };
// A case, a claim or an alert is a problem the moment it exists. An enquiry or a planned visit is not.
const PROBLEMS = new Set<string>(['CUSTOMER_SUPPORT', 'WARRANTY', 'MONITORING']);

/** Midnight here, on the business day that holds this moment. */
const dayStart = (at: Date, shift = 0) => new Date(Math.floor((at.getTime() + OFFSET) / DAY) * DAY - OFFSET + shift * DAY);
const clock = (at: Date) => at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lusaka' });
/** "1 Jan at 16:40", with today and yesterday said as people say them. */
export const moment = (at: Date, now: Date) => (at >= dayStart(now) ? 'today' : at >= dayStart(now, -1) ? 'yesterday' : onDay(at.toISOString(), now)) + ' at ' + clock(at);
/** The question Home asks on the person’s behalf. The time is in the words, so nobody has to guess what was covered. */
export const changesQuestion = (since: Date, now = new Date()) => 'What changed since ' + onDay(since.toISOString(), now) + ' at ' + clock(since) + '?';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const COUNTS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 };
function periodOf(words: string, now: Date): Period | 'LAST_LOOKED' | null {
  const said = words.trim().replace(/^(?:happened |changed )/, ''), local = new Date(now.getTime() + OFFSET);
  const open = (since: Date, label: string): Period => ({ since, until: null, label });
  if (/^(?:since (?:i|we) (?:last )?(?:looked|checked|was here|were here|logged in|opened this|left|asked)(?: last)?|since (?:the )?last time|while i was (?:away|out|gone)|since then)$/.test(said)) return 'LAST_LOOKED';
  if (/^(?:today|since (?:this )?morning|this morning|so far today|since midnight)$/.test(said)) return open(dayStart(now), 'Today');
  if (said === 'yesterday') return { since: dayStart(now, -1), until: dayStart(now), label: 'Yesterday' };
  if (said === 'since yesterday') return open(dayStart(now, -1), 'Since yesterday morning');
  if (/^(?:overnight|last night|since last night)$/.test(said)) return open(new Date(dayStart(now).getTime() - 6 * HOUR), 'Since 18:00 yesterday');
  const weekday = (local.getUTCDay() + 6) % 7;
  if (/^(?:this week|since the start of the week)$/.test(said)) return open(dayStart(now, -weekday), 'This week');
  if (/^(?:last week)$/.test(said)) return { since: dayStart(now, -weekday - 7), until: dayStart(now, -weekday), label: 'Last week' };
  if (/^(?:since last week)$/.test(said)) return open(dayStart(now, -weekday - 7), 'Since the start of last week');
  if (said === 'this month') return open(dayStart(now, 1 - local.getUTCDate()), 'This month');
  const span = /^(?:in |over |during )?(?:the )?(?:last|past) (?:(\d{1,3}|a|an|one|two|three|four|five|six|seven|ten) )?(hour|day|week)s?$/.exec(said);
  if (span) { const many = span[1] ? COUNTS[span[1]] ?? Number(span[1]) : 1, unit = span[2] === 'hour' ? HOUR : span[2] === 'day' ? DAY : 7 * DAY; return many ? open(new Date(now.getTime() - many * unit), 'In the last ' + (many === 1 ? '' : many + ' ') + span[2] + (many === 1 ? '' : 's')) : null; }
  const named = /^since (?:last )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/.exec(said);
  if (named) { const back = (local.getUTCDay() - DAYS.indexOf(named[1]) + 7) % 7 || 7; return open(dayStart(now, -back), 'Since ' + named[1][0].toUpperCase() + named[1].slice(1)); }
  const date = /^since (?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]{3,9})(?: (\d{4}))?(?:,? (?:at )?(\d{1,2})[:.h](\d{2}))?$/.exec(said), month = date ? MONTHS.indexOf(date[2].slice(0, 3)) : -1;
  if (date && month >= 0) {
    const on = (year: number) => new Date(Date.UTC(year, month, Number(date[1]), Number(date[4] ?? 0), Number(date[5] ?? 0)) - OFFSET);
    // With no year said, it is the last time that date came round.
    let since = on(date[3] ? Number(date[3]) : local.getUTCFullYear());
    if (!date[3] && since > now) since = on(local.getUTCFullYear() - 1);
    return new Date(since.getTime() + OFFSET).getUTCDate() === Number(date[1]) && since <= now && Number(date[4] ?? 0) < 24 && Number(date[5] ?? 0) < 60 ? open(since, 'Since ' + (date[4] ? moment(since, now) : onDay(since.toISOString(), now))) : null;
  }
  return null;
}

const WHEN = "since .{2,40}|today|so far today|this morning|yesterday|overnight|last night|this week|last week|this month|(?:in |over |during )?(?:the )?(?:last|past) (?:\\w+ )?(?:hour|day|week)s?|while i was (?:away|out|gone)";
/** "What changed?" in the ways people ask it, with the time they mean and, if they say so, one work area or customer. */
export function changesRequest(message: string, now = new Date()): ChangesRequest | null {
  const clean = message.trim().replace(/[’]/g, '\'').replace(/\s+/g, ' ').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey|good morning|morning)[,.!]? )?(?:ellie[,:]? )?(?:please )?(?:(?:can|could) you )?(?:please )?(?:(?:tell|show) me )?/i, '').replace(/,? please$/i, '');
  if (clean.length > 160) return null;
  const head = /^(?:what(?:'s| has| is|s)? (?:changed|happened|new|different|moved)|what did (?:i|we) miss|what have (?:i|we) missed|(?:has |is )?anything (?:changed|new|happened|different)|catch me up|bring me up to (?:date|speed)|(?:list )?(?:the |all )?(?:changes|updates))(?= |$)/i.exec(clean);
  if (!head) return null;
  const rest = clean.slice(head[0].length).trim();
  // "Since yesterday in stock", or "in stock since yesterday".
  const first = new RegExp('^(' + WHEN.replace('.{2,40}', '.{2,40}?') + ') (?:in|with|for) (.{2,60})$', 'i').exec(rest), then = first ? null : new RegExp('^(.*?) ?\\b(' + WHEN + ')$', 'i').exec(rest);
  const when = first?.[1] ?? then?.[2] ?? null, place = first ? 'in ' + first[2] : (then ? then[1] : rest).trim(), named = /^(?:in|with|for|on|at|to|about) (.{2,60})$/i.exec(place);
  if (place && !named && !/^here$/i.test(place)) return null;
  const about = (named?.[1] ?? '').trim().replace(/^(?:the |our |my )?(?:whole )?(?:business|company|workspace|operations?)$|^here$/i, '') || null;
  // "What's new in stock?" is about what is there now, unless they say since when or ask what changed.
  if (!when && about && !/chang|miss|differ|moved/i.test(head[0])) return null;
  if (!when) return { period: 'LAST_LOOKED', about };
  return { period: periodOf(when.toLowerCase(), now) ?? 'UNCLEAR', about };
}

const plural = (count: number, one: string, many: string) => count + ' ' + (count === 1 ? one : many);
/** Counts only. Home shows this where others can read it, so it carries no name, title or amount. */
export const changeCounts = (entries: readonly Change[]) => KINDS.flatMap(([kind,, one, many]) => { const count = entries.filter(row => row.kind === kind).length; return count ? [plural(count, one, many)] : []; });
const listed = (parts: string[]) => parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1);

type Event = { capability_key: string; record_id: string; event_type: string; actor_id: string | null; occurred_at: string; was: string | null; status: string | null; title: string | null; customer_id: string | null; site_id: string | null; asset_id: string | null;
  assigned_was: string | null; assigned_to: string | null; owner_was: string | null; owner_id: string | null; start_was: string | null; starts: string | null; cleared_was: string | null; cleared: string | null; from_alert: string | null; from_case: string | null };
const EVENT = 'capability_key,record_id,event_type,actor_id,occurred_at,was:before_state->>status,status:after_state->>status,title:after_state->>title,customer_id:after_state->>customer_id,site_id:after_state->>site_id,asset_id:after_state->>asset_id,'
  + 'assigned_was:before_state->>assigned_to,assigned_to:after_state->>assigned_to,owner_was:before_state->>owner_id,owner_id:after_state->>owner_id,start_was:before_state->>scheduled_start,starts:after_state->>scheduled_start,cleared_was:before_state->>source_cleared_at,cleared:after_state->>source_cleared_at,from_alert:after_state->details->>monitoringAlertId,from_case:after_state->details->>caseId';

const index = <T>(list: T[], key: (row: T) => string) => new Map(list.map((row): [string, T] => [key(row), row]));

/** Everything that changed in this time, in the areas that are on and this person may open. An area that cannot be read is named. */
export async function loadChanges(db: SupabaseClient, tenant: Caller, period: { since: Date; until?: Date | null }, now = new Date()): Promise<Changes> {
  const org = tenant.organizationId, since = period.since.toISOString(), end = period.until ?? now, until = end.toISOString();
  const areas = new Map(discoverWorkspaceCapabilityRegistry(ORGANIZATION_CAPABILITY_KEYS, [], tenant.permissions).nativeCapabilities.filter(item => item.authorized && tenant.operatingContext.capabilities.includes(item.key)).map(item => [item.key as string, item.label as string]));
  const may = (permission: string) => tenant.permissions.includes(permission), visitScope = fieldVisitAssigneeScope(tenant);
  // A technician hears only about the visits given to them, as everywhere else.
  const on = (area: string, permission: string) => areas.has(area) && may(permission) && !visitScope;
  const notChecked: string[] = [], entries: Change[] = [];
  let from = period.since, cutShort = false;
  const read = async <T>(label: string, wanted: boolean, work: () => Promise<T[]>): Promise<T[]> => {
    if (!wanted) return [];
    try { const found = await work(); if (found.length >= SCAN) notChecked.push(label + ' (too much to read at once)'); return found; } catch { if (!notChecked.includes(label)) notChecked.push(label); return []; }
  };
  const between = (query: any, column: string) => query.gte(column, since).lt(column, until);
  const from_ = (table: string, fields: string) => db.from(table).select(fields).eq('organization_id', org) as any;
  const stepAreas = [...areas.keys()].filter(key => Object.hasOwn(AREA_STEPS, key) && (!visitScope || key === 'FIELD_SERVICE'));

  type Allocation = { amount: number; currency: string; obligation_id: string; created_at: string; reversed_at: string | null };
  type Quote = { quote_number: string; customer_id: string | null; total: number; currency: string; status: string; sent_at: string | null; accepted_at: string | null; updated_at: string };
  type Invoice = { invoice_number: string; customer_id: string; total: number; currency: string; created_at: string };
  type Movement = { product_id: string; movement_type: string; quantity: number; created_at: string };
  type Debt = { id: string; customer_id: string | null; description: string | null; amount_due: number; amount_allocated: number; currency: string; due_at: string };
  type Account = { account_number: string; customer_id: string | null; paid_until: string };
  type Visit = { id: string; title: string | null; customer_id: string | null; site_id: string | null; scheduled_start: string; scheduled_end: string | null; status: string };
  type Message = { contact_id: string; channel: string; direction: string; text_body: string | null; occurred_at: string };
  type Contact = { id: string; customer_id: string | null; display_name: string | null; verification_status: string };
  const money = on('COLLECTIONS', 'payments.manage') || on('SALES', 'sales.read');
  const [events, paid, reversed, quotesMoved, invoices, credits, movements, people, falling, accounts, paidAccounts, missed, written, tools] = await Promise.all([
    read('Work areas', stepAreas.length > 0, async () => {
      const found = await rows<Event>(between(from_('capability_operation_events', EVENT).in('capability_key', stepAreas), 'occurred_at').order('occurred_at', { ascending: false }).limit(SCAN));
      // Too much to read: keep the newest, and say from when the answer is complete.
      if (found.length >= SCAN) { cutShort = true; from = new Date(found.at(-1)!.occurred_at); found.pop(); }
      return found.filter(row => !visitScope || row.assigned_to === visitScope || row.assigned_was === visitScope).reverse();
    }),
    read('Payments', money, () => rows<Allocation>(between(from_('collection_allocations', 'amount,currency,obligation_id,created_at,reversed_at'), 'created_at').limit(SCAN))),
    read('Payments', money, () => rows<Allocation>(between(from_('collection_allocations', 'amount,currency,obligation_id,created_at,reversed_at'), 'reversed_at').limit(SCAN))),
    read('Quotes', on('SALES', 'sales.read'), () => rows<Quote>(between(from_('quotes', 'quote_number,customer_id,total,currency,status,sent_at,accepted_at,updated_at'), 'updated_at').limit(SCAN))),
    read('Invoices', on('SALES', 'sales.read'), () => rows<Invoice>(between(from_('invoices', 'invoice_number,customer_id,total,currency,created_at'), 'created_at').limit(SCAN))),
    read('Invoices', on('SALES', 'sales.read'), () => rows<{ credit_number: string; customer_id: string | null; created_at: string }>(between(from_('credit_notes', 'credit_number,customer_id,created_at'), 'created_at').limit(SCAN))),
    read('Stock', on('STOCK', 'stock.read'), () => rows<Movement>(between(from_('stock_movements', 'product_id,movement_type,quantity,created_at'), 'created_at').limit(SCAN))),
    read('Customers', on('CUSTOMER_MANAGEMENT', 'customer.read'), () => rows<{ id: string; name: string; created_at: string }>(between(from_('customers', 'id,name,created_at'), 'created_at').limit(SCAN))),
    // Due on a day means late from the next morning.
    read('Payments', on('COLLECTIONS', 'payments.manage'), () => rows<Debt>(from_('collection_obligations', 'id,customer_id,description,amount_due,amount_allocated,currency,due_at').in('status', ['OPEN', 'PARTIALLY_PAID']).gte('due_at', new Date(period.since.getTime() - 2 * DAY).toISOString()).lt('due_at', until).limit(SCAN))),
    read('PAYGo', on('PAYGO', 'paygo.read'), () => rows<Account>(between(from_('paygo_accounts', 'account_number,customer_id,paid_until').eq('status', 'ACTIVE'), 'paid_until').limit(SCAN))),
    read('PAYGo', on('PAYGO', 'paygo.read'), () => rows<{ account_number: string; customer_id: string | null; last_payment_at: string }>(between(from_('paygo_accounts', 'account_number,customer_id,last_payment_at'), 'last_payment_at').limit(SCAN))),
    read('Service & repair jobs', areas.has('FIELD_SERVICE'), () => rows<Visit>((visitScope ? from_('field_service_orders', 'id,title,customer_id,site_id,scheduled_start,scheduled_end,status').eq('assigned_to', visitScope) : from_('field_service_orders', 'id,title,customer_id,site_id,scheduled_start,scheduled_end,status'))
      .in('status', ['OPEN', 'DISPATCHED', 'ACCEPTED', 'EN_ROUTE']).gte('scheduled_start', new Date(period.since.getTime() - 7 * DAY).toISOString()).lt('scheduled_start', until).limit(SCAN))),
    read('Messages', may('communication.read') && !visitScope, () => rows<Message>(between(from_('communication_messages', 'contact_id,channel,direction,text_body,occurred_at'), 'occurred_at').order('occurred_at', { ascending: false }).limit(SCAN))),
    read('Connected tools', canSeeTools(tenant) && !visitScope, () => connectedTools(db, tenant, now)),
  ]);

  // Work may be saved against the customer, the site or the unit. All three lead to the same customer.
  const unowned = [...events, ...missed].filter(row => !row.customer_id);
  const debtIds = [...new Set([...paid, ...reversed].map(row => row.obligation_id))];
  const look = async <T>(label: string, ids: string[], work: (part: string[]) => any): Promise<T[]> => ids.length ? read<T>(label, true, () => readIn<T>(ids, work)) : [];
  const [assets, debts, billed, products, actors] = await Promise.all([
    look<{ id: string; customer_id: string | null; site_id: string | null }>('Equipment', unowned.flatMap(row => 'asset_id' in row && row.asset_id ? [row.asset_id] : []), part => from_('assets', 'id,customer_id,site_id').in('id', part)),
    look<{ id: string; customer_id: string | null; description: string | null }>('Payments', debtIds, part => from_('collection_obligations', 'id,customer_id,description').in('id', part)),
    on('SALES', 'sales.read') ? look<{ invoice_number: string; collection_obligation_id: string; due_date: string }>('Invoices', [...debtIds, ...falling.map(row => row.id)], part => from_('invoices', 'invoice_number,collection_obligation_id,due_date').in('collection_obligation_id', part)) : [],
    look<{ id: string; name: string }>('Stock', movements.map(row => row.product_id), part => from_('stock_products', 'id,name').in('id', part)),
    look<{ id: string; display_name: string | null }>('Team', events.flatMap(row => [row.actor_id, row.assigned_to, row.owner_id].filter((id): id is string => Boolean(id))), part => db.from('actors').select('id,display_name').in('id', part)),
  ]);
  const assetOf = new Map(assets.map(row => [row.id, row]));
  const siteOf = (row: { site_id: string | null; asset_id?: string | null }) => row.site_id ?? assetOf.get(row.asset_id ?? '')?.site_id ?? '';
  const sites = new Map((await look<{ id: string; customer_id: string | null }>('Sites', unowned.map(siteOf).filter(Boolean), part => from_('sites', 'id,customer_id').in('id', part))).map(row => [row.id, row.customer_id]));
  const owner = (row: { customer_id: string | null; site_id: string | null; asset_id?: string | null }) => row.customer_id ?? assetOf.get(row.asset_id ?? '')?.customer_id ?? sites.get(siteOf(row)) ?? null;
  // One line for each person who wrote, from the last thing they said. An email counts only from a known customer, because anyone can send one.
  const contacts = new Map((await look<Contact>('Messages', written.filter(row => row.direction === 'INBOUND').map(row => row.contact_id), part => from_('communication_contacts', 'id,customer_id,display_name,verification_status').in('id', part))).map((row): [string, Contact] => [row.id, row]));
  const wrote = [...contacts.values()].flatMap(contact => {
    const theirs = written.filter(row => row.contact_id === contact.id), last = theirs.find(row => row.direction === 'INBOUND')!, customerId = contact.verification_status === 'VERIFIED' ? contact.customer_id : null;
    if (contact.verification_status === 'REJECTED' || last.channel === 'EMAIL' && !customerId) return [];
    return [{ customerId, said: contact.display_name?.trim() || null, channel: CHANNELS[last.channel] ?? 'another channel', text: last.text_body ?? '', at: last.occurred_at, answered: theirs[0].direction !== 'INBOUND' }];
  });
  const debtOf = index(debts, row => row.id), invoiceOf = index(billed, row => row.collection_obligation_id);
  const wanted = [...wrote.map(row => row.customerId), ...events.map(owner), ...missed.map(owner), ...debts.map(row => row.customer_id), ...[...quotesMoved, ...invoices, ...credits, ...falling, ...accounts, ...paidAccounts].map(row => row.customer_id)].filter((id): id is string => Boolean(id));
  const names = new Map<string, string>(may('customer.read') ? (await look<{ id: string; name: string }>('Customers', wanted, part => from_('customers', 'id,name').in('id', part))).map((row): [string, string] => [row.id, row.name]) : []);
  const staff = new Map<string, string>(actors.map(row => [row.id, row.id === tenant.actorId ? 'you' : row.display_name?.trim() ?? '']));
  const of = (id: string | null | undefined, word = ' for ') => id && names.get(id) ? word + names.get(id) : '';
  const by = (id: string | null) => id && staff.get(id) ? ', by ' + staff.get(id) : '';
  const put = (kind: ChangeKind, area: string, text: string, customerId: string | null, at: string, record = '') => { entries.push({ kind, area, text, customerId, at }); if (record) told.set(record, entries.at(-1)!); };
  const told = new Map<string, Change>();

  const records = new Map<string, Event[]>();
  for (const row of events) records.set(row.record_id, [...(records.get(row.record_id) ?? []), row]);
  for (const list of records.values()) {
    const first = list[0], last = list.at(-1)!, area = last.capability_key as StepArea, steps = AREA_STEPS[area], created = first.event_type === 'CREATED', was = created ? null : first.was, customerId = owner(last);
    const step = steps[last.status ?? ''], done = (status: string | null) => steps[status ?? '']?.[0] === 'DONE', name = '“' + (last.title?.trim() || NOUNS[area]) + '”', whose = last.title && of(customerId) && last.title.includes(names.get(customerId!)!) ? '' : of(customerId);
    const moved = [...list].reverse().find(row => row.was !== row.status) ?? last, text = step?.[1] ?? 'I don’t recognise its step, so open it and check.';
    const add = (kind: ChangeKind, words: string, at = moved) => put(kind, area, words, customerId, at.occurred_at, last.record_id);
    if (['FAILED', 'REJECTED', 'ABORTED', 'REQUIRES_RETEST'].includes(last.status ?? '') && was !== last.status) add('PROBLEM', name + whose + ': ' + text + by(moved.actor_id).replace(/^, /, ' Recorded ') + (by(moved.actor_id) ? '.' : ''));
    else if (['CANCELLED', 'IGNORED', 'INACTIVE', 'ARCHIVED', 'EXPIRED', 'TERMINATED'].includes(last.status ?? '') && was !== last.status) add('MOVED', name + whose + ' was ' + ({ CANCELLED: 'cancelled', IGNORED: 'ignored', INACTIVE: 'made inactive', ARCHIVED: 'archived', EXPIRED: 'ended', TERMINATED: 'terminated' } as Record<string, string>)[last.status!] + by(moved.actor_id) + '.');
    // A settled payment is already told as money in.
    else if (area === 'PAYMENT_RECONCILIATION' && done(last.status) && money) continue;
    else if (done(last.status) && was !== last.status && !done(was)) add('DONE', 'The ' + NOUNS[area] + ' ' + name + whose + (created ? ' came in and was finished' : ' was finished') + by(moved.actor_id) + '.');
    else if (!done(last.status) && (done(was) || list.some(row => done(row.status)))) add('PROBLEM', 'The ' + NOUNS[area] + ' ' + name + whose + ' was closed, then opened again' + by(moved.actor_id) + '.');
    else if (created) add(PROBLEMS.has(area) || step?.[0] === 'STOPPED' ? 'PROBLEM' : 'MOVED', 'New ' + NOUNS[area] + ' ' + name + whose + '.' + (PROBLEMS.has(area) && customerId && names.has(customerId) ? '' : ' ' + text), last);
    else if (was !== last.status) add(step?.[0] === 'STOPPED' ? 'PROBLEM' : 'MOVED', name + whose + ': ' + text, moved);
    else if (!first.cleared_was && last.cleared) add('MOVED', 'The equipment reports that ' + name + whose + ' has stopped. Check it is working before closing the alert.', last);
    else if (last.starts && first.start_was !== last.starts) add('MOVED', name + whose + (first.start_was ? ' was moved to ' : ' was set for ') + moment(new Date(last.starts), now) + '.', last);
    else {
      const given = last.assigned_to && first.assigned_was !== last.assigned_to ? last.assigned_to : last.owner_id && first.owner_was !== last.owner_id ? last.owner_id : null;
      if (given && staff.get(given)) add('MOVED', name + whose + ' was given to ' + staff.get(given) + '.', last);
    }
  }
  // An alert, the case opened from it and the claim made from that case are one fault. It is told once, by the work that is furthest on.
  // An alert also keeps the number of its case, which is not where it came from.
  for (const list of records.values()) if (list[0].capability_key !== 'MONITORING') for (const source of [list.at(-1)!.from_alert, list.at(-1)!.from_case]) {
    const later = told.get(list[0].record_id), earlier = source ? told.get(source) : undefined;
    if (later && earlier && later.kind === earlier.kind) entries.splice(entries.indexOf(earlier), 1), told.delete(source!);
  }
  // Money. One that was taken back is a problem, not a payment.
  const forWhat = (id: string) => invoiceOf.get(id)?.invoice_number ?? debtOf.get(id)?.description?.trim() ?? '';
  for (const row of paid) if (!row.reversed_at || Date.parse(row.reversed_at) >= end.getTime()) { const customer = debtOf.get(row.obligation_id)?.customer_id ?? null, what = forWhat(row.obligation_id); put('MONEY', 'COLLECTIONS', amount(Number(row.amount), row.currency) + of(customer, ' from ') + (what ? ' for ' + what : '') + '.', customer, row.created_at); }
  for (const row of reversed) { const customer = debtOf.get(row.obligation_id)?.customer_id ?? null, what = forWhat(row.obligation_id); put('PROBLEM', 'COLLECTIONS', 'A payment of ' + amount(Number(row.amount), row.currency) + of(customer, ' from ') + (what ? ' for ' + what : '') + ' was reversed, so it is owed again.', customer, row.reversed_at!); }
  for (const row of paidAccounts) put('MONEY', 'PAYGO', 'PAYGo account ' + row.account_number + of(row.customer_id) + ' received a payment.', row.customer_id, row.last_payment_at);
  const inside = (value: string | null) => value !== null && Date.parse(value) >= period.since.getTime() && Date.parse(value) < end.getTime();
  for (const row of quotesMoved) {
    const total = ', ' + amount(Number(row.total), row.currency);
    if (row.status === 'ACCEPTED' && inside(row.accepted_at)) put('SALE', 'SALES', row.quote_number + of(row.customer_id) + ' was accepted' + total + '.', row.customer_id, row.accepted_at!);
    else if (['DECLINED', 'EXPIRED', 'CANCELLED'].includes(row.status)) put('SALE', 'SALES', row.quote_number + of(row.customer_id) + ({ DECLINED: ' was turned down', EXPIRED: ' expired', CANCELLED: ' was cancelled' } as Record<string, string>)[row.status] + total + '.', row.customer_id, row.updated_at);
    else if (row.status === 'SENT' && inside(row.sent_at)) put('SALE', 'SALES', row.quote_number + of(row.customer_id) + ' was sent' + total + '.', row.customer_id, row.sent_at!);
  }
  for (const row of invoices) put('SALE', 'SALES', row.invoice_number + of(row.customer_id) + ' was raised, ' + amount(Number(row.total), row.currency) + '.', row.customer_id, row.created_at);
  for (const row of credits) put('SALE', 'SALES', 'Credit note ' + row.credit_number + of(row.customer_id) + ' was raised.', row.customer_id, row.created_at);
  // Stock is told by product: three deliveries of one inverter are one thing to know.
  const ways: Record<string, string> = { RECEIVE: 'arrived', ISSUE: 'went out', RETURN: 'came back', WRITE_OFF: 'written off', SCRAP: 'scrapped', SUPPLIER_RETURN: 'sent back to the supplier', ADJUST_IN: 'added after a count', ADJUST_OUT: 'taken off after a count' };
  const moves = new Map<string, { product: string; type: string; quantity: number; at: string }>();
  for (const row of movements) if (ways[row.movement_type]) { const key = row.movement_type + row.product_id, held = moves.get(key); moves.set(key, { product: row.product_id, type: row.movement_type, quantity: (held?.quantity ?? 0) + Number(row.quantity), at: held && held.at > row.created_at ? held.at : row.created_at }); }
  for (const row of moves.values()) put('STOCK', 'STOCK', Number(row.quantity.toFixed(3)) + ' × ' + (products.find(item => item.id === row.product)?.name ?? 'a product') + ' ' + ways[row.type] + '.', null, row.at);
  if (people.length > 3) put('MOVED', 'CUSTOMER_MANAGEMENT', people.length + ' new customers were added.', null, people.map(row => row.created_at).sort().at(-1)!);
  else for (const row of people) put('MOVED', 'CUSTOMER_MANAGEMENT', 'New customer ' + row.name + '.', row.id, row.created_at);
  // Nobody did these. Time passed.
  for (const row of falling) {
    const left = Math.round((Number(row.amount_due) - Number(row.amount_allocated)) * 100) / 100, due = invoiceOf.get(row.id)?.due_date, late = dayStart(due ? new Date(due + 'T12:00:00Z') : new Date(row.due_at), 1).toISOString();
    if (left > 0 && inside(late)) put('PROBLEM', 'COLLECTIONS', (invoiceOf.get(row.id)?.invoice_number ?? (row.description?.trim() || 'A payment')) + of(row.customer_id) + ' became overdue, ' + amount(left, row.currency) + '.', row.customer_id, late);
  }
  for (const row of accounts) put('PROBLEM', 'PAYGO', 'PAYGo account ' + row.account_number + of(row.customer_id) + ' ran out of credit.', row.customer_id, row.paid_until);
  for (const row of missed) { const over = row.scheduled_end ?? row.scheduled_start, customer = owner(row), title = row.title?.trim() || 'the visit'; if (inside(over)) put('PROBLEM', 'FIELD_SERVICE', 'The time for “' + title + '”' + (names.get(customer ?? '') && title.includes(names.get(customer!)!) ? '' : of(customer)) + ' passed and nobody recorded arriving.', customer, over); }

  // A tool that stopped is a change too: from then on, less of the business reaches this page.
  for (const tool of tools) {
    if (isDown(tool) && tool.since && inside(tool.since)) put('PROBLEM', 'TOOLS', downLine(tool, now), null, tool.since);
    else if (tool.state === 'WORKING' && tool.connectedAt && inside(tool.connectedAt)) put('MOVED', 'TOOLS', tool.name + ' was connected.', null, tool.connectedAt);
    else if (tool.state === 'OFF' && tool.since && inside(tool.since)) put('MOVED', 'TOOLS', tool.name + ' was disconnected.', null, tool.since);
  }
  for (const row of wrote) { const about = aboutLine(row.text); put('MESSAGE', 'MESSAGES', (row.customerId ? names.get(row.customerId) ?? 'A customer' : row.said ?? 'Someone new') + (row.channel === 'email' ? ' sent an email' : ' wrote on ' + row.channel) + (about ? ': ' + about : '') + '.' + (row.answered ? '' : ' Nobody has replied yet.'), row.customerId, row.at); }

  const order = KINDS.map(([kind]) => kind);
  return { entries: entries.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || b.at.localeCompare(a.at)), notChecked: notChecked.filter(name => !(cutShort && name.startsWith('Work areas ('))), from, cutShort };
}

/** When this person last spoke to Ellie, leaving out the conversation they are in now. */
async function lastSpoke(db: SupabaseClient, tenant: Caller, now: Date): Promise<Date | null> {
  const [found] = await rows<{ created_at: string }>(db.from('ellie_conversation_messages').select('created_at').eq('organization_id', tenant.organizationId).eq('actor_id', tenant.actorId).eq('role', 'USER')
    .lt('created_at', new Date(now.getTime() - HOUR / 2).toISOString()).order('created_at', { ascending: false }).limit(1));
  return found ? new Date(found.created_at) : null;
}

/** What changed, and any tool that is down and would have said more. */
export const changesReply = async (db: SupabaseClient, tenant: Caller, request: ChangesRequest, now = new Date()): Promise<FormReply> => {
  const area = request.about ? areaQuestion('what is happening in ' + request.about) : null;
  return request.period === 'UNCLEAR' ? changedIn(db, tenant, request, now) : withGaps(db, tenant, await changedIn(db, tenant, request, now), area && area !== 'ALL' ? [area] : 'ALL', now);
};
async function changedIn(db: SupabaseClient, tenant: Caller, request: ChangesRequest, now: Date): Promise<FormReply> {
  const only = (summary: string, rationale = ''): FormReply => ({ inference: say(summary, rationale), openTools: [] });
  if (request.period === 'UNCLEAR') return only('Since when?', 'Ask me what changed today, yesterday, this week, in the last 3 days, or since a date such as 28 December.');
  try {
    let period = request.period === 'LAST_LOOKED' ? null : request.period, guessed = false;
    if (!period) { const spoke = await lastSpoke(db, tenant, now); guessed = !spoke; period = spoke ? { since: spoke, until: null, label: 'Since you last asked me something, ' + moment(spoke, now) } : { since: dayStart(now, -1), until: null, label: 'Since yesterday morning' }; }
    const oldest = new Date(now.getTime() - LOOK_BACK_DAYS * DAY), limited = period.since < oldest;
    if (limited && period.until && period.until <= oldest) return only('That is further back than I can compare.', 'I can look back ' + LOOK_BACK_DAYS + ' days.');
    if (limited) period = { ...period, since: oldest, label: 'In the last ' + LOOK_BACK_DAYS + ' days' };
    let area: string | null = null, customer: { id: string; name: string } | null = null;
    if (request.about) {
      area = areaQuestion('what is happening in ' + request.about);
      if (area === 'ALL') area = null;
      else if (!area) {
        if (!tenant.permissions.includes('customer.read')) return only('Your role doesn’t include customer records.');
        const found = await customersLike(db, tenant, request.about);
        if (found.length > 1) return whichCustomer(request.about, found);
        if (!found.length) return only('I didn’t find a work area or customer called “' + request.about + '”.', 'Check the name, or ask me what changed across the business.');
        customer = found[0];
      }
    }
    const changes = await loadChanges(db, tenant, period, now);
    // Late payments and money in belong to Payment follow-ups, and to the invoices they were for.
    const entries = changes.entries.filter(row => (!area || row.area === area || area === 'SALES' && row.area === 'COLLECTIONS') && (!customer || row.customerId === customer.id));
    const limits = [guessed ? 'We haven’t spoken before, so I looked from yesterday morning.' : '', changes.cutShort ? 'There were too many job updates to read at once, so those are complete only from ' + moment(changes.from, now) + '. Ask me about a shorter time for the rest.' : '', limited ? 'I can look back ' + LOOK_BACK_DAYS + ' days.' : '',
      changes.notChecked.length ? 'I couldn’t check ' + listed(changes.notChecked) + ' just now, so there may be more.' : ''].filter(Boolean);
    const where = customer ? ' for ' + customer.name : request.about && area ? ' in ' + request.about : '';
    if (!entries.length) return only(period.label + ': ' + (changes.cutShort || changes.notChecked.length ? 'I found no changes' : 'nothing has changed') + where + '.', [...limits, 'I know only what is recorded here or comes in from a connected tool.'].join('\n\n'));
    const sections = KINDS.flatMap(([kind, title]) => { const list = entries.filter(row => row.kind === kind); return list.length ? [title + '\n' + list.slice(0, LISTED).map(row => '- ' + row.text).join('\n') + (list.length > LISTED ? '\n- And ' + (list.length - LISTED) + ' more.' : '')] : []; });
    // What it means for the people affected: goods that came in may be what someone is waiting for, so look at each of them as they stand now.
    const affected = [...new Set(entries.flatMap(row => row.customerId ? [row.customerId] : []))], touched = affected.slice(0, 3);
    const named = tenant.permissions.includes('customer.read') && touched.length ? await readIn<{ id: string; name: string }>(touched, part => db.from('customers').select('id,name').eq('organization_id', tenant.organizationId).in('id', part)) : [];
    const stories = await Promise.all(touched.flatMap(id => named.filter(row => row.id === id)).map(async person => ({ person, next: (await customerStory(db, tenant, person, now).catch(() => null))?.next ?? null })));
    const known = await whatIsKnown(db, tenant, named, now);
    const steps = stories.flatMap(({ person, next }) => next ? next.length ? next.slice(0, 2).map(step => '- ' + person.name + ': ' + step.text) : ['- ' + person.name + ': nothing is waiting on us today.'] : ['- ' + person.name + ': I couldn’t check what is next.']);
    if (steps.length && affected.length > touched.length) steps.push('- I looked at these ' + touched.length + '. ' + plural(affected.length - touched.length, 'other customer', 'other customers') + ' changed too; ask me about any of them.');
    return { inference: say(period.label + where + ': ' + listed(changeCounts(entries)) + '.', [...sections, steps.length ? 'What to do next\n' + steps.join('\n') : '', known.length ? 'Worth knowing\n' + known.map(text => '- ' + text).join('\n') : '', ...limits].filter(Boolean).join('\n\n')),
      openTools: stories.flatMap(({ next }) => (next ?? []).slice(0, 1)).map(({ label, to }) => ({ label, to })).filter((tool, index, all) => all.findIndex(other => other.to === tool.to) === index) };
  } catch { return only('I couldn’t check what changed just now.', 'Ask me again in a moment.'); }
}

/** Home’s one line. Nothing is said when nothing changed or it could not be read. */
export async function homeChanges(db: SupabaseClient, tenant: Caller, since: unknown, now = new Date()): Promise<{ since: string; counts: string[]; question: string } | null> {
  const at = typeof since === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(since) ? new Date(since) : null;
  if (!at || !Number.isFinite(at.getTime()) || at >= now || at.getTime() < now.getTime() - LOOK_BACK_DAYS * DAY) return null;
  // The question names the minute, so the line counts from that same minute and the two always agree.
  const minute = new Date(Math.floor(at.getTime() / 60_000) * 60_000);
  try { const { entries, cutShort } = await loadChanges(db, tenant, { since: minute }, now); const counts = changeCounts(entries); return counts.length && !cutShort ? { since: moment(minute, now), counts, question: changesQuestion(minute, now) } : null; } catch { return null; }
}
