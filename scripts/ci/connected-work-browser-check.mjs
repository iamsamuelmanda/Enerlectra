#!/usr/bin/env node
// One body: the calendar shows the same visit the technician works from, the customer's messages open inside that
// visit, and connecting a tool happens where the person is. Synthetic intercepted records; nothing leaves the browser.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const base = process.env.BASE_URL || 'http://127.0.0.1:4191'; assert.equal(new URL(base).hostname, '127.0.0.1');
const auth = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(auth).hostname.split('.')[0] + '-auth-token';
const id = n => 'cccccccc-0000-4000-8000-' + String(n).padStart(12, '0');
const [org, connection, customer, site, visit, emailId, waContact, actor] = [1, 2, 3, 4, 5, 6, 7, 8].map(id);
const user = { id: id(10), aud: 'authenticated', role: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
const owner = ['organization.read', 'organization.manage','payments.manage', 'customer.read', 'customer.write', 'site.read', 'site.write', 'asset.read', 'work.read', 'work.assign', 'work.execute', 'communication.read', 'communication.send', 'recommendation.read'];
const technician = ['organization.read', 'customer.read', 'site.read', 'asset.read', 'work.read', 'work.execute', 'communication.read', 'recommendation.read'];
const keys = ['FIELD_SERVICE', 'CUSTOMER_MANAGEMENT', 'SITE_MANAGEMENT'];
const at = '2027-01-12T08:00:00.000Z', stamp = '2027-01-10T08:00:00.000Z';
const shot = async (page, name) => { if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/connected-' + name + '.png', fullPage: true }); };
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });

async function open(width, permissions, { connected = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', timezoneId: 'Africa/Lusaka' });
  const manager = permissions.includes('organization.manage');
  const state = { connected, added: [], changed: [], deleted: [], onCalendar: [], started: [], finished: [], created: 0, sent: [],
    events: [{ id: 'supplier1', title: 'Supplier call', start: '2027-01-12T12:00:00Z', end: '2027-01-12T13:00:00Z', allDay: false, location: 'Office', notes: '', canEdit: true },
      { id: 'weekly1', title: 'Weekly review', start: '2027-01-12T14:00:00Z', end: '2027-01-12T15:00:00Z', allDay: false, location: '', notes: '', canEdit: false }] };
  const record = { id: visit, organization_id: org, title: 'Check inverter', status: 'OPEN', site_id: site, customer_id: null, asset_id: null, assigned_to: manager ? null : actor, owner_id: null,
    scheduled_start: at, scheduled_end: '2027-01-12T10:00:00.000Z', created_at: stamp, updated_at: stamp, details: {}, evidence: [] };
  await context.addInitScript(({ storageKey, session, org }) => { localStorage.setItem(storageKey, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org); }, { storageKey, session, org });
  const calendarTool = { key: 'google.calendar', label: 'Google Calendar', providerKey: 'GOOGLE_WORKSPACE', connectionId: connection, connectionName: 'Office', rendererKey: 'connected-records', resourceKeys: ['google_calendar'], access: 'READ', requiredPermission: 'work.assign', lastSyncAt: null };
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, verb = req.method(), json = (data, status = 200) => route.fulfill({ json: data, status });
    if (u.origin === auth && p.startsWith('/auth/v1/')) return json(user);
    if (u.hostname === 'accounts.google.com') { // The person signs in at Google, which always sends them back to Settings.
      return route.fulfill({ status: 302, headers: { location: base + '/workspace/settings/connections?connect_result=pending&connect_attempt=' + state.started.at(-1).attemptId } }); }
    if (u.origin !== base) return route.abort();
    if (!p.startsWith('/api/')) return route.continue();
    const tools = state.connected && permissions.includes('work.assign') ? [calendarTool] : [];
    if (p === '/api/onboarding/organizations') return json({ organizations: [{ id: org, name: 'Fixture Solar', roles: [manager ? 'OWNER' : 'TECHNICIAN'] }] });
    if (p === '/api/organization/context') return json({ organizationId: org, actorId: actor, canManage: manager, permissions, capabilityActivation: keys.map(key => ({ key, state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' })), operatingContext: { profileName: 'Installer', capabilities: keys, capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(keys.map(key => [key, 'ENABLED'])), policies: {} } });
    if (p === '/api/workspace/capabilities') return json({ organizationId: org, capabilities: tools, registry: { connectionsVisible: true, connections: [],
      entries: [...keys.map(key => ({ key, label: key, kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE' })), ...tools.map(tool => ({ ...tool, kind: 'CONNECTED', enabled: true, authorized: true, readiness: 'AVAILABLE' }))] } });
    if (p === '/api/calendar/status') return json({ connected: state.connected });
    if (p === '/api/calendar') return state.connected ? json({ organizationId: org, events: state.events, incomplete: false, jobs: [{ capability: 'FIELD_SERVICE', id: visit, title: 'Check inverter', label: 'Site visit', status: 'OPEN', start: at, end: record.scheduled_end, allDay: false, site: 'Kabwe shop', address: 'Plot 4', google: state.onCalendar.length ? 'ADDED' : 'NOT_ADDED' }] })
      : json({ error: 'Google Calendar isn’t connected yet.', code: 'CALENDAR_NOT_CONNECTED' }, 404);
    if (p === '/api/calendar/events') { const body = req.postDataJSON(); state.added.push(body); state.events.push({ ...body, id: 'made1', canEdit: true }); return json({ event: {} }, 201); }
    if (p.endsWith('/delete') && p.startsWith('/api/calendar/events/')) { state.deleted.push(p); state.events = state.events.filter(event => !p.includes(event.id)); return json({ deleted: true }); }
    if (p.startsWith('/api/calendar/events/')) { const body = req.postDataJSON(); state.changed.push(body); Object.assign(state.events.find(event => p.endsWith(event.id)), body); return json({ event: {} }); }
    if (p.startsWith('/api/calendar/jobs/')) { state.onCalendar.push(p); return json({ added: true }); }
    if (p === '/api/capability-operations/FIELD_SERVICE/records') return json({ records: [record], total: 1, page: 1, pageSize: 50, organizationId: org, canWrite: true, actorId: actor });
    if (p.includes('/reports')) return json({ organizationId: org, visit: record, reports: [], latest: null, canRecord: false, total: 0, page: 1, pageSize: 20 });
    if (p === '/api/resources/customers') return json({ customers: [{ id: customer, name: 'Mrs Banda', phone: '+260971234567', status: 'ACTIVE' }], organizationId: org, total: 1 });
    if (p === '/api/resources/sites') return json({ sites: [{ id: site, organization_id: org, customer_id: customer, name: 'Kabwe shop', status: 'ACTIVE' }], organizationId: org, total: 1 });
    if (p === '/api/communications/conversations') {
      assert.equal(u.searchParams.get('customerId'), customer, 'Only this customer’s chats');
      return json({ organizationId: org, newContacts: [], syncWarnings: [], smsMode: 'PHONE', conversations: [{ key: customer + ':WHATSAPP', kind: 'CUSTOMER', customerId: customer, name: 'Mrs Banda', phone: '+260971234567', channels: ['WHATSAPP'], topics: [], needsReply: true, contactIds: [waContact], contactId: waContact, replyContacts: { WHATSAPP: waContact }, last: { text: 'The inverter is beeping', at: '2027-01-11T08:00:00Z', direction: 'INBOUND', channel: 'WHATSAPP' } }] });
    }
    if (p === '/api/communications/messages') return json({ nextBefore: null, messages: u.searchParams.get('channel') === 'EMAIL'
      ? [{ id: emailId, connection_id: connection, contact_id: id(20), channel: 'EMAIL', direction: 'INBOUND', message_type: 'email', occurred_at: '2027-01-09T08:00:00Z', delivery_status: 'RECEIVED', text_body: 'Here is a photo of the fault code.', content: { subject: 'Fault code', from: 'banda@example.test' } }]
      : [{ id: id(21), contact_id: waContact, channel: 'WHATSAPP', direction: 'INBOUND', message_type: 'text', occurred_at: '2027-01-11T08:00:00Z', delivery_status: 'RECEIVED', text_body: 'The inverter is beeping', content: {} }] });
    if (p === '/api/integrations/connections/catalogue') return json({ categories: [], integrations: [{ providerKey: 'GOOGLE_WORKSPACE', name: 'Google', category: 'MESSAGING', availability: 'AVAILABLE', description: '', connectionMethod: 'x',
      capabilities: ['gmail_read', 'gmail_send', 'calendar'].map(key => ({ key, label: key, availability: 'AVAILABLE', access: 'READ' })) }] });
    if (p === '/api/integrations/connections/jobs') return json({ organizationId: org, jobs: [{ key: 'EMAIL_AND_FILES', title: 'Email', example: '', workAreas: [], freeWay: { title: '', how: '', status: 'AVAILABLE' }, tools: [{ key: 'gmail', providerKey: 'GOOGLE_WORKSPACE', name: 'Gmail', adds: 'Email', setup: 'ONE_TAP', steps: [], whoPays: 'Free', status: 'AVAILABLE', state: 'NOT_CONNECTED', connectionId: null }] }] });
    const google = { id: connection, connector_key: 'google', provider_key: 'GOOGLE_WORKSPACE', status: 'ACTIVE', display_name: 'Google account', configuration: state.connected ? { provider_identity: { email: 'office@example.test' }, granted_provider_scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.events.owned'] } : {}, access_scopes: { read: true }, sync_status: state.connected ? 'HEALTHY' : 'PENDING_AUTH', field_mappings: {}, data_categories: [], created_at: stamp };
    if (p === '/api/integrations/connections' && verb === 'POST') { state.created += 1; return json({ connection: google }, 201); }
    if (p === '/api/integrations/connections') return json({ organizationId: org, connections: state.created ? [google] : [] });
    if (p.endsWith('/google/oauth-url')) { state.started.push(req.postDataJSON()); return json({ authorizationUrl: 'https://accounts.google.com/fixture', returnMode: 'SETTINGS_BOUND', expiresInSeconds: 600, requestedCapabilities: [] }); }
    if (p.endsWith('/google/complete')) { state.finished.push(req.postDataJSON()); state.connected = true; return json({ connected: true, syncStatus: 'HEALTHY' }); }
    if (p.includes('/send')) assert.fail('Unexpected message ' + p);
    return json({ organizationId: org, items: [], records: [], customers: [], sites: [], assets: [], parties: [], members: [], links: [], contacts: [], events: [], reports: [], cues: [], apps: [], total: 0 });
  });
  const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  return { page, context, state, errors };
}
const noOverflow = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No sideways scrolling');
const settled = async check => { for (let i = 0; i < 150 && !check(); i += 1) await new Promise(done => setTimeout(done, 100)); assert.ok(check()); };

async function calendarToVisit(width) {
  const { page, context, state, errors } = await open(width, owner);
  await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
  await page.getByRole('region', { name: 'Tools', exact: true }).getByRole('button', { name: 'Google Calendar', exact: true }).click();
  await page.getByRole('heading', { name: 'Google Calendar', level: 1 }).waitFor();
  await page.goto(base + '/workspace/tools/google.calendar?date=2027-01-12', { waitUntil: 'domcontentloaded' });
  const day = page.getByRole('region', { name: 'Tuesday 12 January' });
  await day.getByText('Supplier call').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Tuesday 12 January, 3 items' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await day.getByRole('button', { name: 'Change Weekly review' }).count(), 0, 'A repeating event is not changed here');
  await noOverflow(page); await shot(page, 'calendar-' + width);
  await day.getByRole('button', { name: 'Add event' }).click();
  const form = page.getByRole('form', { name: 'New event' });
  await form.getByLabel('Title').fill('Team meeting');
  await form.getByLabel('Starts').fill('2027-01-12T15:30');
  assert.equal(await form.getByLabel('Ends').inputValue(), '2027-01-12T16:30', 'Moving the start keeps the length');
  await noOverflow(page); await shot(page, 'event-' + width);
  await form.getByRole('button', { name: 'Save event' }).click();
  await day.getByText('Event added.').waitFor();
  assert.deepEqual([state.added.length, state.added[0].start, state.added[0].title], [1, '2027-01-12T13:30:00.000Z', 'Team meeting']);
  await day.getByRole('button', { name: 'Change Supplier call' }).click();
  await page.getByRole('form', { name: 'Change event' }).getByLabel('All day').check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await day.getByText('Event updated.').waitFor();
  assert.deepEqual([state.changed[0].allDay, state.changed[0].start, state.changed[0].end], [true, '2027-01-12', '2027-01-12']);
  await day.getByRole('button', { name: 'Delete Supplier call' }).click();
  assert.equal(state.deleted.length, 0, 'Asks before deleting');
  await day.getByRole('button', { name: 'Delete event' }).click();
  await day.getByText('Event deleted.').waitFor();
  await day.getByRole('button', { name: 'Add to Google Calendar: Check inverter' }).click();
  await day.getByText('On Google Calendar', { exact: true }).waitFor();
  assert.deepEqual(state.onCalendar, ['/api/calendar/jobs/FIELD_SERVICE/' + visit]);
  // The same visit, not a copy: open it and talk to its customer without leaving it.
  await day.getByRole('link', { name: 'Check inverter' }).click();
  await page.waitForURL(url => url.pathname.endsWith('/capabilities/FIELD_SERVICE') && url.searchParams.get('recordId') === visit);
  await page.getByRole('button', { name: 'Add to Google Calendar' }).waitFor();
  await page.getByRole('button', { name: 'Messages', exact: true }).click();
  const talk = page.getByRole('region', { name: 'Customer conversation' });
  await talk.getByText('The inverter is beeping').first().waitFor();
  await noOverflow(page); await shot(page, 'visit-' + width);
  await talk.getByRole('button', { name: 'Close messages' }).click(); await talk.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Messages', exact: true }).click();
  await talk.getByRole('button', { name: 'Email', exact: true }).click();
  await talk.getByText('Here is a photo of the fault code.').waitFor();
  assert.ok(page.url().includes(visit), 'Still inside the visit');
  await page.getByRole('link', { name: 'See that day' }).click();
  await page.getByRole('region', { name: 'Tuesday 12 January' }).waitFor();
  await page.getByRole('link', { name: 'Book a visit' }).click();
  const booking = page.locator('#native-create-record');
  await booking.getByLabel('Job starts').waitFor(); await shot(page, 'book-' + width);
  assert.equal(await booking.getByLabel('Job starts').inputValue(), '2027-01-12T09:00', 'The chosen day is already filled in');
  assert.deepEqual(errors, []); await context.close();
}
async function connectInPlace(width) {
  const { page, context, state, errors } = await open(width, owner, { connected: false });
  await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
  const tools = page.getByRole('region', { name: 'Tools', exact: true });
  await tools.getByRole('button', { name: 'Connect a tool' }).click();
  await tools.getByRole('button', { name: /^Connect / }).first().click();
  assert.equal(new URL(page.url()).pathname, '/workspace');
  await noOverflow(page); await shot(page, 'connect-' + width);
  await tools.getByRole('button', { name: 'Connect Google', exact: true }).click();
  const consent=page.getByRole('dialog',{name:'Before connecting Google'});
  await consent.waitFor();
  assert.equal(state.started.length,0,'No OAuth request before affirmative agreement');
  await consent.getByRole('button',{name:'Agree and continue to Google'}).click();
  await settled(() => state.finished.length === 1);
  await tools.getByRole('button', { name: 'Google Calendar', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/workspace', 'Back on Home, not in Settings');
  await page.getByText('Google is connected.').waitFor();
  assert.equal(await page.getByRole('region', { name: 'Connect a tool' }).count(), 0, 'Nothing left to manage');
  assert.equal(new URL(page.url()).search, '', 'Reloading doesn’t start it again');
  assert.deepEqual(state.started[0].capabilities, ['gmail_read', 'gmail_send', 'calendar'], 'One sign-in covers everything');
  assert.deepEqual([state.created, state.started.length, state.finished[0].attemptId], [1, 1, state.started[0].attemptId]);
  await noOverflow(page); await shot(page, 'connected-' + width);
  // The button they pressed can be gone when they come back (a "Fix Gmail" warning, say). The sign-in still finishes.
  const attemptId = id(40 + width % 7);
  await page.evaluate(({ attempt }) => sessionStorage.setItem('enerlectra:connection-attempt:v1:GOOGLE_WORKSPACE', JSON.stringify(attempt)),
    { attempt: { provider: 'GOOGLE_WORKSPACE', userId: user.id, organizationId: org, connectionId: connection, attemptId, expiresAt: Date.now() + 600000, returnTo: '/workspace/capabilities/FIELD_SERVICE?recordId=' + visit } });
  await page.goto(base + '/workspace/settings/connections?connect_result=pending&connect_attempt=' + attemptId, { waitUntil: 'domcontentloaded' });
  await settled(() => state.finished.length === 2);
  await page.getByText('Google is connected.').waitFor();
  await page.getByText('Check inverter').first().waitFor();
  assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/workspace/capabilities/FIELD_SERVICE?recordId=' + visit);
  assert.deepEqual(errors, []); await context.close();
}
async function technicianVisit() {
  const { page, context, errors } = await open(390, technician);
  await page.goto(base + '/workspace/capabilities/FIELD_SERVICE?recordId=' + visit, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Messages', exact: true }).click();
  const talk = page.getByRole('region', { name: 'Customer conversation' });
  await talk.getByText('The inverter is beeping').first().waitFor();
  assert.equal(await page.getByRole('button', { name: /Send/ }).count(), 0, 'Reading only');
  assert.equal(await page.getByRole('button', { name: 'Add to Google Calendar' }).count(), 0);
  await noOverflow(page); await shot(page, 'technician-390');
  await page.goto(base + '/workspace/tools/google.calendar', { waitUntil: 'domcontentloaded' });
  await page.getByText('Your role doesn’t include the business calendar.').waitFor();
  assert.deepEqual(errors, []); await context.close();
}
try {
  const results = await Promise.allSettled([calendarToVisit(390), calendarToVisit(1280), connectInPlace(390), connectInPlace(1280), technicianVisit()]);
  for (const [i, result] of results.entries()) if (result.status === 'rejected') console.error(['calendar 390', 'calendar 1280', 'connect 390', 'connect 1280', 'technician'][i], result.reason);
  assert.ok(results.every(result => result.status === 'fulfilled'));
  console.log('Connected work: calendar, visit and customer conversation are one record; tools connect in place.');
} finally { await browser.close(); }
