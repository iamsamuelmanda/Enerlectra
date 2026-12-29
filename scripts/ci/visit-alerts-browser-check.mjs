#!/usr/bin/env node
// A technician hears about their visits: the bell, a note as it arrives, and an offer to alert the phone. Ellie's answers
// lead on to the tool they came from. Synthetic intercepted records; nothing leaves the browser.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const base = process.env.BASE_URL || 'http://127.0.0.1:4191'; assert.equal(new URL(base).hostname, '127.0.0.1');
const auth = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(auth).hostname.split('.')[0] + '-auth-token';
const id = n => 'eeeeeeee-0000-4000-8000-' + String(n).padStart(12, '0');
const [org, visit, actor, first, cancelled, next, thread] = [1, 2, 3, 4, 5, 6, 7].map(id);
const user = { id: id(10), aud: 'authenticated', role: 'authenticated', email: 'fixture@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, token_type: 'bearer', user };
const technician = ['organization.read', 'site.read', 'work.read', 'work.execute', 'recommendation.read'];
const owner = [...technician, 'organization.manage','payments.manage', 'work.assign', 'recommendation.generate'];
const shot = async (page, name) => { if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/alerts-' + name + '.png' }); };
const alert = (aid, change, title, body, extra = {}) => ({ id: aid, notification_type: 'VISIT_ASSIGNED', notificationSource: 'visit', visitChange: change, title, body, severity: 'INFO', created_at: new Date().toISOString(), readAt: null, evidence_ids: [],
  ...(change === 'CANCELLED' ? {} : { href: '/workspace/capabilities/FIELD_SERVICE?recordId=' + visit }), ...extra });
const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });

async function open(width, permissions, { phoneKey = 'BPw_fixture', items = [] } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block', timezoneId: 'Africa/Lusaka' });
  const manager = permissions.includes('organization.manage'), state = { items, phone: [], saved: [], read: [], asked: [] };
  await context.addInitScript(({ storageKey, session, org }) => {
    localStorage.setItem(storageKey, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    // A stand-in phone: permission is granted when asked, and the alert service hands out a made-up address.
    let device = null, permission = 'default';
    const pushManager = { getSubscription: async () => device, subscribe: async () => (device = { endpoint: 'https://fcm.googleapis.com/fcm/send/fixture', unsubscribe: async () => { device = null; return true; } }) };
    Object.defineProperty(navigator, 'serviceWorker', { value: { register: async () => ({ pushManager }), getRegistration: async () => ({ pushManager }), ready: Promise.resolve({ pushManager }), addEventListener() {} } });
    window.PushManager = window.PushManager || class {};
    window.Notification = class { static get permission() { return permission; } static async requestPermission() { return (permission = 'granted'); } };
  }, { storageKey, session, org });
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname, verb = req.method(), json = (data, status = 200) => route.fulfill({ json: data, status });
    if (u.origin === auth && p.startsWith('/auth/v1/')) return json(user);
    if (u.origin !== base) return route.abort();
    if (!p.startsWith('/api/')) return route.continue();
    if (p === '/api/onboarding/organizations') return json({ organizations: [{ id: org, name: 'Fixture Solar', roles: [manager ? 'OWNER' : 'TECHNICIAN'] }] });
    if (p === '/api/organization/context') return json({ organizationId: org, actorId: actor, canManage: manager, permissions, capabilityActivation: [{ key: 'FIELD_SERVICE', state: 'AVAILABLE', supportedWorkflows: [], missingWorkflows: [], explanation: 'Fixture' }], operatingContext: { capabilities: ['FIELD_SERVICE'] } });
    if (p === '/api/workspace/capabilities') return json({ organizationId: org, capabilities: [], registry: { connectionsVisible: true, connections: [], entries: [{ key: 'FIELD_SERVICE', label: 'Field service', kind: 'NATIVE', enabled: true, authorized: true, readiness: 'AVAILABLE' }] } });
    const feed = '/api/intelligence/ellie/notifications';
    if (p === feed + '/phone' && verb === 'GET') return json({ publicKey: phoneKey });
    if (p === feed + '/phone' && verb === 'PUT') { state.phone.push(req.postDataJSON()); return json({ on: true }); }
    if (p === feed + '/phone/off') { state.phone.push('off'); return json({ on: false }); }
    if (p === feed + '/preferences') { if (verb === 'PUT') state.saved.push(req.postDataJSON()); return json({ organizationId: org, preferences: ['VISIT_ASSIGNED'].map(notificationType => ({ notificationType, enabled: true })) }); }
    if (p.startsWith(feed + '/') && p.endsWith('/read')) { state.read.push(p); return json({ readAt: new Date().toISOString() }); }
    if (p === feed) return json({ organizationId: org, notifications: state.items });
    if (p === '/api/capability-operations/FIELD_SERVICE/records') return json({ organizationId: org, total: 1, page: 1, pageSize: 50, canWrite: true, actorId: actor, records: [{ id: visit, organization_id: org, title: 'Check inverter', status: 'OPEN', assigned_to: actor, scheduled_start: '2027-01-12T08:00:00Z', scheduled_end: '2027-01-12T10:00:00Z', created_at: '2027-01-10T08:00:00Z', updated_at: '2027-01-10T08:00:00Z', details: {}, evidence: [] }] });
    if (p === '/api/intelligence/ellie/conversations' && verb === 'POST') return json({ conversation: { id: thread, title: 'Tuesday', status: 'ACTIVE', last_message_at: null } });
    if (p === '/api/intelligence/ellie' && verb === 'POST') { state.asked.push(req.postDataJSON().message); return json({ inference: { summary: 'x', rationale: 'x' }, conversationId: thread }); }
    if (p === '/api/intelligence/ellie/conversations/' + thread + '/messages') return json({ conversationId: thread, messages: state.asked.length ? [{ id: id(20), role: 'USER', content: state.asked[0], metadata: { deliveryStatus: 'COMPLETED' }, created_at: '2027-01-11T08:00:00Z' },
      { id: id(21), role: 'ASSISTANT', content: 'You’re free on Tuesday until 10:00.\n\nFrom Google Calendar: Check inverter runs from 10:00 to 12:00.', created_at: '2027-01-11T08:00:05Z',
        metadata: { openTools: [{ label: 'Open Google Calendar', to: '/workspace/tools/google.calendar' }, { label: 'Not ours', to: 'https://example.test/' }] } }] : [] });
    return json({ organizationId: org, conversations: [], items: [], records: [], customers: [], sites: [], assets: [], parties: [], members: [], links: [], contacts: [], events: [], reports: [], cues: [], apps: [], documents: [], total: 0 });
  });
  const page = await context.newPage(); const errors = []; page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(12000);
  return { page, context, state, errors };
}
const noOverflow = async page => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No sideways scrolling');
const settled = async check => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise(done => setTimeout(done, 100)); assert.ok(check()); };

async function technicianHears(width) {
  const { page, context, state, errors } = await open(width, technician, { items: [alert(first, 'ASSIGNED', 'New visit for you: Check inverter', 'Tuesday 12 January, 10:00.'), alert(cancelled, 'CANCELLED', 'Visit cancelled: Old job', 'It’s no longer on your list.')] });
  await page.goto(base + '/workspace', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Notifications, unread recent updates' }).click();
  const panel = page.getByRole('region', { name: 'Notifications' });
  await panel.getByText('Tuesday 12 January, 10:00.').waitFor();
  assert.equal(await panel.getByRole('link', { name: /Old job/ }).count(), 0, 'A cancelled visit has nothing to open');
  await panel.getByRole('button', { name: 'Alert me on this device' }).waitFor();
  await noOverflow(page); await shot(page, 'bell-' + width);
  await panel.getByRole('button', { name: 'Alert me on this device' }).click();
  await settled(() => state.phone.length === 1);
  assert.deepEqual(state.phone, [{ endpoint: 'https://fcm.googleapis.com/fcm/send/fixture' }], 'Only the device’s address is sent');
  await panel.getByRole('button', { name: 'Alert me on this device' }).waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'Close notifications' }).click();
  assert.equal(await page.getByText('Visit moved: Check inverter').count(), 0);
  // One arrives while they are working: it is said once, without opening anything.
  state.items = [alert(next, 'MOVED', 'Visit moved: Check inverter', 'Wednesday 13 January, 09:00.'), ...state.items];
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
  await page.getByText('Visit moved: Check inverter').first().waitFor(); await page.waitForTimeout(500); await shot(page, 'arrives-' + width);
  await page.getByRole('button', { name: 'Notifications, unread recent updates' }).click();
  await panel.getByRole('link', { name: /New visit for you: Check inverter/ }).click();
  await page.waitForURL(url => url.pathname.endsWith('/FIELD_SERVICE') && url.searchParams.get('recordId') === visit);
  await page.getByText('Check inverter').first().waitFor();
  await page.goto(base + '/workspace/settings/notifications', { waitUntil: 'domcontentloaded' });
  await page.getByText('Your visits').first().waitFor(); await noOverflow(page); await shot(page, 'settings-' + width);
  assert.deepEqual(errors, []); await context.close();
}
async function ellieLeadsOn(width) {
  const { page, context, errors } = await open(width, owner, { phoneKey: null });
  await page.goto(base + '/workspace/ellie', { waitUntil: 'domcontentloaded' });
  await page.locator('.ellie-dialog textarea').fill('Am I free on Tuesday?'); await page.locator('.ellie-dialog textarea').press('Enter');
  const link = page.getByRole('link', { name: 'Open Google Calendar' }); await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/workspace/tools/google.calendar');
  assert.equal(await page.getByText('Not ours').count(), 0, 'Only places inside Enerlectra');
  if (width === 390) { // Send must be reachable, not hidden behind the phone's menu.
    const [send, menu] = await Promise.all([page.getByRole('button', { name: 'Send', exact: true }).boundingBox(), page.locator('.side-nav').boundingBox()]);
    assert.ok(send.y + send.height <= menu.y, 'Send is clear of the menu');
  }
  await noOverflow(page); await shot(page, 'ellie-' + width);
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await page.getByText('No notifications yet.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Alert me on this device' }).count(), 0, 'Not offered where it can’t work');
  assert.deepEqual(errors, []); await context.close();
}
try {
  const names = ['technician 390', 'technician 1280', 'ellie 390', 'ellie 1280'];
  const results = await Promise.allSettled([technicianHears(390), technicianHears(1280), ellieLeadsOn(390), ellieLeadsOn(1280)]);
  for (const [i, result] of results.entries()) if (result.status === 'rejected') console.error(names[i], result.reason);
  assert.ok(results.every(result => result.status === 'fulfilled'));
  console.log('Visit alerts reach the technician once, open the visit, and Ellie’s answers lead to the tool.');
} finally { await browser.close(); }
