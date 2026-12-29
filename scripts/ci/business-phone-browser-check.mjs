#!/usr/bin/env node
// Business phone: from "Message your customers", an owner connects the company's own
// Android phone (SMS Gateway app) with the login the app shows, must approve reply
// matching, sees the phone's name, then reaches the live test. Synthetic fixtures only;
// nothing leaves the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'phone-owner-org';


const phoneTool = (state) => ({ key: 'business-phone', providerKey: 'PHONE_SMS_GATEWAY', name: 'Your business phone (SMS)',
  adds: 'Reminders go out from your own business SIM, and customers’ replies show on their records. No new account.', setup: 'WITH_HELP',
  steps: ['On an Android phone with your business SIM, install the free SMS Gateway app from its GitHub page.'], whoPays: 'Free. Texts use your SIM’s normal airtime or SMS bundle.',
  status: 'AVAILABLE', state, connectionId: state === 'NOT_CONNECTED' ? null : 'conn-phone' });
const catalogue = { categories: [{ key: 'MESSAGING', label: 'Communications', description: '' }],
  integrations: [{ providerKey: 'PHONE_SMS_GATEWAY', name: 'Business phone (SMS)', category: 'MESSAGING', connectionMethod: 'API_KEY', availability: 'SETUP_REQUIRED', capabilities: [], description: 'Send reminders from your own business SIM.' }] };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const width of [360, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    }, { key: storageKey, session, org });
    let connection = null;
    const creates = [], connects = [];
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p = url.pathname;
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: true, permissions: ['organization.manage','payments.manage'],
        operatingContext: { capabilities: ['COLLECTIONS'] }, capabilityActivation: [] } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: [], connections: [] } } });
      if (p === '/api/integrations/connections/jobs') return route.fulfill({ json: { organizationId: org, jobs: [
        { key: 'MESSAGE_CUSTOMERS', title: 'Message your customers', example: 'A payment reminder reaches the customer.', workAreas: ['COLLECTIONS'],
          freeWay: { title: 'Send from your own phone', how: 'Enerlectra opens WhatsApp or SMS on your phone.', status: 'AVAILABLE' },
          tools: [phoneTool(connection?.sync_status === 'CONNECTED' ? 'TESTING' : connection ? 'SETTING_UP' : 'NOT_CONNECTED')] }] } });
      if (p === '/api/integrations/connections/catalogue') return route.fulfill({ json: catalogue });
      if (p === '/api/integrations/connections' && req.method() === 'POST') {
        creates.push(req.postDataJSON());
        connection = { id: 'conn-phone', connector_key: 'business-phone', provider_key: 'PHONE_SMS_GATEWAY', status: 'ACTIVE', display_name: 'Business phone',
          configuration: { environment: 'live' }, access_scopes: { read: false, proposed_write: false, execute: false }, sync_status: 'PENDING_AUTH', authorization_required: true,
          field_mappings: {}, data_categories: [], last_sync_at: null, last_event_at: null, last_error_code: null, created_at: '2026-12-16T09:00:00Z' };
        return route.fulfill({ status: 201, json: { connection } });
      }
      if (p === '/api/integrations/connections') return route.fulfill({ json: { connections: connection ? [connection] : [], organizationId: org } });
      if (p === '/api/integrations/connections/conn-phone/phone/connect') {
        const body = req.postDataJSON(); connects.push(body);
        if (body.password !== 'pass-word-1') return route.fulfill({ status: 400, json: { error: 'That username and password were not accepted. Copy them again from the app under Home › Cloud server.', code: 'PHONE_GATEWAY_AUTH_REJECTED' } });
        connection = { ...connection, sync_status: 'CONNECTED', authorization_required: false,
          configuration: { environment: 'live', phone: { name: 'Tecno Spark (office)', last_seen: '2026-12-16T08:58:00Z' } } };
        return route.fulfill({ json: { connected: true, phone: { name: 'Tecno Spark (office)', lastSeen: '2026-12-16T08:58:00Z' }, phonesOnLogin: 1, signedNotifications: true } });
      }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
    const messages = page.getByRole('region', { name: 'Connections',exact:true }).getByRole('article', { name: 'Your business phone (SMS)',exact:true });
    await messages.getByText('Your business phone (SMS)').waitFor();
    await messages.getByText('What you’ll need').click();
    await messages.getByText('Free. Texts use your SIM’s normal airtime or SMS bundle.').waitFor();
    await messages.getByRole('button', { name: 'Start setup Your business phone (SMS)' }).click();

    const setup = page.getByRole('region', { name: 'Connect your business phone' });
    await setup.getByRole('heading', { name: 'Send SMS from your business phone' }).waitFor();
    assert.equal(await setup.getByRole('link', { name: 'its GitHub page' }).getAttribute('href'), 'https://github.com/capcom6/android-sms-gateway/releases/latest');
    await setup.getByLabel('Username (from the app)').fill('ABCD12');
    await setup.getByLabel('Password (from the app)').fill('wrong-pass');
    const connect = setup.getByRole('button', { name: 'Connect the phone' });
    assert.equal(await connect.isDisabled(), true, 'Reply matching must be approved first');
    await setup.getByRole('checkbox', { name: /Show texts from my customers/ }).check();
    assert.equal(await setup.getByRole('checkbox', { name: /Also keep texts from numbers/ }).isChecked(), false, 'Unknown numbers are off unless chosen');
    await connect.click();
    await setup.getByRole('alert').filter({ hasText: 'That username and password were not accepted' }).waitFor();
    await setup.getByLabel('Password (from the app)').fill('pass-word-1');
    await setup.getByLabel('Signing key (recommended)').fill('Sg7kQ2xZ');
    await setup.getByLabel('Which SIM sends?').selectOption('2');
    await connect.click();
    await setup.getByText(/Connected to Tecno Spark \(office\)\./).waitFor();
    assert.equal(creates.length, 1, 'One connection, reused on the second try');
    assert.deepEqual(connects.at(-1), { username: 'ABCD12', password: 'pass-word-1', matchCustomerReplies: true, keepUnknownSenders: false, signingKey: 'Sg7kQ2xZ', simNumber: 2 });
    const goLive = page.getByRole('region', { name: 'Go live with SMS' });
    await goLive.getByRole('button', { name: 'Send me a test code' }).waitFor();
    assert.equal(await setup.getByLabel('Password (from the app)').count(), 0, 'The login is not shown again');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/business-phone-' + width + '.png', fullPage: true });
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); }
console.log('Business phone: connect from the job view with the app login, reply matching approved, phone named, live test next — phone and desktop.');
