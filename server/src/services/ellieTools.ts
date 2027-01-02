import type { SupabaseClient } from '@supabase/supabase-js';
import type { FormReply } from './ellieFormRequests.js';
import { rows, say } from './ellieMoneyAnswers.js';
import { googleSignInNeeded } from './googleSignIn.js';
import { googleCalendarEnabled } from './googleCalendar.js';
import { sheetsPickerEnabled } from './googleSheetsPickerProvider.js';
import { getMarketplaceProvider, listMarketplaceProviders } from './integrationMarketplaceCatalog.js';
import { ORGANIZATION_CAPABILITY_KEYS } from './organizationCapabilityRegistry.js';
import { SMS_SILENT_MINUTES, smsRouteHealth } from './smsInbound.js';
import { discoverWorkspaceCapabilityRegistry, providerAuthorizationMissing } from './workspaceCapabilityDiscovery.js';

/**
 * Every connected tool as it is now: working, stopped, quiet or never finished, since when, which work areas it feeds,
 * what is missing while it is down, and what Ellie can do with it. Only a tool Enerlectra checks on a timetable can be
 * quiet. Nobody writing on WhatsApp is a calm day, not a fault.
 */
type Caller = { organizationId: string; actorId: string; permissions: readonly string[]; operatingContext: { capabilities: readonly string[] } };
export type ToolState = 'WORKING' | 'SIGN_IN' | 'STOPPED' | 'QUIET' | 'NOT_FINISHED' | 'OFF';
export type ConnectedTool = { key: string; name: string; state: ToolState; since: string | null; connectedAt: string | null; testOnly: boolean; worksWith: string[]; feeds: readonly string[] };
type Kind = {
  name: string; provider: string;
  /** One sign-in can hold several tools. This is the permission that makes this one of them. */
  scope?: RegExp;
  /** Still being let in one business at a time. */
  enabled?: (organizationId: string) => boolean;
  /** How people say its name. */
  said: RegExp;
  /** Work areas whose picture is incomplete without it. */
  feeds: readonly string[];
  /** Longest it goes between checks. Without one, silence says nothing. */
  quietAfter?: number;
  missing: string; uses: (tenant: Caller) => string[]; open?: { label: string; to: string };
};

const HOUR = 3_600_000;
const may = (tenant: Caller, ...needed: string[]) => needed.every(permission => tenant.permissions.includes(permission));
const on = (tenant: Caller, area: string) => tenant.operatingContext.capabilities.includes(area);
const messages = (what: string, chat: boolean) => (tenant: Caller) => !may(tenant, 'communication.read') ? ['Your role doesn’t include messages, so I can’t show you what is in it.'] : [
  'I read ' + what + ' and link them to the customer they came from.',
  'I notice who is waiting for a reply. Ask me “Who is waiting for a reply?”',
  may(tenant, 'communication.send') ? 'I write the reply from that customer’s jobs, payments and equipment. You read it and press send.' : 'Your role can’t send messages, so a colleague has to reply.',
  ...(chat && may(tenant, 'communication.send', 'payments.manage') && on(tenant, 'COLLECTIONS') ? ['I prepare payment reminders. Ask me “Remind Mary to pay”.'] : [])];
const equipment = (name: string, provider: string, said: RegExp): Kind => ({ name, provider, said, feeds: ['MONITORING', 'MAINTENANCE', 'CUSTOMER_SUPPORT', 'WARRANTY'], quietAfter: 12 * HOUR,
  missing: 'new faults on that equipment may not show here', uses: () => ['I use the faults it reports: which customer is affected, whether the unit is under warranty, and what should happen next.', 'I never switch or change the equipment. A fault that clears there is not proof of a repair.'] });
const payments = (name: string, provider: string, said: RegExp): Kind => ({ name, provider, said, feeds: ['COLLECTIONS', 'SALES', 'PAYMENT_RECONCILIATION', 'PAYGO'], missing: 'payments made through it may not show here yet',
  uses: () => ['I use the payments it confirms when you ask who has paid, who owes, or what is ready to hand over.', 'I never send, refund or approve money.'] });
const MAIL = ['CUSTOMER_SUPPORT', 'CUSTOMER_MANAGEMENT', 'SALES'], PLANS = ['FIELD_SERVICE', 'INSTALLATION', 'MAINTENANCE'];
const microsoft = (key: string) => () => ['I can tell you whether it is connected and working.', 'I don’t read or change your ' + key + ' yet. Open it from Home and work in it there.'];

/** Every tool Enerlectra can connect. Adding one here is what makes Ellie aware of it everywhere. */
export const TOOLS: Readonly<Record<string, Kind>> = {
  // Read every few minutes, so hours without one is a stop, not a slow moment.
  GMAIL: { name: 'Gmail', provider: 'GOOGLE_WORKSPACE', scope: /\/auth\/gmail\./, said: /^(?:gmail|(?:google )?e-?mails?|google mail)$/, feeds: MAIL, quietAfter: 2 * HOUR, missing: 'email sent since then isn’t here', uses: messages('emails', false), open: { label: 'Open Gmail', to: '/workspace/messages/google.gmail' } },
  CALENDAR: { name: 'Google Calendar', provider: 'GOOGLE_WORKSPACE', scope: /\/auth\/calendar/, enabled: org => googleCalendarEnabled(org), said: /^(?:google )?calendar$/, feeds: PLANS, missing: 'I can’t see what is planned there. Check for clashes yourself', open: { label: 'Open Google Calendar', to: '/workspace/tools/google.calendar' },
    uses: tenant => may(tenant, 'work.assign') ? ['I read what is planned and point out clashes with visits and jobs.', 'I don’t add or move anything in it. You do that in the calendar.'] : ['The calendar is for whoever plans the work, so I can’t show it to you.'] },
  SHEETS: { name: 'Google Sheets', provider: 'GOOGLE_WORKSPACE', scope: /\/auth\/(?:spreadsheets|drive\.file)/, enabled: org => sheetsPickerEnabled(org), said: /^(?:google )?(?:spread)?sheets?$/, feeds: [], missing: 'I can’t read the spreadsheets', open: { label: 'Open Google Sheets', to: '/workspace/tools/google.sheets' },
    uses: () => ['I read a spreadsheet you have chosen and answer from it, including totals.', 'I don’t change it. You can edit it in Google Sheets here. Stock is kept in Stock, so there is one count, not two.'] },
  DRIVE: { name: 'Google Drive', provider: 'GOOGLE_WORKSPACE', scope: /\/auth\/drive(?:\.readonly)?$/, said: /^(?:google )?drive$/, feeds: [], missing: 'I can’t see its files', uses: () => ['I can see the names of the files you have shared.', 'I don’t change them.'] },
  OUTLOOK: { name: 'Outlook', provider: 'MICROSOFT_365', scope: /mail\.read/i, said: /^(?:outlook|microsoft(?: 365)?)$/, feeds: MAIL, missing: 'its email can’t be opened here', uses: microsoft('Outlook email') },
  EXCEL: { name: 'Excel', provider: 'MICROSOFT_365', scope: /files\.readwrite/i, said: /^(?:microsoft )?excel$/, feeds: [], missing: 'its workbooks can’t be opened here', uses: microsoft('Excel files') },
  ONEDRIVE: { name: 'OneDrive', provider: 'MICROSOFT_365', scope: /files\.read/i, said: /^one ?drive$/, feeds: [], missing: 'its files can’t be opened here', uses: microsoft('OneDrive files') },
  MS_CALENDAR: { name: 'Microsoft Calendar', provider: 'MICROSOFT_365', scope: /calendars\./i, said: /^(?:microsoft|outlook) calendar$/, feeds: PLANS, missing: 'it can’t be opened here. Check for clashes yourself', uses: microsoft('Microsoft Calendar') },
  WHATSAPP: { name: 'WhatsApp', provider: 'WHATSAPP_BUSINESS', said: /^whats ?app(?: business)?$/, feeds: [...MAIL, 'COLLECTIONS'], missing: 'new WhatsApp messages may not be here', uses: messages('WhatsApp messages', true), open: { label: 'Open Messages', to: '/workspace/messages' } },
  // It reports in on its own timetable, which smsRouteHealth knows.
  PHONE: { name: 'Business phone (SMS)', provider: 'PHONE_SMS_GATEWAY', said: /^(?:sms|texts?|text messages?|business phone|phone sms)$/, feeds: [...MAIL, 'COLLECTIONS'], missing: 'new texts may not be here', uses: messages('texts', true), open: { label: 'Open Messages', to: '/workspace/messages' } },
  SMS: { name: 'Africa\'s Talking SMS', provider: 'AFRICAS_TALKING_SMS', said: /^(?:africa'?s talking(?: sms)?|sms|texts?)$/, feeds: [...MAIL, 'COLLECTIONS'], missing: 'texts may not go out or come in', uses: messages('texts', true), open: { label: 'Open Messages', to: '/workspace/messages' } },
  PAWAPAY: payments('pawaPay', 'PAWAPAY_MOBILE_MONEY', /^(?:pawa ?pay|mobile money)$/),
  LENCO: payments('Lenco', 'LENCO_MOBILE_MONEY', /^(?:lenco|mobile money)$/),
  FLUTTERWAVE: payments('Flutterwave', 'FLUTTERWAVE', /^flutterwave$/),
  VICTRON: equipment('Victron', 'VICTRON_VRM', /^victron(?: vrm)?$/), DEYE: equipment('Deye', 'DEYE_CLOUD', /^deye(?: ?cloud)?$/), SOLARMAN: equipment('SOLARMAN', 'SOLARMAN', /^solarman$/), GROWATT: equipment('Growatt', 'GROWATT', /^growatt$/),
  PAYGOPS: { name: 'PaygOps', provider: 'PAYGOPS', said: /^payg ?ops$/, feeds: ['PAYGO', 'COLLECTIONS'], missing: 'its payments and account changes may not show here', uses: () => ['I use the PAYGo payments and balances it reports.', 'I never make an unlock code or switch a device off.'] },
  ODOO: { name: 'Odoo', provider: 'ODOO', said: /^odoo$/, feeds: ['SALES', 'PAYMENT_RECONCILIATION'], missing: 'its invoices and payments may not show here', uses: () => ['I compare its invoices and payments with the records here.', 'I don’t change its books.'] },
  OPENSOLAR: { name: 'OpenSolar', provider: 'OPENSOLAR', said: /^open ?solar$/, feeds: ['INSTALLATION', 'COMMISSIONING'], missing: 'new designs may not be here', uses: () => ['I use its design as a reference for the installation.', 'A design is not proof of what was installed.'] },
};
const ASKED_FOR = /^(?:quick ?books|xero|sage|zoho(?: books)?|angaza|digitax|smart ?invoice|izwe ?pay|stripe|slack|teams|telegram|facebook|instagram|shopify|huawei|fusion ?solar|sma|sungrow|goodwe)$/;
const time = (value: unknown) => { const at = typeof value === 'string' ? Date.parse(value) : NaN; return Number.isFinite(at) ? at : null; };
const when = (value: string, now: Date) => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lusaka', ...(now.getTime() - Date.parse(value) > 300 * 24 * HOUR ? { year: 'numeric' } : {}) }).replace(',', ' at');

export const canSeeTools = (tenant: Caller) => ['organization.read', 'communication.read'].some(permission => tenant.permissions.includes(permission));
export async function connectedTools(db: SupabaseClient, tenant: Caller, now = new Date()): Promise<ConnectedTool[]> {
  if (!canSeeTools(tenant)) return [];
  const areas = discoverWorkspaceCapabilityRegistry(ORGANIZATION_CAPABILITY_KEYS, [], tenant.permissions).nativeCapabilities.filter(item => on(tenant, item.key));
  const [connections, apps] = await Promise.all([
    rows<any>(db.from('integration_connections').select('id,organization_id,provider_key,connector_key,display_name,status,sync_status,last_sync_at,last_event_at,last_error_code,credential_ciphertext,configuration,created_at,updated_at').eq('organization_id', tenant.organizationId).limit(200)),
    // Apps a business added itself, by address. Who may see those is the owner’s choice.
    may(tenant, 'organization.read') ? rows<any>(db.from('connected_apps').select('id,name,status,last_error,last_checked_at,created_at,updated_at').eq('organization_id', tenant.organizationId).limit(100)) : []]);
  const found = connections.flatMap((row): ConnectedTool[] => {
    const config = row.configuration && typeof row.configuration === 'object' ? row.configuration : {}, provider = getMarketplaceProvider(row.provider_key, tenant.organizationId);
    const scopes: string[] = Array.isArray(config.granted_provider_scopes) ? config.granted_provider_scopes.map(String) : [];
    const kinds = Object.entries(TOOLS).filter(([, kind]) => kind.provider === row.provider_key), parts = kinds.filter(([, kind]) => !kind.scope || scopes.some(scope => kind.scope!.test(scope) && (!scope.endsWith('/drive.file') || kind.enabled?.(tenant.organizationId))));
    const read = (kind: Kind | null): { state: ToolState; since: string | null } => {
      // A tool that is checked stopped at its last good check. For one that waits to be told, all that is known is when it was marked.
      const stopped = row.last_sync_at ?? row.updated_at ?? null;
      if (!['ACTIVE', 'CONNECTED'].includes(row.status)) return { state: 'OFF', since: config.disconnected_at ?? row.updated_at ?? null };
      if (googleSignInNeeded(row)) return { state: 'SIGN_IN', since: stopped };
      if (providerAuthorizationMissing(row) || ['PENDING', 'PENDING_AUTH'].includes(row.sync_status)) return { state: 'NOT_FINISHED', since: null };
      if (!['HEALTHY', 'CONNECTED', 'SYNCING'].includes(row.sync_status)) return { state: 'STOPPED', since: stopped };
      const sms = smsRouteHealth(row, now), last = time(row.last_sync_at);
      if (sms.state === 'SILENT') return { state: 'QUIET', since: sms.since };
      return kind?.quietAfter && last !== null && now.getTime() - last > kind.quietAfter ? { state: 'QUIET', since: row.last_sync_at } : { state: 'WORKING', since: null };
    };
    const base = { connectedAt: config.authorized_at ?? null, testOnly: /^(?:sandbox|test)$/i.test(String(config.environment ?? '')) };
    const worksWith = (feeds: readonly string[]) => areas.filter(item => feeds.includes(item.key) || provider?.workAreas.some(work => work.key === item.key)).map(item => item.label);
    if (!parts.length) return [{ key: 'OTHER', name: provider?.name ?? String(row.display_name ?? 'A connected tool'), feeds: [], worksWith: worksWith([]), ...base, ...read(null) }];
    return parts.map(([key, kind]) => ({ key, name: kind.name, feeds: kind.feeds, worksWith: worksWith(kind.feeds), ...base, ...read(kind) }));
  });
  for (const app of apps) found.push({ key: 'APP', name: app.name, feeds: [], worksWith: [], connectedAt: app.created_at ?? null, testOnly: false, ...(app.status !== 'ACTIVE' ? { state: 'OFF' as const, since: app.updated_at ?? null } : app.last_error ? { state: 'STOPPED' as const, since: app.last_checked_at ?? app.updated_at ?? null } : { state: 'WORKING' as const, since: null }) });
  // A second try that worked makes the abandoned one, and the one that was turned off, old news.
  const over = (tool: ConnectedTool) => ['NOT_FINISHED', 'OFF'].includes(tool.state);
  return found.filter((tool, index) => !over(tool) || !found.some(other => other.name === tool.name && !over(other)) && found.findIndex(other => other.name === tool.name && other.state === tool.state) === index);
}

export const isDown = (tool: ConnectedTool) => ['SIGN_IN', 'STOPPED', 'QUIET'].includes(tool.state);
const kindOf = (tool: ConnectedTool): Kind | undefined => TOOLS[tool.key];
/** What stopped, since when, and what that leaves out. */
export const downLine = (tool: ConnectedTool, now = new Date()) => tool.name + (tool.state === 'SIGN_IN' ? ' needs someone to sign in again' : tool.state === 'QUIET' ? ' has gone quiet' : ' has stopped working')
  + (tool.since ? ', since ' + when(tool.since, now) : '') + ', so ' + (kindOf(tool)?.missing ?? 'anything new from it isn’t here') + '.';
/** The tools whose silence leaves a hole in an answer about these work areas. */
export const gapsIn = (tools: readonly ConnectedTool[], areas: readonly string[] | 'ALL', now = new Date()) => tools.filter(tool => isDown(tool) && tool.feeds.some(area => areas === 'ALL' || areas.includes(area))).map(tool => downLine(tool, now));
const canFix = (tenant: Caller) => tenant.permissions.includes('organization.manage');
export const fixLine = (tenant: Caller, tool: ConnectedTool) => (canFix(tenant) ? '' : 'Ask the business owner to ')
  + (tool.state === 'QUIET' && tool.key === 'PHONE' ? (canFix(tenant) ? 'Check' : 'check') + ' that the business phone is on and has internet. It should report every ' + SMS_SILENT_MINUTES / 3 + ' minutes.'
    : (canFix(tenant) ? 'Reconnect' : 'reconnect') + ' ' + (TOOLS[tool.key]?.provider === 'GOOGLE_WORKSPACE' ? 'Google' : tool.name) + ' in Settings.');
export const settingsLink = (tenant: Caller) => canFix(tenant) ? [{ label: 'Open Settings', to: '/workspace/settings/connections' }] : [];

/** What she does with a tool. Each line is something built, and the last one says where a person takes over. */
export const usesOf = (tenant: Caller, tool: ConnectedTool) => kindOf(tool)?.uses(tenant) ?? (tool.key === 'APP' ? ['I can look things up in it with the functions the owner switched on.', 'I never use the ones that change something.']
  : ['I can tell you whether it is connected and working' + (tool.worksWith.length ? ', and I use the records it brings into ' + tool.worksWith.join(', ') : '') + '.', 'I don’t change anything in it.']);

export type ToolRequest = { job: 'STATUS' | 'USE'; about: string } | { job: 'DOWN' } | { job: 'USES' };

export function toolRequest(message: string): ToolRequest | null {
  const clean = message.trim().replace(/[’]/g, '\'').replace(/\s+/g, ' ').replace(/[?!.\s]+$/, '')
    .replace(/^(?:(?:hi|hello|hey)[,.!]? )?(?:ellie[,:]? )?(?:please )?(?:(?:can|could) you (?:tell|show) me )?/i, '').replace(/,? please$/i, '');
  if (clean.length > 140) return null;
  const tool = '(?:my |our |the )?([a-z0-9][a-z0-9 \'-]{1,30}?)';
  const named = (job: 'STATUS' | 'USE', value: string): ToolRequest | null => { const about = value.trim(), plain = about.toLowerCase(); return Object.values(TOOLS).some(kind => kind.said.test(plain)) || ASKED_FOR.test(plain) ? { job, about } : null; };
  const things = '(?:tools?|apps?|connections?|integrations?)';
  if (new RegExp('^(?:which|what|are any|is any|do any|have any|has any)(?: of)?(?: my| our| the)?(?: connected)? ' + things + ' (?:(?:are|is|have|has|need|needs|that|which) )*(?:stopped|broken|down|off|offline|quiet|disconnected|not working|failing|failed|gone quiet|attention|fixing|reconnecting)(?: working)?$', 'i').test(clean)
    || new RegExp('^(?:are|is) (?:all )?(?:my |our |the )?(?:connected )?' + things + ' (?:all )?(?:working|ok|okay|fine|healthy|connected)$', 'i').test(clean)) return { job: 'DOWN' };
  if (new RegExp('^(?:what|how) (?:can|do|could) you (?:do with|use) (?:my |our |the |each |these |all )*(?:connected )?' + things + '$', 'i').test(clean)) return { job: 'USES' };
  const use = new RegExp('^(?:what|how) (?:can|do|could) you (?:do (?:with|in|on)|use) ' + tool + '$', 'i').exec(clean) ?? new RegExp('^(?:can|could|do) you (?:use|work with|work in|access|read|open|edit|change|update|write (?:to|in)|reply (?:on|by|to|in)|send|answer) ' + tool + '(?: messages?)?$', 'i').exec(clean);
  if (use) return named('USE', use[1]);
  const status = new RegExp('^(?:is|are|has|have) ' + tool + ' (?:still |currently |now )?(?:connected|working|on|active|online|syncing|ok|okay|up|running|stopped(?: working)?|down|broken|off|disconnected|gone quiet|quiet)(?: now| today| here)?$', 'i').exec(clean)
    ?? new RegExp('^(?:why (?:is|has|isn\'t|is not) ' + tool + ' (?:not |stopped )?(?:working|connected|syncing)|when did ' + tool + ' (?:last )?(?:sync|update|connect|stop)(?: working)?(?: last)?)$', 'i').exec(clean);
  return status ? named('STATUS', status[1] ?? status[2]) : null;
}

const only = (summary: string, rationale = '', openTools: FormReply['openTools'] = []): FormReply => ({ inference: say(summary, rationale), openTools });
export async function toolReply(db: SupabaseClient, tenant: Caller, request: ToolRequest, now = new Date()): Promise<FormReply> {
  if (!canSeeTools(tenant)) return only('Your role doesn’t include connected tools.', 'The business owner can tell you which ones are connected.');
  try {
    const tools = await connectedTools(db, tenant, now), down = tools.filter(isDown), ready = tools.filter(tool => tool.state === 'WORKING');
    if (request.job === 'DOWN') return down.length
      ? only(down.length === 1 ? down[0].name + ' needs attention.' : down.length + ' tools need attention.', down.map(tool => '- ' + downLine(tool, now) + ' ' + fixLine(tenant, tool)).join('\n') + (ready.length ? '\n\nWorking: ' + ready.map(tool => tool.name).join(', ') + '.' : ''), settingsLink(tenant))
      : only(ready.length ? 'Every connected tool is working.' : 'No tools are connected yet.', ready.length ? ready.map(tool => '- ' + tool.name + (tool.testOnly ? ' (test money only)' : '')).join('\n') : 'The owner can connect one in Settings.', ready.length ? [] : settingsLink(tenant));
    if (request.job === 'USES') return ready.length || down.length
      ? only('This is how I work with your tools.', [...ready, ...down].map(tool => tool.name + (isDown(tool) ? ' (not working now)' : '') + '\n' + usesOf(tenant, tool).map(text => '- ' + text).join('\n')).join('\n\n'))
      : only('No tools are connected yet.', 'When one is, I’ll use it in my answers.', settingsLink(tenant));
    const plain = request.about.toLowerCase(), kinds = Object.entries(TOOLS).filter(([, kind]) => kind.said.test(plain)), mine = tools.filter(tool => kinds.some(([key]) => key === tool.key) || tool.name.toLowerCase() === plain);
    const tool = mine.find(isDown) ?? mine.find(item => item.state === 'WORKING') ?? mine[0], said = tool?.name ?? kinds[0]?.[1].name ?? request.about.replace(/^./, letter => letter.toUpperCase());
    const offered = kinds.filter(([, kind]) => (kind.enabled?.(tenant.organizationId) ?? true) && listMarketplaceProviders(tenant.organizationId).some(provider => provider.providerKey === kind.provider && provider.availability !== 'COMING_SOON'));
    if (!tool && !offered.length) return only('Enerlectra can’t connect to ' + said + ' yet.', ready.length ? 'These are connected now: ' + ready.map(item => item.name).join(', ') + '.' : '');
    if (!tool || tool.state === 'OFF') return only(said + ' isn’t connected.', (tool?.since ? 'It was disconnected on ' + when(tool.since, now) + '. ' : '') + (canFix(tenant) ? 'You can connect it in Settings.' : 'The owner can connect it in Settings.'), settingsLink(tenant));
    if (tool.state === 'NOT_FINISHED') return only(tool.name + ' was started but isn’t connected yet.', canFix(tenant) ? 'Finish it in Settings.' : 'The owner can finish it in Settings.', settingsLink(tenant));
    const uses = 'What I do with it\n' + usesOf(tenant, tool).map(text => '- ' + text).join('\n');
    if (isDown(tool)) return only(downLine(tool, now), fixLine(tenant, tool) + '\n\n' + uses, settingsLink(tenant));
    return only(tool.name + ' is connected and working.' + (tool.testOnly ? ' It is in test mode, so no real money moves.' : ''), uses, kindOf(tool)?.open ? [kindOf(tool)!.open!] : []);
  } catch { return only('I couldn’t check your tools just now.', 'Ask me again in a moment.'); }
}

/** An answer about these work areas, with what it may be missing said beside it. The answer itself never changes. */
export async function withGaps<T extends FormReply | null>(db: SupabaseClient, tenant: Caller, reply: T, areas: readonly string[] | 'ALL', now = new Date()): Promise<T> {
  if (!reply || !canSeeTools(tenant)) return reply;
  const gaps = await connectedTools(db, tenant, now).then(tools => gapsIn(tools, areas, now).filter(text => !reply.inference.rationale.includes(text))).catch(() => []);
  return gaps.length ? { ...reply, inference: { ...reply.inference, rationale: [reply.inference.rationale, 'This may be incomplete\n' + gaps.map(text => '- ' + text).join('\n')].filter(Boolean).join('\n\n') } } : reply;
}
