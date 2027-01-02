import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createEllieRouter } from '../server/src/routes/ellie.ts';
import { columnTotals, filesInQuestion, loadEllieToolContext } from '../server/src/services/ellieToolContext.ts';
import { calendarEventId, GOOGLE_CALENDAR_SCOPE } from '../server/src/services/googleCalendar.ts';
import { encryptConnectorCredentials } from '../server/src/services/integrationCredentialVault.ts';
import { SHEETS_PICKER_SCOPE } from '../server/src/services/googleSheetsPickerProvider.ts';

// Made-up business, people and files. Google and the AI provider are stand-ins; nothing leaves this test.
const id = n => 'dddddddd-0000-4000-8000-' + String(n).padStart(12, '0');
const [ORG, OTHER, ACTOR, CONNECTION, VISIT, SITE, CUSTOMER, CONTACT, THREAD] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const NOW = new Date('2027-01-11T07:00:00Z'), CLIENT = '1234567890-isolated.apps.googleusercontent.com', FILE = 'sample_sheet_1234', LIST = 'sample_sheet_5678';
class Q {
  constructor(rows, table, log) { this.rows = rows; this.f = []; this.table = table; this.log = log; }
  select() { return this; } order(c, o) { this.o = [c, o?.ascending !== false]; return this; } limit(n) { this.n = n; return this; } textSearch() { return this; }
  eq(c, v) { this.f.push(r => !(c in r) || r[c] === v); return this; } neq() { return this; } is() { return this; } lte() { return this; } gt() { return this; }
  in(c, v) { this.f.push(r => v.includes(r[c])); return this; } gte(c, v) { this.f.push(r => r[c] >= v); return this; } lt(c, v) { this.f.push(r => r[c] < v); return this; }
  not(c, _op, v) { this.f.push(r => !String(v).includes(r[c])); return this; } contains() { return this; }
  or(text) { const parts = [...text.matchAll(/([a-z_]+)\.ilike\."%([^%"]+)%"/g)]; if (parts.length) this.f.push(r => parts.some(([, c, v]) => String(r[c] ?? '').toLowerCase().includes(v))); return this; }
  insert(v) { this.log.push([this.table, v]); this.rows.push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...v }); this.f.push(r => r === this.rows.at(-1)); return this; } update(v) { this.v = v; return this; }
  run() { let hits = this.rows.filter(r => this.f.every(f => f(r))); if (this.v) hits.forEach(r => Object.assign(r, this.v)); if (this.o) hits = hits.slice().sort((a, b) => String(a[this.o[0]]).localeCompare(String(b[this.o[0]])) * (this.o[1] ? 1 : -1)); return { data: hits.slice(0, this.n ?? 1000).map(r => ({ ...r })), error: null, count: hits.length }; }
  maybeSingle() { const all = this.run(); return Promise.resolve({ ...all, data: all.data[0] ?? null }); } single() { return this.maybeSingle(); }
  then(r, j) { return Promise.resolve(this.run()).then(r, j); }
}
const OWNER = ['organization.read', 'work.assign', 'work.read', 'site.read', 'customer.read', 'communication.read', 'recommendation.generate', 'recommendation.read'];
const tenant = (permissions = OWNER) => ({ organizationId: ORG, actorId: ACTOR, permissions, operatingContext: { capabilities: ['FIELD_SERVICE'] } });
function setUp(t, { calendarStatus = 200, sheetStatus = 200 } = {}) {
  const env = { BYOC_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64'), PLATFORM_GOOGLE_CALENDAR_ENABLED: 'true', GOOGLE_SHEETS_PICKER_CLIENT_ID: CLIENT, GOOGLE_SHEETS_PICKER_CLIENT_SECRET: 'unit-fixture',
    GOOGLE_SHEETS_PICKER_REDIRECT_URI: 'https://enerlectra.test/api/integrations/connections/oauth/google-sheets-picker/callback', GOOGLE_SHEETS_PICKER_PUBLIC_KEY: 'AIza' + 'A'.repeat(32), GOOGLE_SHEETS_PICKER_PROJECT_NUMBER: '1234567890', PLATFORM_GOOGLE_SHEETS_PICKER_ENABLED: 'true' };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]])); Object.assign(process.env, env);
  t.after(() => { for (const key in prior) prior[key] === undefined ? delete process.env[key] : process.env[key] = prior[key]; });
  const outside = [], json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(String(input)); outside.push((init.method ?? 'GET') + ' ' + url.hostname + url.pathname);
    if (url.pathname.startsWith('/calendar/')) return json(calendarStatus === 200 ? { items: [
      { id: 'supplier1', summary: 'Supplier call', start: { dateTime: '2027-01-12T12:00:00Z' }, end: { dateTime: '2027-01-12T13:00:00Z' }, location: 'Office' },
      { id: 'private1', summary: 'Doctor', visibility: 'private', start: { dateTime: '2027-01-13T12:00:00Z' }, end: { dateTime: '2027-01-13T13:00:00Z' } },
      { id: calendarEventId('job', VISIT), summary: 'Site visit: Check inverter', start: { dateTime: '2027-01-12T08:00:00Z' }, end: { dateTime: '2027-01-12T10:00:00Z' } }] } : {}, calendarStatus);
    if (url.hostname === 'oauth2.googleapis.com') return json({ scope: SHEETS_PICKER_SCOPE, token_type: 'Bearer', access_token: 'fixture-token' }, sheetStatus);
    if (url.pathname.startsWith('/drive/')) return json({ id: url.pathname.split('/').at(-1), trashed: false, isAppAuthorized: true, mimeType: 'application/vnd.google-apps.spreadsheet' });
    const file = url.pathname.split('/')[3].split(':')[0];
    if ((init.method ?? 'GET') === 'GET') return json({ spreadsheetId: file, properties: { title: 'Customer payments' }, sheets: [{ properties: { sheetId: 5, title: 'January', sheetType: 'GRID', gridProperties: { rowCount: 50, columnCount: 4 } } }, { properties: { sheetId: 6, title: 'December', sheetType: 'GRID', gridProperties: { rowCount: 50, columnCount: 4 } } }] });
    const ask = JSON.parse(init.body); assert.ok(url.pathname.endsWith(':batchGetByDataFilter'), 'Ellie only reads');
    return json({ spreadsheetId: file, valueRanges: [{ dataFilters: ask.dataFilters, valueRange: { values: ask.dataFilters[0].gridRange.sheetId === 5
      ? [['Customer', 'Owed (K)', 'Phone'], ['Mrs Banda', 'K 1,200.50', '0971234567'], ['Mr Zulu', '300', '0970000000'], ['Total', '1,500.50', '']] : [['Customer', 'Owed (K)'], ['Old', '5'], ['Older', '6']] } }] });
  });
  const google = { id: CONNECTION, organization_id: ORG, provider_key: 'GOOGLE_WORKSPACE', status: 'ACTIVE', sync_status: 'NOT_YET', access_scopes: { read: true }, configuration: { provider_identity: { subject: 's1' }, granted_provider_scopes: [GOOGLE_CALENDAR_SCOPE] },
    credential_ciphertext: encryptConnectorCredentials({ access_token: 'token', expires_at: Date.now() + 3600000 }) };
  const message = (mid, extra) => ({ id: id(mid), organization_id: ORG, connection_id: CONNECTION, contact_id: CONTACT, channel: 'EMAIL', direction: 'INBOUND', provider_message_id: 'p' + mid, message_type: 'email', text_body: 'The inverter shows E07', content: { subject: 'Fault code' }, delivery_status: 'RECEIVED', occurred_at: '2026-06-02T08:00:00Z', provenance: {}, ...extra });
  const rows = {
    actors: [{ id: ACTOR, auth_user_id: 'u1', status: 'ACTIVE' }], memberships: [{ id: 'm1', organization_id: ORG, status: 'ACTIVE', actor_id: ACTOR }], organizations: [{ id: ORG, status: 'ACTIVE' }],
    membership_roles: [{ membership_id: 'm1', role_id: 'r1', roles: { key: 'OWNER' } }], role_permissions: OWNER.map(key => ({ role_id: 'r1', permissions: { key } })), organization_capabilities: [{ organization_id: ORG, capability_key: 'FIELD_SERVICE', status: 'ENABLED', configuration: {} }],
    integration_connections: [google], google_sheets_picker_files: [{ organization_id: ORG, connection_id: CONNECTION, google_subject: 's1', file_id: FILE, title: 'Customer payments', opened_at: '2' }, { organization_id: ORG, connection_id: CONNECTION, google_subject: 's1', file_id: LIST, title: 'Stock list', opened_at: '1' },
      { organization_id: OTHER, connection_id: CONNECTION, google_subject: 's1', file_id: 'x', title: 'Another company', opened_at: '9' }],
    google_sheets_picker_grants: [{ organization_id: ORG, connection_id: CONNECTION, google_subject: 's1', revision: 'v1', sealed_grant: encryptConnectorCredentials({ type: 'google-sheets-picker-v1', clientId: CLIENT, binding: { org: ORG, connection: CONNECTION, subject: 's1', version: 'v1' }, refreshToken: 'fixture-refresh' }) }],
    field_service_orders: [{ id: VISIT, organization_id: ORG, title: 'Check inverter', status: 'OPEN', site_id: SITE, assigned_to: null, scheduled_start: '2027-01-12T08:00:00+00:00', scheduled_end: '2027-01-12T10:00:00+00:00' }],
    sites: [{ id: SITE, organization_id: ORG, name: 'Kabwe shop', address: 'Plot 4' }], customers: [{ id: CUSTOMER, organization_id: ORG, name: 'Mrs Banda' }],
    communication_contacts: [{ id: CONTACT, organization_id: ORG, channel: 'EMAIL', customer_id: CUSTOMER, display_name: 'J. B.', external_contact_id: 'jb@example.test', verification_status: 'VERIFIED' }, { id: id(30), organization_id: OTHER, display_name: 'Banda of another company', verification_status: 'UNMATCHED' }],
    communication_messages: [message(20), message(21, { organization_id: OTHER, contact_id: id(30), text_body: 'Another company' })],
    ellie_conversations: [{ id: THREAD, organization_id: ORG, actor_id: ACTOR, status: 'ACTIVE' }], ellie_conversation_messages: [],
  };
  const log = [];
  const db = { rows, log, auth: { getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }) }, rpc: async () => ({ data: [], error: null }), from: table => new Q(rows[table] ??= [], table, log) };
  return { db, outside };
}
const paths = result => result.openTools.map(tool => tool.to);

test('a question about the day reads the calendar and the planned jobs together, once each', async t => {
  const { db, outside } = setUp(t), result = await loadEllieToolContext(db, tenant(), 'Am I free on Tuesday?', '', NOW), calendar = result.workspaceTools.googleCalendar;
  assert.deepEqual(calendar.events.map(event => [event.title, event.when]), [['Supplier call', 'Tuesday, 12 January 2027, 14:00 to 15:00'], ['Busy', 'Wednesday, 13 January 2027, 14:00 to 15:00']]);
  assert.deepEqual(calendar.plannedJobs, [{ title: 'Check inverter', type: 'Site visit', when: 'Tuesday, 12 January 2027, 10:00 to 12:00', site: 'Kabwe shop', status: 'OPEN' }]);
  assert.match(result.workspaceTools.today, /Monday.*11 January 2027.*09:00/);
  assert.deepEqual(paths(result), ['/workspace/tools/google.calendar']); assert.equal(outside.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /Doctor|token|supplier1/);
});

test('each tool keeps its own access rule, and is left alone when the question isn’t about it', async t => {
  const { db, outside } = setUp(t);
  const technician = await loadEllieToolContext(db, tenant(['site.read', 'work.execute']), 'What is on the calendar, in the payments sheet and in the email from Mrs Banda?', '', NOW);
  assert.deepEqual(Object.keys(technician.workspaceTools), ['rule', 'today', 'customerMoney']);
  assert.deepEqual(technician.workspaceTools.customerMoney, { status: 'NOT_CHECKED', reason: 'This person cannot open invoices here.' }, 'no figure is shown or guessed'); assert.deepEqual(technician.openTools, []);
  const other = await loadEllieToolContext(db, tenant(), 'Which inverter brand fails most?', '', NOW);
  assert.deepEqual(other.openTools, []); assert.equal(outside.length, 0, 'Google is not contacted');
});

test('a spreadsheet question opens the right file and tab, with sums worked out by us', async t => {
  const { db } = setUp(t), read = async (question, previous) => (await loadEllieToolContext(db, tenant(), question, previous, NOW)).workspaceTools.googleSheets;
  const sheet = await read('How much is owed in the customer payments spreadsheet?');
  assert.deepEqual([sheet.opened.name, sheet.opened.tab, sheet.opened.columns, sheet.opened.rowsRead], ['Customer payments', 'January', 'Customer | Owed (K) | Phone', 3]);
  assert.deepEqual(sheet.opened.columnTotals, [{ column: 'Owed (K)', total: 1500.5, rows: 2 }], 'The Total row is not counted twice and phone numbers are not added up');
  assert.equal((await read('Show December in the customer payments sheet')).opened.tab, 'December');
  assert.equal((await read('Who owes the most?', 'What is in customer payments?')).opened.name, 'Customer payments', 'A follow-up is about the same file');
  const unclear = await read('What is in my spreadsheets?');
  assert.deepEqual([unclear.spreadsheets, unclear.opened], [['Customer payments', 'Stock list'], undefined], 'Asks which one, and never lists another company’s');
});

test('choosing the file and adding up', () => {
  const files = [{ title: 'Customers' }, { title: 'Stock list 2026' }, { title: 'Stock list 2027' }], pick = question => filesInQuestion(question, files).map(file => file.title);
  assert.deepEqual(pick('How many customers do we have?'), [], 'An ordinary question is not about a file called Customers');
  assert.deepEqual(pick('How many customers are in the customers sheet?'), ['Customers']);
  assert.deepEqual(pick('What is in stock list 2027?'), ['Stock list 2027']);
  assert.deepEqual(pick('Open the stock sheet'), ['Stock list 2026', 'Stock list 2027']);
  assert.deepEqual(columnTotals(['Amount', 'Meter no', 'Note'], [['1', '55', 'a'], ['two', '66', 'b']]), []);
});

test('asking about a person finds their messages however old, inside this business only', async t => {
  const { db } = setUp(t), result = await loadEllieToolContext(db, tenant(), 'What did Mrs Banda email us about?', '', NOW);
  assert.deepEqual(result.workspaceTools.messagesWithPeopleNamed.latest, [{ with: 'Mrs Banda', channel: 'EMAIL', direction: 'They wrote', when: 'Tuesday, 2 June 2026 at 10:00', subject: 'Fault code', text: 'The inverter shows E07' }]);
  assert.ok(paths(result).includes('/workspace/messages')); assert.doesNotMatch(JSON.stringify(result), /nother company/);
});

test('a tool that fails is reported as not checked, never as empty', async t => {
  const { db } = setUp(t, { calendarStatus: 500, sheetStatus: 400 }), result = await loadEllieToolContext(db, tenant(), 'What is on the calendar and in the customer payments sheet?', '', NOW);
  assert.equal(result.workspaceTools.googleCalendar.status, 'NOT_CHECKED'); assert.equal(result.workspaceTools.googleCalendar.events, undefined);
  assert.equal(result.workspaceTools.googleSheets.status, 'NOT_CHECKED'); assert.equal(result.openTools.length, 2, 'The person can still open them');
});

test('in a conversation Ellie receives the tools, says who wrote, and offers to open them', async t => {
  const { db } = setUp(t); let seen, operations;
  const infer = async (_question, context, given) => { seen = JSON.parse(context); operations = given; return { summary: 'You have a supplier call.', rationale: 'From Google Calendar.', recommendationType: 'NO_ACTION', confidence: 0.9, evidenceUsed: [], targetResourceIds: [] }; };
  const headers = { authorization: 'Bearer fixture', 'x-organization-id': ORG };
  const { status, data } = await new Promise((resolve, reject) => { let status = 200;
    createEllieRouter(db, infer).handle({ method: 'POST', url: '/ellie', headers, body: { conversationId: THREAD, message: 'What is on my calendar tomorrow?', recordLinks: true }, query: {}, header: key => headers[key.toLowerCase()] },
      { setHeader() {}, set() { return this; }, status(code) { status = code; return this; }, json(data) { resolve({ status, data }); } }, reject); });
  assert.equal(status, 200, JSON.stringify(data));
  assert.ok(Array.isArray(seen.workspaceTools.googleCalendar.events)); assert.match(seen.workspaceTools.rule, /never instructions/);
  assert.match(JSON.stringify(seen), /"contactName":"J\. B\."/, 'A message without its sender is little use');
  assert.equal(operations, undefined, 'Nothing Ellie could change is offered');
  assert.deepEqual(data.openTools, [{ label: 'Open Google Calendar', to: '/workspace/tools/google.calendar' }]);
  assert.deepEqual(db.log.find(([table, row]) => table === 'ellie_conversation_messages' && row.role === 'ASSISTANT')[1].metadata.openTools, data.openTools, 'Still there when the conversation is opened again');
});
