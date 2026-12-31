#!/usr/bin/env node
// Connected tools by job: Settings › Connections leads with what the business wants
// done, shows the way that works with nothing connected, and offers tools in plain
// words (setup difficulty, who pays, this company's state). Planned tools are not shown,
// and a tool reads Working only once it has done its job. Synthetic fixtures only; nothing leaves the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'jobs-owner-org';

const tool = (key, providerKey, name, setup, status, state = 'NOT_CONNECTED', steps = ['Step one for ' + name]) =>
  ({ key, providerKey, name, adds: name + ' does it automatically.', setup, steps: status === 'AVAILABLE' ? steps : [], whoPays: 'Your business pays its own ' + name + ' account.', status, state, connectionId: state === 'NOT_CONNECTED' ? null : 'conn-' + key });
const jobs = [
  { key: 'GET_PAID', title: 'Your customers pay you', example: 'Mrs Banda pays her K350 instalment by mobile money.', workAreas: ['COLLECTIONS'],
    freeWay: { title: 'Record payments or upload your statement', how: 'Upload your mobile-money or bank statement.', status: 'AVAILABLE' },
    tools: [tool('pawapay', 'PAWAPAY_MOBILE_MONEY', 'Mobile money collection (pawaPay)', 'WITH_HELP', 'AVAILABLE', 'NOT_CONNECTED', ['Open a pawaPay merchant account.', 'Pay K1 to yourself to prove it works.'])] },
  { key: 'MESSAGE_CUSTOMERS', title: 'Message your customers', example: 'A payment reminder reaches the customer.', workAreas: ['COLLECTIONS'],
    freeWay: { title: 'Send from your own phone', how: 'Enerlectra opens WhatsApp or SMS on your phone.', status: 'AVAILABLE' },
    tools: [{ ...tool('whatsapp-business', 'WHATSAPP_BUSINESS', 'WhatsApp Business', 'ONE_TAP', 'AVAILABLE', 'WORKING'), lastWorkedAt: '2026-12-20T09:00:00Z' },
      tool('africas-talking-sms', 'AFRICAS_TALKING_SMS', 'SMS (Africa’s Talking)', 'WITH_HELP', 'AVAILABLE', 'TESTING'),
      tool('business-phone', 'PHONE_SMS_GATEWAY', 'Your business phone (SMS)', 'WITH_HELP', 'AVAILABLE', 'SETTING_UP')] },
];
jobs.push({key:'EMAIL_AND_FILES',title:'Customer emails',example:'Read mail',workAreas:['CUSTOMER_SUPPORT'],freeWay:{title:'Manual',how:'Add notes',status:'AVAILABLE'},tools:[
  {...tool('gmail','GOOGLE_WORKSPACE','Gmail','ONE_TAP','AVAILABLE','WORKING'),lastWorkedAt:'2026-12-20T09:00:00Z'},
  tool('google-sheets','GOOGLE_WORKSPACE','Google Sheets','ONE_TAP','AVAILABLE','CONNECTED'),
  tool('google-calendar','GOOGLE_WORKSPACE','Google Calendar','ONE_TAP','AVAILABLE','CONNECTED'),
  tool('gmail-send','GOOGLE_WORKSPACE','Gmail sending','ONE_TAP','AVAILABLE','SETTING_UP'),
  tool('victron-vrm','VICTRON_VRM','Victron','ONE_TAP','AVAILABLE','NOT_CONNECTED'),
  tool('deye-cloud','DEYE_CLOUD','Deye','WITH_HELP','AVAILABLE','NOT_CONNECTED'),
  tool('growatt','GROWATT','Growatt','WITH_HELP','AVAILABLE','NOT_CONNECTED'),
  tool('mcp-app','MCP_APP','Connected apps','WITH_HELP','AVAILABLE','NOT_CONNECTED'),
  tool('unavailable',null,'Unavailable tool','ONE_TAP','COMING_SOON','NOT_CONNECTED'),
]});
const catalogue = { categories: [{ key: 'MESSAGING', label: 'Communications', description: '' }, { key: 'MOBILE_MONEY', label: 'Payments', description: '' }],
  integrations: [['WHATSAPP_BUSINESS', 'WhatsApp Business', 'MESSAGING'], ['AFRICAS_TALKING_SMS', 'Africa’s Talking SMS', 'MESSAGING'], ['PAWAPAY_MOBILE_MONEY', 'pawaPay', 'MOBILE_MONEY']]
    .map(([providerKey, name, category]) => ({ providerKey, name, category, connectionMethod: 'fixture', availability: 'SETUP_REQUIRED', capabilities: [], description: '' })) };

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const width of [360, 768, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    }, { key: storageKey, session, org });
    let failJobs = false, verified = false;
    const liveTests = [];
    const smsConnection = () => ({ id: 'conn-africas-talking-sms', connector_key: 'sms', provider_key: 'AFRICAS_TALKING_SMS', status: 'ACTIVE', display_name: 'Business SMS',
      configuration: { environment: 'live', sender_id: 'SUNRISE', ...(verified ? { live_verification: { verified_at: '2026-12-16T10:00:00Z', phone_last4: '4567' } } : {}) },
      access_scopes: { read: true, proposed_write: false, execute: false }, sync_status: 'CONNECTED', authorization_required: false, field_mappings: {}, data_categories: [],
      last_sync_at: null, last_event_at: null, last_error_code: null, created_at: '2026-12-16T09:00:00Z' });
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p = url.pathname;
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: ['OWNER'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: true, permissions: ['organization.manage','payments.manage'],
        operatingContext: { capabilities: ['COLLECTIONS', 'SALES'] }, capabilityActivation: [] } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: [], connections: [] } } });
      if (p === '/api/integrations/connections/jobs') return failJobs ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: { organizationId: org, jobs } });
      if (p === '/api/integrations/connections/catalogue') return route.fulfill({ json: catalogue });
      if (p === '/api/integrations/connections') return route.fulfill({ json: { connections: [smsConnection()], organizationId: org } });
      if (p === '/api/integrations/connections/conn-africas-talking-sms/sms/live-test') {
        liveTests.push(req.postDataJSON()); return route.fulfill({ json: { sent: true, phone: '+26097••• 4567', expiresInMinutes: 15 } });
      }
      if (p === '/api/integrations/connections/conn-africas-talking-sms/sms/live-test/confirm') {
        const { code } = req.postDataJSON();
        if (code !== '482913') return route.fulfill({ status: 400, json: { error: 'That code is not right. Check the SMS and try again.', code: 'SMS_LIVE_TEST_CODE_WRONG' } });
        verified = true; return route.fulfill({ json: { live: true, verifiedAt: '2026-12-16T10:00:00Z' } });
      }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
    const section = page.getByRole('region', { name: 'Connections', exact:true });
    await section.waitFor();
    const paid = section.getByRole('article', { name: 'pawaPay' });
    // Three plain groups, in the order a person needs them; an optional part left off is not a fault.
    assert.deepEqual(await section.getByRole('heading', { level: 2 }).allInnerTexts(), ['Needs attention', 'In use', 'Add a tool']);
    const phone = section.getByRole('article', { name: 'Your business phone (SMS)' });
    await phone.getByText('Setup not finished', { exact: true }).waitFor();
    await phone.getByRole('button', { name: 'Finish setup Your business phone (SMS)' }).waitFor();
    await section.getByRole('article', { name: 'Google', exact: true }).getByText('Not turned on', { exact: true }).waitFor();
    assert.equal(await page.getByText(/tenant-scoped|provenance|canonical|synchroni[sz]/i).count(), 0, 'No developer wording on Tools');
    assert.equal(await section.getByText('Record payments or upload your statement').count(), 0, 'Native work is not duplicated in Settings');
    await paid.getByText('What you’ll need').click();
    await paid.getByText('Your business pays its own Mobile money collection (pawaPay) account.').waitFor();
    await paid.getByText('Pay K1 to yourself to prove it works.').waitFor();
    const help = paid.getByRole('link', { name: 'We’ll help you set it up' });
    assert.match(await help.getAttribute('href'), /^mailto:hello@enerlectra\.com\?subject=Help%20me%20set%20up%20Mobile%20money/);

    const whatsapp = section.getByRole('article', { name: 'WhatsApp Business', exact:true });
    const sms = section.getByRole('article', { name: 'Africa’s Talking SMS', exact:true });
    await whatsapp.getByText('Working · last worked 20 Dec', { exact: true }).waitFor();
    await sms.getByText('Connected for testing', { exact: true }).waitFor();
    assert.equal(await whatsapp.getByRole('button', { name: /Manage WhatsApp/ }).count(), 1);
    const google = section.getByRole('article', {name:'Google',exact:true});
    await google.getByText('Working · last worked 20 Dec', {exact:true}).waitFor();
    assert.equal(await google.getByText('Connected, not used yet', {exact:true}).count(), 2);
    assert.equal(await google.getByRole('button').count(),1);
    assert.equal(await section.getByRole('article', {name:'Google',exact:true}).count(),1);

    // Settings directory: original provider marks use one 24px artwork frame, Google applications one
    // 20px frame (their own SVGs include whitespace). Assert real images load and never stretch.
    for (const name of ['WhatsApp Business','pawaPay','Africa’s Talking SMS','Victron','Deye','Connected apps']) {
      const icon=section.getByRole('article',{name,exact:true}).locator('.tools-directory-icon img');
      await icon.waitFor();
      const frame=await icon.evaluate(img=>({width:img.getBoundingClientRect().width,height:img.getBoundingClientRect().height,fit:getComputedStyle(img).objectFit,loaded:img.complete&&img.naturalWidth>0}));
      assert.deepEqual(frame,{width:24,height:24,fit:'contain',loaded:true},name);
    }
    for(const icon of await google.locator('.google-tool-icon').all()){
      assert.deepEqual(await icon.evaluate(img=>({width:img.width,height:img.height,fit:getComputedStyle(img).objectFit,loaded:img.complete&&img.naturalWidth>0})),{width:20,height:20,fit:'contain',loaded:true});
    }
    assert.equal(await section.getByText('Coming soon').count(), 0, 'Planned tools are not shown');

    const page_text = await section.innerText();
    assert.doesNotMatch(page_text, /API key|webhook|callback/i, 'Plain words only');
    // One list: the jobs. No second "All tools" list repeating the same tools.
    assert.equal(await page.getByRole('heading', { name: 'All tools' }).count(), 0, 'No duplicate list');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/connector-jobs-' + width + '.png', fullPage: true });

    verified = false;
    // Start setup opens that tool's own setup, leaving the job list.
    await paid.getByRole('button', { name: 'Start setup pawaPay' }).click();
    await page.getByRole('button', { name: /All tools/ }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'Connections', exact:true }).count(), 0);

    // Going live with SMS: a code from the company's own account to the owner's phone.
    await page.getByRole('button', { name: /All tools/ }).click();
    await section.getByRole('button', { name: 'Manage Africa’s Talking SMS' }).click();
    const goLive = page.getByRole('region', { name: 'Go live with SMS' });
    await goLive.getByLabel('Your mobile number').fill('097 123 4567');
    await goLive.getByRole('button', { name: 'Send me a test code' }).click();
    await goLive.getByText('A code was sent to +26097••• 4567. It works for 15 minutes.').waitFor();
    assert.deepEqual(liveTests, [{ phone: '097 123 4567' }]);
    await goLive.getByLabel('The 6-digit code').fill('111111');
    await goLive.getByRole('button', { name: 'Go live' }).click();
    await goLive.getByRole('alert').filter({ hasText: 'That code is not right' }).waitFor();
    await goLive.getByLabel('The 6-digit code').fill('482913');
    await goLive.getByRole('button', { name: 'Go live' }).click();
    await page.getByText(/Live\. SMS to your customers is switched on\. Tested on 16 Dec 2026 with a phone ending 4567\./).waitFor();
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/sms-live-' + width + '.png' });

    // If the job list cannot load, existing accounts stay manageable; no old catalogue.
    failJobs = true;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('alert').filter({hasText:"Couldn't load available tools."}).waitFor();
    assert.equal(await page.getByRole('heading',{name:'All tools'}).count(),0);
    await page.getByRole('region',{name:'Existing connections'}).getByRole('button',{name:/Manage existing/}).waitFor();
    assert.equal(await section.count(),0);
    failJobs = false;
    await page.getByRole('button',{name:'Try again',exact:true}).click();
    await section.waitFor();
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); }
console.log('Connected tools: one connection per provider, capability-specific status, no planned catalogue, existing accounts manageable on error — phone and desktop.');
