#!/usr/bin/env node
// Field service → "Plan the day's route" with hermetic visits and sites, on phone and desktop.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4179';
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const user = { id: 'fixture-user', aud: 'authenticated', email: 'fixture@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const today = new Date(); const at = h => new Date(today.getFullYear(), today.getMonth(), today.getDate(), h).toISOString();
const sites = [
  { id: 'a1111111-1111-4111-8111-111111111111', organization_id: 'owner-org', customer_id: null, name: 'Chongwe farm', address: 'Chongwe', latitude: -15.33, longitude: 28.68, status: 'ACTIVE' },
  { id: 'a2222222-2222-4222-8222-222222222222', organization_id: 'owner-org', customer_id: null, name: 'Kabulonga house', address: 'Kabulonga, Lusaka', latitude: -15.41, longitude: 28.33, status: 'ACTIVE' },
  { id: 'a3333333-3333-4333-8333-333333333333', organization_id: 'owner-org', customer_id: null, name: 'Mandevu shop', address: 'Plot 5, Mandevu', latitude: null, longitude: null, status: 'ACTIVE' },
];
const visit = (id, title, h, siteIndex, assigned = 'tech-me', status = 'DISPATCHED') => ({ id, title, status, scheduled_start: at(h), assigned_to: assigned, site_id: sites[siteIndex].id, created_at: at(6), updated_at: at(6) });
const records = [
  visit('b1111111-1111-4111-8111-111111111111', 'Inverter fault at Chongwe', 9, 0),
  visit('b2222222-2222-4222-8222-222222222222', 'Battery service in Kabulonga', 11, 1),
  visit('b3333333-3333-4333-8333-333333333333', 'Shop panel check', 8, 2),
  visit('b4444444-4444-4444-8444-444444444444', 'Another technician', 10, 1, 'tech-other'),
];
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, args: ['--no-sandbox'] });
try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport });
    await context.addInitScript(({storageKey, session}) => { localStorage.setItem(storageKey, JSON.stringify(session)); sessionStorage.setItem('enerlectra.activeOrganizationId', 'owner-org'); }, {storageKey, session});
    const permissions = ['organization.manage','payments.manage', 'work.read', 'work.execute', 'site.read', 'site.write', 'customer.read', 'asset.read'];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === authOrigin && url.pathname === '/auth/v1/user') return route.fulfill({json:user});
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p = url.pathname;
      if (p === '/api/onboarding/organizations') return route.fulfill({json:{organizations:[{id:'owner-org',name:'Sample Field Team',roles:['OWNER']}]}});
      if (p === '/api/organization/context') return route.fulfill({json:{organizationId:'owner-org',canManage:true,permissions,canReadNotifications:false,capabilityActivation:[{key:'FIELD_SERVICE',state:'PARTIAL',supportedWorkflows:['schedule visits'],missingWorkflows:[],explanation:'Fixture'}],operatingContext:{profileName:'P',profileConfiguration:{},capabilities:['FIELD_SERVICE','SITE_MANAGEMENT'],capabilityConfiguration:{},capabilityStatuses:{FIELD_SERVICE:'ENABLED',SITE_MANAGEMENT:'ENABLED'},policies:{}}}});
      if (p === '/api/workspace/capabilities') return route.fulfill({json:{organizationId:'owner-org',capabilities:[],registry:{entries:[{key:'FIELD_SERVICE',label:'Field service',requiredPermission:'work.read',kind:'NATIVE',enabled:true,authorized:true,readiness:'PARTIAL'}],connectionsVisible:true,connections:[]}}});
      if (p === '/api/capability-operations/FIELD_SERVICE/records') return route.fulfill({json:{actorId:'tech-me',records,page:1,pageSize:50,total:records.length}});
      if (p === '/api/resources/sites') return route.fulfill({json:{organizationId:'owner-org',canWrite:true,sites,page:1,pageSize:50,total:sites.length,totalPages:1}});
      if (p.endsWith('/members') || p.includes('assignable')) return route.fulfill({json:{organizationId:'owner-org',members:[]}});
      return route.fulfill({json:{organizationId:'owner-org'}});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(origin + '/workspace/capabilities/FIELD_SERVICE', { waitUntil: 'domcontentloaded' });
    await page.getByText('Plan the day’s route').click();
    const stops = page.locator('.day-route-stops li');
    await stops.first().waitFor();
    assert.deepEqual(await stops.locator('b').allInnerTexts(), ['Shop panel check', 'Inverter fault at Chongwe', 'Battery service in Kabulonga'], 'my visits by appointment time');
    await page.getByLabel('Order').selectOption('SHORTEST');
    assert.deepEqual(await stops.locator('b').allInnerTexts(), ['Inverter fault at Chongwe', 'Battery service in Kabulonga', 'Shop panel check'], 'nearest next; unmapped site last');
    await page.getByText('About 39 km from the previous stop', { exact: false }).waitFor();
    const href = await page.getByRole('link', { name: 'Open the route in Google Maps' }).getAttribute('href');
    const url = new URL(href);
    assert.equal(url.searchParams.get('destination'), 'Plot 5, Mandevu');
    assert.equal(url.searchParams.get('waypoints'), '-15.33,28.68|-15.41,28.33');
    await page.getByLabel('Only jobs assigned to me').uncheck();
    assert.equal(await stops.count(), 4, 'everyone’s visits when the dispatcher asks');
    if (process.env.SHOT_DIR) await page.locator('.day-route').screenshot({ path: process.env.SHOT_DIR + '/day-route-' + viewport.width + '.png' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, 'no sideways scrolling at ' + viewport.width + ' px');
    assert.deepEqual(pageErrors, []);
    await context.close();
  }
  console.log('PASS: field service day route by time and by distance, with a Google Maps link, on phone and desktop.');
} finally { await browser.close(); }
