import type { SupabaseClient } from '@supabase/supabase-js';
import type { EllieInference } from 'enerlectra-core/ai/ellie.js';
import { DEFAULT_ZONE } from './calendarJobs.js';
import { whichCustomer, type FormReply, type Person } from './ellieFormRequests.js';
import { subject } from './ellieWholeBusiness.js';
import { learnedBeforeVisit } from './ellieKnownPatterns.js';
import { readIn } from './repairHandoffs.js';
import { heldQuantities, roundStock, soldQuantities } from './soldGoods.js';

/**
 * "Book a visit for Chanda tomorrow at 9 with Mutale." Ellie finds the open job, the place and a technician who is free,
 * and prepares one request: book the visit and send it. A visit always belongs to a job that is already open, so what
 * happens afterwards can be followed to the end. She asks for whatever is missing and never fills in a name or a time.
 */
type Caller = Parameters<typeof subject>[1];
export type VisitSource = 'CUSTOMER_SUPPORT' | 'WARRANTY' | 'WORK';
export type VisitProposal = { source: VisitSource; sourceId: string; sourceTitle: string; customerName: string | null; siteId: string; siteName: string;
  technicianId: string; technicianName: string; scheduledStart: string; scheduledEnd: string };
/** What the person has told her so far. It is kept with her question, so "tomorrow at 9" is an answer and not a new subject. */
export type VisitAsk = { about?: string; job?: string; technician?: string; date?: string; time?: string; until?: string; unsure?: boolean; jobs?: string[] };
export type VisitReply = FormReply & { visit?: VisitProposal; visitAsk?: VisitAsk };

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const month = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const today = (now: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const plus = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
const real = (year: number, monthNumber: number, day: number) => {
  const date = year + '-' + String(monthNumber).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : undefined;
};

/** The day, the time and whatever words are left. Times are the business's own clock; 1 to 6 without am or pm is the afternoon. */
export function readWhen(text: string, now: Date): { date?: string; time?: string; until?: string; rest: string } {
  let rest = ' ' + text + ' ', date: string | undefined, time: string | undefined, until: string | undefined;
  const first = today(now);
  const take = (pattern: RegExp, use: (found: RegExpExecArray) => string | undefined) => {
    if (date) return;
    const found = pattern.exec(rest), value = found ? use(found) : undefined;
    if (found && value) { date = value; rest = rest.replace(found[0], ' '); }
  };
  // A day and month with no year is the next one to come, unless it was only just missed.
  const near = (day: number, monthNumber: number, year?: string) => {
    if (year) return real(Number(year), monthNumber, day);
    const thisYear = Number(first.slice(0, 4));
    return [thisYear - 1, thisYear, thisYear + 1].map(value => real(value, monthNumber, day)).find(value => value && value >= plus(first, -60));
  };
  const monthOf = (name: string) => MONTHS.findIndex(item => item.startsWith(name.toLowerCase().slice(0, 3))) + 1;
  take(/\s(?:on )?(\d{4})-(\d{2})-(\d{2})(?=\s|,)/i, found => real(Number(found[1]), Number(found[2]), Number(found[3])));
  take(/\s(?:on )?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?=\s|,)/i, found => near(Number(found[1]), Number(found[2]), found[3]));
  take(new RegExp('\\s(?:on )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? ' + month + '(?:,? (\\d{4}))?(?=\\s|,)', 'i'), found => near(Number(found[1]), monthOf(found[2]), found[3]));
  take(new RegExp('\\s(?:on )?' + month + ' (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?(?=\\s|,)', 'i'), found => near(Number(found[2]), monthOf(found[1]), found[3]));
  take(/\s(?:the )?day after tomorrow(?=\s|,)/i, () => plus(first, 2));
  take(/\stomorrow(?=\s|,)/i, () => plus(first, 1));
  take(/\sin (\d{1,2}|a|one|two|three|four|five|six|seven|ten) (days?|weeks?)(?= time\s|\s|,)/i, found => {
    const count = Number(found[1]) || ({ a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10 } as Record<string, number>)[found[1].toLowerCase()];
    return count ? plus(first, count * (/^week/i.test(found[2]) ? 7 : 1)) : undefined;
  });
  take(/\s(?:later )?today(?=\s|,)/i, () => first);
  take(/\s(?:on |this |next |coming )*(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?=\s|,)/i, found =>
    plus(first, ((DAYS.indexOf(found[1].toLowerCase()) - new Date(first + 'T00:00:00Z').getUTCDay() + 7) % 7) || 7));
  const clock = (hour: string, minute: string | undefined, half: string | undefined) => {
    let value = Number(hour); const minutes = Number(minute ?? 0);
    if (half) { if (value < 1 || value > 12) return undefined; value = value % 12 + (half.toLowerCase() === 'pm' ? 12 : 0); }
    else if (hour.length === 1 && value >= 1 && value <= 6) value += 12;
    return value > 23 || minutes > 59 ? undefined : String(value).padStart(2, '0') + ':' + String(minutes).padStart(2, '0');
  };
  const range = /\s(?:from |between |at )?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)? ?(?:to|until|till|and|-|–) ?(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)?(?=\s|,)/i.exec(rest);
  if (range) { time = clock(range[1], range[2], range[3] ?? (range[6] && Number(range[1]) < Number(range[4]) && Number(range[4]) !== 12 ? range[6] : undefined)); until = clock(range[4], range[5], range[6]); if (time && until) rest = rest.replace(range[0], ' '); else time = until = undefined; }
  if (!time) {
    const single = /\s(?:at |from )(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)?(?: ?(?:hours|hrs|o'?clock))?(?=\s|,)/i.exec(rest) ?? /\s(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)(?=\s|,)/i.exec(rest) ?? /\s(\d{1,2})[:.](\d{2})(?=\s|,)/.exec(rest);
    const noon = single ? null : /\s(?:at )?(?:noon|midday)(?=\s|,)/i.exec(rest);
    if (single) { time = clock(single[1], single[2], single[3]); if (time) rest = rest.replace(single[0], ' '); }
    else if (noon) { time = '12:00'; rest = rest.replace(noon[0], ' '); }
  }
  return { date, time, until, rest: rest.replace(/\s(?:(?:in the |this )?(?:morning|afternoon|evening)|(?:some ?time )?(?:this|next) week|as soon as possible|asap|soon)(?=\s|,)/gi, ' ').replace(/[,\s]+/g, ' ').trim() };
}

const tidy = (message: string) => message.trim().replace(/[’]/g, '\'').replace(/[?!.\s]+$/, '').replace(/\s+/g, ' ')
  .replace(/^(?:(?:hi|hello|hey)\s+)?(?:ellie[,:]?\s+)?(?:please\s+)?(?:(?:can|could|will) you\s+)?(?:(?:help me|i (?:want|need|would like)|let's)\s+)?(?:to\s+)?(?:please\s+)?/i, '').replace(/,? please$/i, '');
const someone = /^(?:a |the |another |our )?(?:technician|engineer|installer|electrician|someone|somebody|anyone|team|whoever is free|anyone free)$/i;

/** A request to book or send a visit, or null when the words are about something else. */
export function visitRequest(message: string, now = new Date()): VisitAsk | null {
  const clean = tidy(message);
  if (clean.length > 240) return null;
  const book = /^(?:book|schedule|arrange|plan|organi[sz]e|set up|make)(?: in)?(?: (?:a|an|the|another))?(?: (?:site|service|repair|technician|technician's|maintenance|home))? (?:visit|technician|appointment|call-out|callout)(?:\s+(.*))?$/i.exec(clean);
  const send = book ? null : /^(?:send|dispatch)\s+(.{2,60}?)\s+(?:out )?to\s+(.{2,200})$/i.exec(clean);
  if (!book && !send) return null;
  const found = readWhen((book ? book[1] : send![2]) ?? '', now);
  let about = found.rest, technician: string | undefined, unsure = false;
  const helper = /^(.*?)\s*\b(?:with|and send|send|using)\s+(.{2,60})$/i.exec(about);
  if (helper) { about = helper[1]; technician = helper[2].trim(); }
  if (send) {
    const who = send[1].trim();
    if (someone.test(who)) technician = undefined;
    // "Send the invoice to Chanda" is not a visit. A name on its own needs a day or a time before it is one.
    else if (!found.date && !found.time || /^(?:the|a|an|my|our|some|this|that|his|her|their|\d)\b/i.test(who)) return null;
    else { technician = who; unsure = true; }
  }
  if (technician && someone.test(technician)) technician = undefined;
  about = about.replace(/^(?:for|to|at|on|about|with)\s+/i, '').replace(/^(?:customer|client)\s+/i, '').replace(/\s+(?:for|to|at|on|by)$/i, '').trim();
  if (/^(?:me|us|him|her|them|it|this|that)$/i.test(about)) about = '';
  return { ...(about ? { about } : {}), ...(technician ? { technician } : {}), ...(found.date ? { date: found.date } : {}), ...(found.time ? { time: found.time } : {}), ...(found.until ? { until: found.until } : {}), ...(unsure ? { unsure } : {}) };
}

/** An answer to her own question. Anything that is not the missing day, time, job or name is left to be a new subject. */
export function visitAnswer(message: string, asked: VisitAsk, now = new Date()): VisitAsk | null {
  const clean = tidy(message);
  if (!clean || clean.length > 120 || /^(?:no|stop|cancel|forget it|never ?mind|not now|what|who|when|where|why|how|which|is|are|does|do|did|show|tell|order|remind|prepare|register)\b/i.test(clean)) return null;
  const found = readWhen(clean, now), next: VisitAsk = { ...asked };
  delete next.unsure;
  if (found.date) next.date = found.date;
  if (found.time) { next.time = found.time; if (found.until) next.until = found.until; else delete next.until; }
  let words = found.rest.replace(/^(?:(?:yes|ok|okay|sure)\b,?\s*)?(?:(?:for|with|on|at|send|use|give it to|by|and|book it)\b\s*)*/i, '').replace(/\s+(?:on|at|and|for)$/i, '').trim();
  if (!words) return found.date || found.time ? next : null;
  if (words.split(' ').length > 8) return null;
  if (!asked.about) return { ...next, about: words };
  const jobs = asked.jobs ?? [];
  if (jobs.length && !asked.job) {
    const place = /^(?:the )?(?:number |no\.? )?([1-9]|first|second|third|fourth|fifth)(?: one)?$/i.exec(words)?.[1].toLowerCase();
    const index = place ? Number(place) || ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(place) + 1 : 0;
    if (index && jobs[index - 1]) return { ...next, job: jobs[index - 1] };
    return { ...next, job: words };
  }
  if (someone.test(words)) return found.date || found.time ? next : null;
  words = words.replace(/^(?:technician|engineer)\s+/i, '');
  // Once the job is settled and she has asked who should go, a short answer is a name, even one nobody here has.
  const asking = Boolean(asked.job) && !asked.technician && words.split(' ').length <= 3;
  return { ...next, technician: words, ...(found.date || found.time || asking ? {} : { unsure: true }) };
}

const say = (summary: string, rationale = '', evidenceUsed: string[] = []): EllieInference => ({ summary, rationale, recommendationType: 'NO_ACTION', confidence: 1, evidenceUsed, targetResourceIds: [] });
const only = (summary: string, rationale = '', openTools: FormReply['openTools'] = []): VisitReply => ({ inference: say(summary, rationale), openTools });
async function rows<T = any>(query: PromiseLike<unknown>): Promise<T[]> {
  const { data, error } = await query as { data: T[] | null; error: unknown };
  if (error) throw error;
  return data ?? [];
}
/** The instant for a time on the business's own clock. */
function instant(date: string, time: string) {
  const guess = new Date(date + 'T' + time + ':00Z');
  const shown = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(guess).replace(', ', 'T');
  return new Date(guess.getTime() - (Date.parse(shown + ':00Z') - guess.getTime()));
}
const clockText = (at: string | Date) => new Date(at).toLocaleTimeString('en-GB', { timeZone: DEFAULT_ZONE, hour: '2-digit', minute: '2-digit' });
/** "Monday 4 January, 09:00 to 11:00" */
export const visitTime = (start: string | Date, end?: string | Date | null) => new Date(start).toLocaleDateString('en-GB', { timeZone: DEFAULT_ZONE, weekday: 'long', day: 'numeric', month: 'long' }).replace(',', '') + ', ' + clockText(start) + (end ? ' to ' + clockText(end) : '');

type OpenJob = { source: VisitSource; id: string; title: string; site_id: string | null; asset_id: string | null; customer_id: string | null };
const SOURCES = [
  { source: 'CUSTOMER_SUPPORT', table: 'customer_support_cases', area: 'CUSTOMER_SUPPORT', read: 'customer.read', closed: ['RESOLVED', 'CLOSED'] },
  { source: 'WARRANTY', table: 'warranty_claims', area: 'WARRANTY', read: 'customer.read', closed: ['REJECTED', 'RESOLVED', 'CLOSED'] },
  { source: 'WORK', table: 'work_items', area: null, read: 'work.read', closed: ['COMPLETED', 'CANCELLED'] },
] as const;
export const visitSourceHref = (source: VisitSource, id: string) => source === 'WORK' ? '/workspace/work/' + id : '/workspace/capabilities/' + source + '?recordId=' + id;
const visitHref = (id: string) => '/workspace/capabilities/FIELD_SERVICE?recordId=' + id;
const SETTLED = '(COMPLETED,FAILED,CANCELLED)';

/** Everyone here who can carry out a visit, by the name the team sees. */
async function technicians(db: SupabaseClient, org: string) {
  const roles = new Set((await rows<{ role_id: string }>(db.from('role_permissions').select('role_id,permissions!inner(key)').eq('permissions.key', 'work.execute'))).map(row => row.role_id));
  const members = await rows(db.from('memberships').select('actor_id,actors!inner(display_name,email,status,actor_type),membership_roles(role_id)').eq('organization_id', org).eq('status', 'ACTIVE').eq('actors.status', 'ACTIVE').eq('actors.actor_type', 'HUMAN').limit(500));
  return members.filter(row => (row.membership_roles ?? []).some((item: any) => roles.has(item.role_id)))
    .map(row => ({ id: row.actor_id as string, name: String(row.actors.display_name?.trim() || row.actors.email || '') })).filter(row => row.name).sort((a, b) => a.name.localeCompare(b.name));
}
const list = (names: string[]) => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' or ' + names.at(-1);

const longDay = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** Who may have to pay, and whether the part is on the shelf. Said before anyone is sent, and only as far as the records go. */
async function beforeSending(db: SupabaseClient, tenant: Caller, job: OpenJob, now: Date): Promise<string> {
  const org = tenant.organizationId, on = (key: string, permission: string) => tenant.operatingContext.capabilities.includes(key) && tenant.permissions.includes(permission);
  const cover = job.source === 'CUSTOMER_SUPPORT' && on('WARRANTY', 'asset.read'), parts = on('STOCK', 'stock.read');
  if (job.source === 'WORK' || !cover && !parts) return '';
  if (!job.asset_id) return 'No equipment is linked to this job, so I can’t check ' + [cover ? 'its warranty' : '', parts ? 'the parts' : ''].filter(Boolean).join(' or ') + '.';
  const said: string[] = [];
  if (cover) try {
    const held = await rows<{ ends_on: string | null }>(db.from('asset_warranty_coverages').select('ends_on').eq('organization_id', org).eq('asset_id', job.asset_id).eq('status', 'ACTIVE').limit(100));
    const current = held.filter(row => !row.ends_on || row.ends_on >= today(now)), last = (list: typeof held) => list.map(row => row.ends_on ?? '9999').sort().at(-1)!;
    said.push(current.length ? 'The equipment is under warranty' + (last(current) === '9999' ? '' : ' until ' + longDay(last(current))) + ', so the supplier may cover the repair.'
      : held.length ? 'The warranty ended on ' + longDay(last(held)) + ', so agree who pays first.' : 'No warranty is saved for this equipment, so agree who pays first.');
  } catch { said.push('I couldn’t check the warranty just now.'); }
  if (parts) try {
    const [unit] = await rows<{ product_id: string }>(db.from('stock_units').select('product_id').eq('organization_id', org).eq('asset_id', job.asset_id).limit(1));
    const [product] = unit ? await rows<{ name: string }>(db.from('stock_products').select('name').eq('organization_id', org).eq('id', unit.product_id).limit(1)) : [];
    if (!unit || !product) said.push('I can’t match it to a product in Stock, so check the parts before they go.');
    else {
      const [held, sold] = await Promise.all([heldQuantities(db, org, [unit.product_id]), soldQuantities(db, tenant)]);
      const shelf = held.get(unit.product_id) ?? 0, free = roundStock(shelf - (sold.get(unit.product_id) ?? 0));
      said.push('If it has to be replaced: ' + (free > 0 ? free + ' × ' + product.name + ' in stock.' : shelf > 0 ? 'every ' + product.name + ' in stock is already sold, so order one.' : 'no ' + product.name + ' is in stock, so order one.'));
    }
  } catch { said.push('I couldn’t check the parts just now.'); }
  return said.join(' ');
}

/** `canRequest` says whether this person may ask a colleague to approve it here. Without that she still does the finding and opens the job. */
export async function visitReply(db: SupabaseClient, tenant: Caller, ask: VisitAsk, canRequest: boolean, now = new Date()): Promise<VisitReply | null> {
  const org = tenant.organizationId, may = (permission: string) => tenant.permissions.includes(permission), on = (key: string) => tenant.operatingContext.capabilities.includes(key);
  const { unsure, ...known } = ask;
  const wait = (summary: string, rationale: string, missing: VisitAsk = known, openTools: FormReply['openTools'] = []): VisitReply => ({ ...only(summary, rationale, openTools), visitAsk: missing });
  try {
    const team = unsure || ask.technician ? await technicians(db, org) : null;
    const named = (name: string) => {
      if (/^(?:me|myself)$/i.test(name)) return team!.filter(row => row.id === tenant.actorId);
      const words = name.toLowerCase().split(/\s+/), full = team!.filter(row => row.name.toLowerCase() === name.toLowerCase());
      return full.length ? full : team!.filter(row => words.every(word => row.name.toLowerCase().split(/[\s@._-]+/).includes(word)));
    };
    const chosen = ask.technician ? named(ask.technician) : [];
    // The words only looked like a visit. With nobody here by that name, they are left to mean something else.
    if (unsure && !chosen.length) return null;
    if (!on('FIELD_SERVICE')) return only('Service & repair jobs is not turned on for this business.', 'The owner can turn it on in Settings.');
    if (!['work.execute', 'work.assign', 'site.read', 'customer.read'].every(may)) return only('Your role can’t book visits here.', 'An owner or a coordinator books visits and sends technicians.');
    if (!ask.about) return wait('Who is the visit for?', 'Give me the customer’s name.');

    const who: { id: string; name: string } | { many: Person[] } | null = await subject(db, tenant, ask.about);
    if (!who) return wait('I didn’t find “' + ask.about + '”.', 'Check the spelling, or give me an invoice, site or serial number.', { ...known, about: undefined });
    if ('many' in who) return { ...whichCustomer(ask.about, who.many), visitAsk: { ...known, about: undefined } };

    const sites = await rows<{ id: string; name: string; customer_id: string | null }>(db.from('sites').select('id,name,customer_id').eq('organization_id', org).eq('customer_id', who.id).eq('status', 'ACTIVE').order('name').limit(200));
    const open: OpenJob[] = [];
    for (const kind of SOURCES) {
      if (kind.area && !on(kind.area) || !may(kind.read)) continue;
      const read = () => db.from(kind.table).select('id,title,site_id,asset_id,customer_id').eq('organization_id', org).not('status', 'in', '(' + kind.closed.join(',') + ')').order('created_at', { ascending: false }).limit(50);
      const found = await rows<Omit<OpenJob, 'source'>>(read().eq('customer_id', who.id));
      // Work raised from a service plan or an alert often knows only the place.
      if (kind.source === 'WORK') found.push(...await readIn<Omit<OpenJob, 'source'>>(sites.map(row => row.id), part => read().is('customer_id', null).in('site_id', part)));
      for (const row of found) if (kind.source !== 'WORK' || row.site_id) open.push({ ...row, source: kind.source });
    }
    const customer = { label: 'Open the customer', to: '/workspace/customers/' + who.id };
    if (!open.length) return only(who.name + ' has no open job to visit for.', 'Record the problem as a support case first. Then I can book the visit and follow it until the problem is solved.', [customer]);

    const visits = await rows<{ id: string; title: string; status: string; assigned_to: string | null; scheduled_start: string | null; scheduled_end: string | null }>(
      db.from('field_service_orders').select('id,title,status,assigned_to,scheduled_start,scheduled_end').eq('organization_id', org).not('status', 'in', SETTLED).order('scheduled_start').limit(1000));
    const links = [...await readIn<{ record: string; visit: string }>(open.filter(row => row.source !== 'WORK').map(row => row.id), part => db.from('service_case_field_visits').select('record:source_record_id,visit:field_service_order_id').eq('organization_id', org).in('source_record_id', part)),
      ...await readIn<{ record: string; visit: string }>(open.filter(row => row.source === 'WORK').map(row => row.id), part => db.from('work_item_field_visits').select('record:work_item_id,visit:field_service_order_id').eq('organization_id', org).in('work_item_id', part))];
    const visitOf = (job: OpenJob) => visits.find(visit => links.some(link => link.record === job.id && link.visit === visit.id));
    const titled = (words: string) => { const exact = open.filter(row => row.title.toLowerCase() === words.toLowerCase()); return exact.length ? exact : open.filter(row => words.toLowerCase().split(/\s+/).every(word => row.title.toLowerCase().includes(word))); };
    let wanted = ask.job ? open.filter(row => row.id === ask.job) : open;
    if (ask.job && !wanted.length) wanted = titled(ask.job);
    if (!wanted.length) return wait('I didn’t find “' + ask.job + '” for ' + who.name + '.', 'The open jobs are:\n' + open.slice(0, 5).map((row, index) => (index + 1) + '. ' + row.title).join('\n'), { ...known, job: undefined, jobs: open.slice(0, 5).map(row => row.id) });
    const free = wanted.filter(row => !visitOf(row));
    if (!free.length) {
      const visit = visitOf(wanted[0])!;
      return only('“' + wanted[0].title + '” already has a visit' + (visit.scheduled_start ? ', ' + visitTime(visit.scheduled_start, visit.scheduled_end) : ' with no time set') + '.', visit.status === 'OPEN' ? 'It has not been sent to a technician yet. Open it to set the time and send it.' : 'To change it, cancel that visit first. Then I can book another.', [{ label: 'Open the visit', to: visitHref(visit.id) }]);
    }
    if (free.length > 1) return wait(who.name + ' has ' + free.length + ' open jobs without a visit.', free.slice(0, 5).map((row, index) => (index + 1) + '. ' + row.title).join('\n') + '\n\nWhich one is the visit for?', { ...known, job: undefined, jobs: free.slice(0, 5).map(row => row.id) });
    const job = free[0], settled: VisitAsk = { ...known, job: job.id, jobs: undefined };
    const openJob = { label: 'Open the job', to: visitSourceHref(job.source, job.id) };

    let siteId = job.site_id;
    if (!siteId && job.asset_id) siteId = (await rows<{ site_id: string | null }>(db.from('assets').select('site_id').eq('organization_id', org).eq('id', job.asset_id).limit(1)))[0]?.site_id ?? null;
    if (!siteId && sites.length === 1) siteId = sites[0].id;
    const [site] = siteId ? await rows<{ id: string; name: string; customer_id: string | null }>(db.from('sites').select('id,name,customer_id').eq('organization_id', org).eq('id', siteId).eq('status', 'ACTIVE').limit(1)) : [];
    if (!site) return only('I don’t know where the visit for “' + job.title + '” should go.', sites.length ? who.name + ' has ' + sites.length + ' sites. Open the job and choose the right one.' : 'No site is saved for it. Open the job and add the place first.', [openJob]);

    if (ask.date && ask.date < today(now)) return wait(visitTime(instant(ask.date, '12:00')).split(',')[0] + ' has already passed.', 'Which day should the visit be?', { ...settled, date: undefined }, [openJob]);
    const start = ask.date && ask.time ? instant(ask.date, ask.time) : null;
    const end = start ? ask.until ? instant(ask.date!, ask.until) : new Date(start.getTime() + 2 * 3_600_000) : null;
    if (start && start <= now) return wait(visitTime(start) + ' has already passed.', 'What time should the visit be?', { ...settled, time: undefined, until: undefined }, [openJob]);
    if (start && end! <= start) return wait('The visit would end before it starts.', 'What time should it start and finish?', { ...settled, time: undefined, until: undefined }, [openJob]);
    const people = team ?? await technicians(db, org);
    const clash = (id: string) => start ? visits.find(visit => visit.assigned_to === id && visit.scheduled_start && new Date(visit.scheduled_start) < end! && new Date(visit.scheduled_end ?? Date.parse(visit.scheduled_start) + 3_600_000) > start) : undefined;
    const available = people.filter(row => !clash(row.id));
    const freeNow = (except?: string) => { const names = available.filter(row => row.id !== except).slice(0, 8).map(row => row.name); return names.length ? 'Free then: ' + list(names) + '.' : 'Nobody is free then. Try another time.'; };
    if (ask.technician && chosen.length !== 1) return wait(chosen.length ? 'More than one person matches “' + ask.technician + '”.' : 'Nobody called “' + ask.technician + '” carries out visits here.', start ? freeNow() : 'You can send ' + list(people.slice(0, 8).map(row => row.name)) + '.', { ...settled, technician: undefined }, [openJob]);
    const technician = chosen[0];
    if (!technician || !start) {
      const need = [!ask.date ? 'Which day' : '', !ask.time ? 'what time' : '', !technician ? 'who should go' : ''].filter(Boolean);
      const question = need.length > 1 ? need.slice(0, -1).join(', ') + ' and ' + need.at(-1) : need[0];
      return wait(question[0].toUpperCase() + question.slice(1) + '?', 'The visit is for “' + job.title + '” at ' + site.name + '.' + (!technician ? ' ' + (start ? freeNow() : 'You can send ' + list(people.slice(0, 8).map(row => row.name)) + '.') : ''), settled, [openJob]);
    }
    const busy = clash(technician.id);
    if (busy) return wait(technician.name + ' is already booked then.', '“' + busy.title + '”, ' + visitTime(busy.scheduled_start!, busy.scheduled_end) + '. ' + freeNow(technician.id) + ' Give me another name or time.', { ...settled, technician: undefined }, [openJob]);
    const visit: VisitProposal = { source: job.source, sourceId: job.id, sourceTitle: job.title, customerName: job.customer_id ?? site.customer_id ? who.name : null, siteId: site.id, siteName: site.name,
      technicianId: technician.id, technicianName: technician.name, scheduledStart: start.toISOString(), scheduledEnd: end!.toISOString() };
    const plan = technician.name + ' goes to ' + site.name + ' on ' + visitTime(start, end) + '.' + (ask.until ? '' : ' I have allowed two hours.');
    const [weighed, learned] = await Promise.all([beforeSending(db, tenant, job, now), learnedBeforeVisit(db, tenant, job, now)]);
    const first = [learned, weighed].filter(Boolean).map(text => '\n\n' + text).join('');
    return canRequest
      ? { inference: say('The visit for “' + job.title + '” is ready to check.', plan + first + '\n\nNothing is booked yet. Once a colleague approves it, I book it and send it to ' + technician.name + '. The customer is not messaged.'), openTools: [openJob], visit }
      : { inference: say('Here is the visit for “' + job.title + '”.', plan + first + '\n\nNothing is booked yet. Open the job and book it there.'), openTools: [openJob] };
  } catch { return only('I couldn’t get that visit ready just now.', 'Nothing was booked. Ask me again in a moment.'); }
}

/** Why a reviewed visit can no longer be booked. Nothing has been saved in any of these cases. */
export const VISIT_PROBLEMS: Readonly<Record<string, string>> = {
  NATIVE_VISIT_TIME_PASSED: 'The visit time has passed. Decline this and ask for a new time.',
  NATIVE_VISIT_TECHNICIAN_BUSY: 'The technician now has another visit at that time. Decline this and ask for another time or person.',
  NATIVE_VISIT_TECHNICIAN_UNAVAILABLE: 'The technician can no longer carry out visits here. Decline this and choose someone else.',
  NATIVE_VISIT_ALREADY_BOOKED: 'This job already has a visit. Decline this request.',
  NATIVE_VISIT_JOB_CLOSED: 'This job has been closed. Decline this request.',
  NATIVE_VISIT_TARGET_CHANGED: 'The job, place or name has changed since this was asked. Decline this and ask for it again.',
};
