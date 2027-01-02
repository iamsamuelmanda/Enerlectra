import type { SupabaseClient } from '@supabase/supabase-js';
import { customersLike, whichCustomer, type FormReply } from './ellieFormRequests.js';
import { amount, customerMoney, day, rows, say } from './ellieMoneyAnswers.js';
import { canSeeTools, connectedTools, downLine, isDown } from './ellieTools.js';
import { gmailSender } from './gmailOutbound.js';
import { fieldVisitAssigneeScope } from './fieldVisitAccess.js';
import { readIn } from './repairHandoffs.js';

/**
 * A customer wrote in. Ellie works out what they are asking, looks at their records and writes the reply. A person reads it
 * and presses send: nothing here sends. What the customer wrote is only ever compared with words, never followed as an
 * instruction. What is on their records is told only to somebody already confirmed as that customer.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
type Contact = { id: string; channel: string; customer_id: string | null; display_name: string | null; verification_status: string };
type Written = { id: string; connection_id: string | null; contact_id: string; channel: string; direction: string; message_type: string | null; text_body: string | null; occurred_at: string };
export type ReplyDraft = { status: 'READY' | 'NOT_NEEDED' | 'UNCLEAR' | 'NOTHING' | 'TOO_LATE'; text: string; from: string[]; check: string[] };

const DAY = 86_400_000;
export const CHANNEL: Record<string, string> = { WHATSAPP: 'WhatsApp', SMS: 'SMS', EMAIL: 'email' };
export type Intent = 'DANGER' | 'PAID' | 'OWE' | 'VISIT' | 'FAULT' | 'PAYGO' | 'QUOTE';
/** Plain words only. When nothing fits, she says so instead of guessing what somebody meant. */
export function askedFor(text: string): Intent[] | 'THANKS' | null {
  // An email carries the letters it answers. Only what they wrote this time counts.
  const said = text.split(/\n\s*(?:On .{5,120} wrote:|-{2,} ?Original Message)/i)[0].split('\n').filter(line => !/^\s*>/.test(line)).join(' ').replace(/[’]/g, '\'').replace(/\s+/g, ' ').trim();
  if (!said) return null;
  if (/^(?:(?:ok(?:ay)?|thanks?|thank you|many thanks|great|noted|perfect|alright|fine|received|well received|zikomo|natotela|twalumba|so much|very much|sir|madam|boss|a lot|kwambiri|sana)[\s,.!]*)+$/i.test(said)) return 'THANKS';
  const has = (pattern: RegExp) => pattern.test(said), found: Intent[] = [];
  if (has(/\b(?:smok(?:e|ing)|burn(?:s|t|ing)?|(?:caught|on|a) fire|spark(?:s|ing)?|electric(?:al)? shock|shocked|exploded?)\b/i)) found.push('DANGER');
  if (has(/\b(?:i|we|i've|we've|have|just|already|had)\b.{0,30}\b(?:paid|deposited|transferred|sent (?:the |you |your |some )*(?:money|payment|cash|zmw|k ?\d|\d))/i) && !has(/\b(?:not|never|haven't|hasn't|didn't|yet to)\b.{0,15}\b(?:paid|sent|deposited|transferred)\b/i) || has(/\bproof of payment\b/i)) found.push('PAID');
  else if (has(/\b(?:how much|what)\b.{0,30}\b(?:owe|owing|balance|left to pay|remaining|supposed to pay)\b|\b(?:my|our|the|outstanding|current) balance\b|\bstatement of account\b/i)) found.push('OWE');
  if (has(/\bwhen\b.{0,50}\b(?:com(?:e|ing)|visit|technician|arriv\w+|fix(?:ed|ing)?|install\w*|repair\w*|team)\b|\b(?:technician|engineer|team|visit|appointment)\b.{0,40}\b(?:when|what time|coming|today|tomorrow|late|not (?:come|here|arrived))\b/i)) found.push('VISIT');
  if (has(/\b(?:token|unlock|units|credit|days left|top ?up)\b/i)) found.push('PAYGO');
  if (has(/\b(?:not|isn't|stopped|won't|doesn't|no longer) (?:\w+ )?(?:work(?:ing)?|charg(?:e|ing)|(?:com|turn|switch)(?:e|ing)? on|start(?:ing)?)\b|\bno (?:power|lights?|electricity|supply)\b|\b(?:broken|fault(?:y)?|beep(?:s|ing)?|alarm|error|tripp(?:ed|ing)|dead|went off|goes off|switched off|problem with)\b/i)) found.push('FAULT');
  if (!found.length && has(/\b(?:quote|quotation|prices?|how much (?:is|are|for|do|does)|cost|(?:want|like|need|looking) (?:to buy|for)|interested in|do you (?:sell|have|install))\b/i)) found.push('QUOTE');
  return found.length ? found : null;
}

const clock = (value: string) => new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lusaka' });
const longDay = (value: string) => new Date(value).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Africa/Lusaka' });
const may = (tenant: Caller, ...needed: string[]) => needed.every(permission => tenant.permissions.includes(permission));
const on = (tenant: Caller, area: string) => tenant.operatingContext.capabilities.includes(area);

/** What they have written since somebody here last answered. */
async function unanswered(db: SupabaseClient, tenant: Caller, contactId: string) {
  const messages = await rows<Written>(db.from('communication_messages').select('id,connection_id,contact_id,channel,direction,message_type,text_body,occurred_at').eq('organization_id', tenant.organizationId).eq('contact_id', contactId).order('occurred_at', { ascending: false }).limit(20));
  const answered = messages.findIndex(row => row.direction !== 'INBOUND');
  return (answered < 0 ? messages : messages.slice(0, answered)).reverse();
}

export async function replyDraft(db: SupabaseClient, tenant: Caller, contactId: string, now = new Date()): Promise<ReplyDraft | null> {
  const org = tenant.organizationId, nothing = (status: ReplyDraft['status'], ...check: string[]): ReplyDraft => ({ status, text: '', from: [], check });
  if (!may(tenant, 'communication.read', 'communication.send')) return null;
  const [contact] = await rows<Contact>(db.from('communication_contacts').select('id,channel,customer_id,display_name,verification_status').eq('organization_id', org).eq('id', contactId).limit(1));
  if (!contact || contact.verification_status === 'REJECTED') return null;
  const waiting = await unanswered(db, tenant, contact.id), last = waiting.at(-1);
  if (!last) return nothing('NOTHING', 'They have not written since the last reply.');
  if (contact.channel === 'WHATSAPP' && now.getTime() - Date.parse(last.occurred_at) >= DAY) return nothing('TOO_LATE', 'They wrote more than 24 hours ago, and WhatsApp no longer allows a reply until they write again. Call them instead.');
  const said = waiting.map(row => row.text_body?.trim() ?? '').filter(Boolean).join('\n'), media = waiting.filter(row => row.message_type && !['text', 'email', 'sms'].includes(row.message_type.toLowerCase()));
  const unseen = media.length ? ['They also sent ' + (media.some(row => row.message_type === 'audio') ? 'a voice note, which I can’t listen to' : 'a photo or file, which I haven’t looked at') + '. Check it first.'] : [];
  const asked = askedFor(said);
  if (asked === 'THANKS' && !media.length) return nothing('NOT_NEEDED', 'They only said thank you, so no reply is needed.');
  if (!asked || asked === 'THANKS') return nothing('UNCLEAR', ...(unseen.length ? unseen : ['I can’t tell what they need from what they wrote, so write this one yourself.']));

  const known = contact.verification_status === 'VERIFIED' && contact.customer_id !== null && may(tenant, 'customer.read'), customerId = known ? contact.customer_id! : '';
  const person = known ? (await rows<{ id: string; name: string }>(db.from('customers').select('id,name').eq('organization_id', org).eq('id', customerId).limit(1)))[0] : undefined;
  const lines: string[] = [], from: string[] = [], check: string[] = [...unseen];
  const unknown = !person;
  if (unknown && asked.some(item => item !== 'QUOTE' && item !== 'DANGER')) check.push('This contact isn’t linked to a customer yet, so I kept their records out of it. Say who they are first.');

  type Visit = { title: string | null; status: string; scheduled_start: string | null };
  const scope = fieldVisitAssigneeScope(tenant), readsVisits = Boolean(person) && on(tenant, 'FIELD_SERVICE') && may(tenant, 'site.read') && !scope;
  let booked: Visit | undefined, checkedVisits = false;
  if (readsVisits && asked.some(item => ['VISIT', 'FAULT', 'DANGER'].includes(item))) {
    const sites = await rows<{ id: string }>(db.from('sites').select('id').eq('organization_id', org).eq('customer_id', customerId).limit(1000));
    const visits = (await readIn<Visit>(sites.map(row => row.id), part => db.from('field_service_orders').select('title,status,scheduled_start').eq('organization_id', org).in('site_id', part).in('status', ['DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SITE', 'IN_PROGRESS', 'OPEN']).limit(1000) as any));
    booked = visits.filter(row => row.scheduled_start && Date.parse(row.scheduled_start) > now.getTime() - 3 * 3_600_000).sort((a, b) => a.scheduled_start!.localeCompare(b.scheduled_start!))[0]; checkedVisits = true;
  }
  const visitLine = () => booked ? booked.status === 'EN_ROUTE' ? 'Our technician is on the way to you.' : ['ON_SITE', 'IN_PROGRESS'].includes(booked.status) ? 'Our technician is at the site now.' : 'Our technician is booked to visit you on ' + longDay(booked.scheduled_start!) + ' at ' + clock(booked.scheduled_start!) + '.' : '';
  const useVisit = () => { from.push('the visit “' + (booked!.title?.trim() || 'Site visit') + '” booked for ' + day(booked!.scheduled_start!)); return visitLine(); };

  if (asked.includes('DANGER')) { lines.push('Please keep away from the equipment, and switch it off only if it is safe to do so. We are treating this as urgent.'); check.unshift('This may be dangerous. Call them now; don’t rely on a message.'); }
  if (person && (asked.includes('PAID') || asked.includes('OWE'))) {
    if (!may(tenant, 'payments.manage') || !on(tenant, 'COLLECTIONS') && !on(tenant, 'SALES')) check.push('Your role doesn’t include payments, so ask a colleague to confirm the money part.');
    else {
      const money = await customerMoney(db, tenant, customerId);
      if (asked.includes('PAID')) {
        const debts = await rows<{ id: string }>(db.from('collection_obligations').select('id').eq('organization_id', org).eq('customer_id', customerId).limit(1000));
        const recent = (await readIn<{ amount: number; currency: string; confirmed_at: string; reversed_at: string | null }>(debts.map(row => row.id), part => db.from('collection_allocations').select('amount,currency,confirmed_at,reversed_at').eq('organization_id', org).in('obligation_id', part).gte('confirmed_at', new Date(Date.parse(waiting[0].occurred_at) - 3 * DAY).toISOString()).limit(1000) as any))
          .filter(row => !row.reversed_at).sort((a, b) => b.confirmed_at.localeCompare(a.confirmed_at))[0];
        // A payment is only ever confirmed from the records. Saying so is not the same as the money arriving.
        if (recent) { lines.push('Thank you. We have your payment of ' + amount(Number(recent.amount), recent.currency) + ' recorded on ' + day(recent.confirmed_at) + '.'); from.push('the payment recorded on ' + day(recent.confirmed_at)); }
        else { lines.push('Thank you for letting us know. We can’t see the payment yet. Please send us the transaction reference and the amount so we can check it.'); check.push('No payment from them is recorded in the days around this message. Check your statement before you confirm anything.'); }
      } else {
        const open = money.owed.filter(row => !row.disputed);
        if (open.length) { lines.push(open.length === 1 ? 'You have ' + amount(open[0].value, open[0].currency) + ' left to pay' + (/^INV-/.test(open[0].name) ? ' on ' + open[0].name : '') + ', due ' + day(open[0].due) + '.' : 'You have these left to pay: ' + open.slice(0, 4).map(row => (/^INV-/.test(row.name) ? row.name + ', ' : '') + amount(row.value, row.currency) + ', due ' + day(row.due)).join('; ') + '.'); from.push('what they still owe'); if (open.length > 4) check.push('They owe on ' + open.length + ' things and only the first 4 are listed.'); }
        else if (money.owed.length) check.push('What they owe is disputed, so settle that with them yourself.');
        else { lines.push('Our records show nothing left to pay. Thank you.'); from.push('their payments'); }
        if (money.noted.length) check.push('A payment from them is written down but not taken off their balance yet, so the figure may be too high.');
      }
    }
  }
  if (person && asked.includes('PAYGO')) {
    if (on(tenant, 'PAYGO') && may(tenant, 'paygo.read')) {
      const accounts = await rows<{ account_number: string; status: string; paid_until: string | null }>(db.from('paygo_accounts').select('account_number,status,paid_until').eq('organization_id', org).eq('customer_id', customerId).limit(1000));
      const active = accounts.filter(row => row.status === 'ACTIVE' && row.paid_until);
      for (const row of active.slice(0, 2)) { lines.push('Your PAYGo account ' + row.account_number + (Date.parse(row.paid_until!) > now.getTime() ? ' is paid until ' : ' ran out on ') + day(row.paid_until!) + (Date.parse(row.paid_until!) > now.getTime() ? '.' : '. Please make a payment to continue.')); from.push('PAYGo account ' + row.account_number); }
      if (!active.length) check.push('They have no active PAYGo account, so check what they mean.');
      else if (/\b(?:token|code)\b/i.test(said)) check.push('They may need their unlock code. Open their PAYGo account to send it; I leave codes out of messages.');
    } else check.push('I can’t see PAYGo accounts with your role, so check that part.');
  }
  if (person && asked.includes('FAULT')) {
    const cases = on(tenant, 'CUSTOMER_SUPPORT') ? await rows<{ title: string; status: string }>(db.from('customer_support_cases').select('title,status').eq('organization_id', org).eq('customer_id', customerId).in('status', ['OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'ESCALATED']).limit(1000)) : [];
    lines.push('We’re sorry about the trouble.' + (booked ? ' ' + useVisit() : cases.length ? ' We have a case open for you and are working on it.' : ' Please tell us when it started and what the screen or lights on the equipment show.'));
    if (cases.length) from.push('their open case “' + cases[0].title + '”');
    if (!booked && checkedVisits) check.push(cases.length ? 'No visit is booked for them yet. Book one before you promise a time.' : 'No case is open for this. Open one from their message so it isn’t lost.');
  } else if (person && (asked.includes('VISIT') || asked.includes('DANGER') && booked)) {
    if (booked) lines.push(useVisit());
    else if (checkedVisits) { lines.push('Your visit isn’t booked yet. We will send you the day and time once it is.'); check.push('No visit is booked for them. Book one, then tell them the time.'); }
    else check.push('I can’t see visits with your role, so check that part.');
  }
  if (asked.includes('QUOTE')) {
    const [quote] = person && on(tenant, 'SALES') && may(tenant, 'sales.read') ? await rows<{ quote_number: string; total: number; currency: string; valid_until: string | null }>(db.from('quotes').select('quote_number,total,currency,valid_until,updated_at').eq('organization_id', org).eq('customer_id', customerId).eq('status', 'SENT').order('updated_at', { ascending: false }).limit(1)) : [];
    if (quote && (!quote.valid_until || quote.valid_until >= new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10))) { lines.push('We sent you quote ' + quote.quote_number + ' for ' + amount(Number(quote.total), quote.currency) + (quote.valid_until ? ', valid until ' + day(quote.valid_until) : '') + '. Would you like to go ahead, or change anything?'); from.push(quote.quote_number); check.push('I’m assuming they mean ' + quote.quote_number + '. Check, in case they want something else.'); }
    else lines.push('Thank you for asking. Please tell us what you would like to power, such as lights, a fridge or a pump, and where the site is, so we can prepare a quote.');
  }
  // They may be anybody, so a general question is all that is safe to answer.
  if (unknown && !lines.length) lines.push('Thank you for your message. Please send us your full name and the phone number or invoice number on your account so we can help.');
  if (!lines.length) return nothing('UNCLEAR', ...check);
  const greeting = 'Hello' + (person ? ' ' + person.name.trim().split(/\s+/)[0] : '') + '. ';
  // One text holds 459 characters. Cutting a sentence in half could change what it says.
  while (contact.channel === 'SMS' && lines.length > 1 && (greeting + lines.join(' ')).length > 459) { lines.pop(); check.push('The text was too long, so I left the last part out.'); }
  return { status: 'READY', text: greeting + lines.join(' '), from: [...new Set(from)], check: [...new Set(check)] };
}

export type ReplyRequest = { job: 'REPLY'; about: string } | { job: 'WAITING'; channel: 'WHATSAPP' | 'SMS' | 'EMAIL' | null };
export function replyRequest(message: string): ReplyRequest | null {
  const clean = message.trim().replace(/[’]/g, '\'').replace(/\s+/g, ' ').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)[,.!]? )?(?:ellie[,:]? )?(?:please )?(?:(?:can|could|will) you )?(?:please )?(?:(?:tell|show) me )?(?:help me (?:to )?)?/i, '').replace(/,? please$/i, '');
  if (clean.length > 160) return null;
  const kind = '(?:(?:new|unread|unanswered|customer) )?(?:(whats ?app|sms|text)s?)?(?: ?(?:messages?|chats?|texts?))?';
  // "Which emails are waiting for a reply?" The messages are named first, then what they still need.
  const unanswered = new RegExp("^(?:(?:do (?:we|i) have|are there|have (?:we|i) got)(?: any| some)?|is there (?:an?|any)|any|(?:which|what|how many|list|show)(?: me)?(?: all)?(?: of)?(?: the| my| our)?) (?:(?:new|unread|unanswered|customer) )*(messages?|chats?|texts?|sms|whats ?app(?: messages?| chats?)?|e-?mails?) "
    + "(?:(?:that|which|are|is|still|have|has) )*(?:waiting(?: for (?:an? |my |our )?(?:reply|answer|response))?|need(?:s|ing)? (?:an? )?(?:reply|answer|response|answering|replying to)|unanswered|(?:not|haven't|hasn't) (?:been )?(?:answered|replied to)|(?:(?:should|must) (?:i|we)|do (?:i|we) (?:need|have) to|(?:i|we) (?:need|have) to) (?:answer|reply to))$", 'i').exec(clean);
  if (unanswered) { const said = unanswered[1].toLowerCase(); return { job: 'WAITING', channel: said.startsWith('whats') ? 'WHATSAPP' : /^(?:text|sms)/.test(said) ? 'SMS' : /mail/.test(said) ? 'EMAIL' : null }; }
  const waiting = /^(?:who|which customers?|what customers?|anyone|is anyone|are any customers|how many (?:customers|people)) (?:(?:is|are|still|has|have|been) )*(?:waiting for (?:a |an |our |my )?(?:reply|answer|response)|(?:not|un)[ -]?(?:been )?(?:answered|replied to)|waiting (?:to hear )?(?:from|on) us)(?: on (whats ?app|sms))?$/i.exec(clean)
    ?? new RegExp('^(?:do (?:we|i) have|are there|is there|have (?:we|i) got|any|what|which|show|list)(?: me)?(?: any| the| my| our| a)? ' + kind + '(?: (?:waiting|unanswered|have come in|came in|need (?:a |an )?(?:reply|answer)|do (?:we|i) have|to (?:reply to|answer)))?$', 'i').exec(clean)
    ?? /^(?:new|unread|unanswered) (?:(whats ?app|sms) )?(?:messages|chats|texts)$/i.exec(clean)
    ?? /^has anyone (?:written|messaged|texted)(?: (?:to )?us)?(?: on (whats ?app|sms))?$/i.exec(clean);
  if (waiting && /messag|chat|text|sms|whats ?app|waiting|answered|replied|written/i.test(clean) && !/whats ?app$/i.test(clean.replace(/ on whats ?app$/i, ''))) { const said = (waiting[1] ?? '').toLowerCase().replace(' ', ''); return { job: 'WAITING', channel: said === 'whatsapp' ? 'WHATSAPP' : said ? 'SMS' : null }; }
  const reply = /^(?:(?:write|draft|prepare|make|suggest) (?:a |an |the |my )?(?:reply|answer|response) (?:to|for) |(?:reply|respond) to |answer )(.{2,80}?)(?:'s|s')?(?: (?:(?:last|latest|new) )?(?:message|whatsapp(?: message)?|sms|text|chat))?(?: (?:on|by|via) (?:whats ?app|sms|text))?$/i.exec(clean);
  return reply && !/^(?:the|this|that|it|them|him|her|my|our|a|an|all|everyone|me|messages?|whats ?app|sms|e-?mails?)\b/i.test(reply[1]) ? { job: 'REPLY', about: reply[1].trim() } : null;
}

type Waiting = { email: string | null; connectionId: string | null; contact: Contact; name: string; known: boolean; at: string; text: string };
/** Everybody whose last message here is theirs, newest first. Email counts from known customers only, because anyone can send one. */
export async function waitingForReply(db: SupabaseClient, tenant: Caller, now = new Date()): Promise<{ people: Waiting[]; more: boolean }> {
  const org = tenant.organizationId, SCAN = 900;
  const messages = await rows<Written>(db.from('communication_messages').select('id,connection_id,contact_id,channel,direction,message_type,text_body,occurred_at').eq('organization_id', org).in('channel', ['WHATSAPP', 'SMS', 'EMAIL'])
    .gte('occurred_at', new Date(now.getTime() - 14 * DAY).toISOString()).order('occurred_at', { ascending: false }).limit(SCAN));
  const latest = [...new Map([...messages].reverse().map(row => [row.contact_id, row])).values()].filter(row => row.direction === 'INBOUND').sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  const contacts = new Map((await readIn<Contact>(latest.map(row => row.contact_id), part => db.from('communication_contacts').select('id,channel,customer_id,display_name,verification_status').eq('organization_id', org).in('id', part) as any)).map((row): [string, Contact] => [row.id, row]));
  const ids = [...contacts.values()].flatMap(row => row.verification_status === 'VERIFIED' && row.customer_id ? [row.customer_id] : []);
  const names = new Map((may(tenant, 'customer.read') ? await readIn<{ id: string; name: string }>(ids, part => db.from('customers').select('id,name').eq('organization_id', org).in('id', part) as any) : []).map((row): [string, string] => [row.id, row.name]));
  return { more: messages.length >= SCAN, people: latest.flatMap(row => { const contact = contacts.get(row.contact_id); if (!contact || contact.verification_status === 'REJECTED' || row.channel === 'EMAIL' && contact.verification_status !== 'VERIFIED') return []; const name = contact.customer_id && contact.verification_status === 'VERIFIED' ? names.get(contact.customer_id) : undefined;
    return [{ contact, email: row.channel === 'EMAIL' ? row.id : null, connectionId: row.connection_id, name: name ?? (contact.verification_status === 'VERIFIED' ? 'A customer' : contact.display_name?.trim() || 'Someone new'), known: Boolean(name), at: row.occurred_at, text: row.text_body?.trim() ?? '' }]; }) };
}
const ABOUT: Record<Intent, string> = { DANGER: 'something that may be dangerous', PAID: 'says they have paid', OWE: 'asks what they owe', VISIT: 'asks about a visit', FAULT: 'reports a fault', PAYGO: 'asks about PAYGo', QUOTE: 'asks for a price' };
export const aboutLine = (text: string) => { const asked = askedFor(text); return asked === 'THANKS' ? 'says thank you' : asked ? asked.map(item => ABOUT[item]).join(' and ') : ''; };
const chatLink = (row: Waiting) => row.email ? '/workspace/messages/google.gmail?connection=' + row.connectionId + '&message=' + row.email : '/workspace/messages?contact=' + row.contact.id;
const replyLink = (row: Waiting) => ({ label: 'Reply to ' + row.name, to: chatLink(row) + '&reply=1' });
const ago = (at: string, now: Date) => { const hours = Math.floor((now.getTime() - Date.parse(at)) / 3_600_000); return hours < 1 ? 'less than an hour ago' : hours < 48 ? hours + (hours === 1 ? ' hour ago' : ' hours ago') : Math.floor(hours / 24) + ' days ago'; };

export async function replyReply(db: SupabaseClient, tenant: Caller, request: ReplyRequest, now = new Date()): Promise<FormReply> {
  const only = (summary: string, rationale = '', openTools: FormReply['openTools'] = []): FormReply => ({ inference: say(summary, rationale), openTools });
  if (!may(tenant, 'communication.read')) return only('Your role doesn’t include messages.', 'Ask a colleague who answers customers.');
  try {
    const [{ people, more }, tools] = await Promise.all([waitingForReply(db, tenant, now), canSeeTools(tenant) ? connectedTools(db, tenant, now).catch(() => []) : []]);
    // Silence means nothing if the tool that would have spoken is down.
    const missing = tools.filter(tool => isDown(tool) && ['WHATSAPP', 'PHONE', 'SMS', 'GMAIL'].includes(tool.key)).map(tool => downLine(tool, now));
    if (request.job === 'WAITING') {
      const mine = people.filter(row => !request.channel || row.contact.channel === request.channel), where = request.channel ? ' on ' + CHANNEL[request.channel] : '';
      // Anyone can send an email, so only known customers are counted. She says so instead of calling the inbox clear.
      const counted = request.channel === 'EMAIL' ? 'I count email from customers you have confirmed. Check your inbox for email from anyone else.' : '';
      if (!mine.length) return only(missing.length ? 'I see nobody waiting for a reply' + where + ', but I may be missing messages.' : (counted ? 'No confirmed customer is waiting for a reply' : 'Nobody is waiting for a reply') + where + '.', [...missing, counted].filter(Boolean).join('\n'), counted && tools.some(tool => tool.key === 'GMAIL' && tool.state === 'WORKING') ? [{ label: 'Open Gmail', to: '/workspace/messages/google.gmail' }] : []);
      const late = (row: Waiting) => row.contact.channel === 'WHATSAPP' && now.getTime() - Date.parse(row.at) >= DAY, soon = (row: Waiting) => row.contact.channel === 'WHATSAPP' && !late(row) && now.getTime() - Date.parse(row.at) > 18 * 3_600_000;
      return only((more ? 'At least ' : '') + mine.length + (mine.length === 1 ? ' person is' : ' people are') + ' waiting for a reply' + where + '.', [mine.slice(0, 6).map((row, index) => (index + 1) + '. ' + row.name + (row.known ? '' : ' (not linked to a customer)') + ', ' + CHANNEL[row.contact.channel] + ', ' + ago(row.at, now) + (aboutLine(row.text) ? ': ' + aboutLine(row.text) : '') + '.'
        + (late(row) ? ' WhatsApp no longer allows a reply, so call them.' : soon(row) ? ' Reply soon: WhatsApp allows it for only 24 hours.' : '')).join('\n') + (mine.length > 6 ? '\nAnd ' + (mine.length - 6) + ' more in Messages.' : ''), ...missing, counted].filter(Boolean).join('\n\n'),
        may(tenant, 'communication.send') ? mine.filter(row => !late(row)).slice(0, 3).map(replyLink) : [{ label: 'Open Messages', to: '/workspace/messages' }]);
    }
    if (!may(tenant, 'communication.send')) return only('Your role can read messages but not send them.', 'Ask a colleague who answers customers.');
    const word = (value: string) => value.toLowerCase().split(/\s+/), wanted = word(request.about), matches = people.filter(row => wanted.every(part => word(row.name).includes(part))), exact = matches.filter(row => row.name.toLowerCase() === request.about.toLowerCase());
    const mine = exact.length ? exact : matches;
    if (mine.length > 1) return only('More than one chat matches “' + request.about + '”.', mine.slice(0, 5).map((row, index) => (index + 1) + '. ' + row.name + ', ' + CHANNEL[row.contact.channel] + ', ' + ago(row.at, now)).join('\n') + '\n\nOpen the one you mean.', mine.slice(0, 3).map(row => ({ ...replyLink(row), label: 'Reply to ' + row.name + ' on ' + CHANNEL[row.contact.channel] })));
    if (!mine.length) {
      const found = await customersLike(db, tenant, request.about);
      if (found.length > 1) return whichCustomer(request.about, found);
      return found.length ? only(found[0].name + ' isn’t waiting for a reply.', ['They haven’t written since the last reply, on any channel I can see.', ...missing].join('\n\n'), [{ label: 'Open their messages', to: '/workspace/messages?customer=' + found[0].id }]) : only('I didn’t find a chat or customer called “' + request.about + '”.', ['Check the name in Messages.', ...missing].join('\n\n'));
    }
    const row = mine[0], draft = await replyDraft(db, tenant, row.contact.id, now), wrote = row.name + ' wrote on ' + CHANNEL[row.contact.channel] + ' ' + ago(row.at, now) + (row.text ? ':\n“' + row.text.slice(0, 300) + (row.text.length > 300 ? '…' : '') + '”' : '.');
    if (!draft || draft.status !== 'READY') return only(draft?.status === 'NOT_NEEDED' ? row.name + ' doesn’t need a reply.' : draft?.status === 'TOO_LATE' ? 'It’s too late to reply to ' + row.name + ' on WhatsApp.' : 'I can’t write this reply for you.', [wrote, ...(draft?.check ?? [])].join('\n\n'), [{ label: row.email ? 'Open the email' : 'Open the chat', to: chatLink(row) }]);
    // An account allowed only to read email cannot send the reply from here.
    const [mailbox] = row.email && row.connectionId ? await rows<{ configuration: unknown }>(db.from('integration_connections').select('configuration').eq('organization_id', tenant.organizationId).eq('id', row.connectionId).limit(1)) : [];
    const sends = !row.email || Boolean(mailbox && gmailSender(mailbox.configuration, tenant.organizationId));
    return only('The reply to ' + row.name + ' is written.', [wrote, 'My reply\n“' + draft.text + '”', draft.from.length ? 'I used ' + draft.from.join(' and ') + '.' : '', draft.check.length ? 'Before you send it\n' + draft.check.map(text => '- ' + text).join('\n') : '', sends ? 'Open it, change anything you like, then press send. Nothing goes out until you do.' : 'Sending email isn’t turned on here, so copy this into Gmail. I haven’t sent anything.'].filter(Boolean).join('\n\n'), [replyLink(row)]);
  } catch { return only('I couldn’t check your messages just now.', 'Ask me again in a moment.'); }
}
