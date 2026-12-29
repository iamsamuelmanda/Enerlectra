#!/usr/bin/env node
// Business profile → "what kind of energy business" → turn on the recommended work areas.
// Hermetic fixtures; checks the request the screen sends and what it shows afterwards.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4179';
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const user = { id: 'fixture-user', aud: 'authenticated', email: 'fixture@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const DISTRIBUTOR = ['CUSTOMER_MANAGEMENT', 'STOCK', 'SALES', 'COLLECTIONS', 'WARRANTY', 'CUSTOMER_SUPPORT', 'PAYMENT_RECONCILIATION'];

const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, args: ['--no-sandbox'] });
try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport });
    await context.addInitScript(({storageKey, session}) => {
      localStorage.setItem(storageKey, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', 'owner-org');
    }, {storageKey, session});
    // Monitoring is already on and must stay on; the picker only adds.
    let enabled = ['MONITORING'];
    let profileConfiguration = { operating_model_description: 'We sell solar kits in Lusaka' };
    const puts = [];
    const contextData = () => ({ organizationId: 'owner-org', canManage: true, permissions: ['organization.manage','payments.manage'], canReadNotifications: true,
      capabilityActivation: [], operatingContext: { profileName: 'Sample profile', profileConfiguration, capabilities: [...enabled],
        capabilityConfiguration: {}, capabilityStatuses: Object.fromEntries(enabled.map(key => [key, 'ENABLED'])), policies: {} } });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === authOrigin && url.pathname === '/auth/v1/user') return route.fulfill({json:user});
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      switch (url.pathname) {
        case '/api/onboarding/organizations': return route.fulfill({json:{organizations:[{id:'owner-org',name:'Sample Solar Shop',roles:['OWNER']}]}});
        case '/api/organization/context':
          if (route.request().method() === 'PUT') {
            const payload = route.request().postDataJSON();
            puts.push(payload);
            profileConfiguration = payload.profileConfiguration;
            if (payload.capabilities.length) enabled = payload.capabilities.filter(item => item.status === 'ENABLED').map(item => item.key);
          }
          return route.fulfill({json:contextData()});
        case '/api/workspace/capabilities':
          return route.fulfill({json:{organizationId:'owner-org',capabilities:[],registry:{entries:[],connections:[]}}});
        default:
          return route.fulfill({json:{}});
      }
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const opened = await page.goto(origin + '/workspace/settings/organisation', { waitUntil: 'commit' });
    assert.ok(opened?.ok(), 'business profile document returned successful HTTP');
    const profile = page.getByRole('form', { name: 'Business profile configuration' });
    await profile.getByRole('heading', { name: 'Operating model' }).waitFor();
    assert.equal(await profile.getByRole('button', {name:'Edit',exact:true}).count(),0,'Business profile edits directly');
    if (process.env.SETTINGS_SHOTS) await page.screenshot({ path: process.env.SETTINGS_SHOTS + '/profile-' + page.viewportSize().width + '.png', fullPage: true });
    await profile.getByRole('button', { name: /^Shop, distributor or wholesaler/ }).click();
    const plan = profile.locator('.bp-areas-summary');
    for (const label of ['Stock','Quotes and invoices','Payment follow-ups']) assert.ok((await plan.innerText()).includes(label));
    await profile.getByRole('checkbox',{name:/Also switch on.*recommended work/}).waitFor();
    await profile.getByRole('button',{name:'Save business profile'}).click();
    await profile.getByText('All changes saved',{exact:true}).waitFor();
    assert.equal(puts.length,1,'One request saves the model and work areas');
    assert.deepEqual(puts[0].profileConfiguration.business_models,['DISTRIBUTOR']);
    assert.equal(puts[0].profileConfiguration.operating_model_description,'We sell solar kits in Lusaka','other answers retained');
    assert.deepEqual(new Set(enabled),new Set([...DISTRIBUTOR,'MONITORING']),'Recommendations add to existing work areas');
    assert.equal(puts[0].capabilities.length,17,'Every work area is stated');
    await profile.getByRole('button',{name:/^Pay-as-you-go solar/}).click();
    await profile.getByRole('button',{name:'Discard'}).waitFor();
    const reloaded=await page.reload({waitUntil:'commit'});
    assert.ok(reloaded?.ok());
    await profile.getByRole('heading',{name:'Operating model'}).waitFor();
    assert.equal(await profile.getByRole('button',{name:/^Shop, distributor or wholesaler/}).getAttribute('aria-pressed'),'true','Saved choice read back');
    assert.equal(await profile.getByRole('button',{name:/^Pay-as-you-go solar/}).getAttribute('aria-pressed'),'false','Unsaved choice not retained');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, 'no sideways scrolling at ' + viewport.width + ' px');
    assert.deepEqual(pageErrors, []);
    await context.close();
  }
  console.log('PASS: business type → recommended work areas → turned on in one request, on phone and desktop.');
} finally {
  await browser.close();
}
