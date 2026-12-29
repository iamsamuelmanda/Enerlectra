#!/usr/bin/env node
// Real Settings routes against hermetic, read-only account and organisation fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL || 'http://127.0.0.1:4179';
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const user = { id: 'fixture-user', aud: 'authenticated', email: 'fixture@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const orgs = [
  { id: 'owner-org', name: 'Sample Owner', roles: ['OWNER'] },
  { id: 'viewer-org', name: 'Sample Viewer', roles: ['VIEWER'] },
  { id: 'people-org', name: 'Sample People Lead', roles: ['MEMBER'] },
];
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH, args: ['--no-sandbox'] });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addInitScript(({storageKey, session}) => {
    localStorage.setItem(storageKey, JSON.stringify(session));
    if (!sessionStorage.getItem('enerlectra.activeOrganizationId')) sessionStorage.setItem('enerlectra.activeOrganizationId', 'owner-org');
  }, {storageKey, session});
  let fail = true;
  let ownerReads = 0;
  let ownerInventoryReads = 0;
  let homeBriefReads = 0;
  let holdProfile = false;
  let releaseProfile;
  let profileStarted;
  const profileWait = new Promise(resolve => { releaseProfile = resolve; });
  const profileRequest = new Promise(resolve => { profileStarted = resolve; });
  let wrongDeniedOrgReads = 0;
  let waitForFirst;
  const releaseFirst = new Promise(resolve => { waitForFirst = resolve; });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === authOrigin && url.pathname === '/auth/v1/user') return route.fulfill({json:user});
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    assert.equal(route.request().method(), 'GET');
    const org = route.request().headers()['x-organization-id'];
    switch (url.pathname) {
      case '/api/onboarding/organizations': return route.fulfill({json:{organizations:orgs}});
      case '/api/organization/context': {
        if (org === 'owner-org' && ++ownerReads === 1) await releaseFirst;
        if (org === 'owner-org' && holdProfile) { profileStarted(); await profileWait; }
        if (org === 'owner-org' && fail) return route.fulfill({status:503,json:{error:'Temporary outage'}});
        const canManage = org === 'owner-org';
        const permissions = canManage ? ['organization.manage','payments.manage', 'recommendation.read', 'audit.read', 'action.authorize']
          : org === 'people-org' ? ['organization.members.manage'] : [];
        return route.fulfill({json:{organizationId:org, canManage, permissions, canReadNotifications:canManage,
          operatingContext:{profileName:'Sample operating profile', capabilities:[], profileConfiguration:{}}, capabilityActivation:[]}});
      }
      case '/api/workspace/capabilities':
        if (org === 'owner-org') ownerInventoryReads++;
        return route.fulfill({json:{organizationId:org,capabilities:[],registry:{entries:[],connections:[]}}});
      case '/api/intelligence/ellie/brief':
        homeBriefReads++;
        return route.fulfill({json:{organizationId:org,summary:{openSituations:0,activeWork:0}}});
      case '/api/organization/billing':
        if (org !== 'owner-org') return route.fulfill({status:403,json:{error:'MEMBERSHIP_NOT_FOUND',message:'MEMBERSHIP_NOT_FOUND'}});
        return route.fulfill({json:{profile:null,subscription:null,invoices:[],canManage:true}});
      default:
        if (org === 'viewer-org' && /^\/api\/(organization\/members|integrations\/connections)/.test(url.pathname)) wrongDeniedOrgReads++;
        return route.fulfill({json:{}});
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const settings = section => origin + '/workspace/settings/' + section;
  const people = page.getByRole('heading', {name:'Invite a person'});
  const denied = page.getByText('You don’t have access to these settings.', {exact:false});
  await page.goto(settings('people'), { waitUntil:'domcontentloaded' });
  await page.getByText('Checking your settings access…').waitFor();
  assert.equal(await denied.count(), 0);
  assert.equal(await people.count(), 0);
  assert.equal(ownerInventoryReads, 0, 'the secondary inventory must not compete with the first permission read');
  waitForFirst();
  await page.getByText('We couldn’t check your settings access.').waitFor();
  assert.equal(await denied.count(), 0);
  assert.equal(await people.count(), 0);
  fail = false;
  await page.getByRole('button', { name:'Try again', exact:true }).click();
  await people.waitFor();
  // Reproduce the failing direct navigation on a phone with a slow context
  // response. The real operating-model form must render before secondary data.
  await page.setViewportSize({width:390,height:844});
  holdProfile = true;
  await page.goto(settings('organisation'), {waitUntil:'domcontentloaded'});
  await profileRequest;
  const inventoryBeforeProfile = ownerInventoryReads;
  await page.getByText('Checking your settings access…').waitFor();
  await page.waitForTimeout(350);
  assert.equal(ownerInventoryReads, inventoryBeforeProfile, 'slow business profile should have exclusive startup priority');
  assert.equal(homeBriefReads, 0, 'direct Settings navigation must not start a Home feed');
  holdProfile = false;
  releaseProfile();
  await page.getByRole('form', {name:'Business profile configuration'}).getByRole('heading',{name:'Operating model'}).waitFor();
  await page.setViewportSize({width:1280,height:720});
  await page.getByRole('button', {name:'All settings', exact:false}).click();
  if (process.env.SETTINGS_SHOTS) {
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:process.env.SETTINGS_SHOTS+'/settings.png',fullPage:true});
    await page.goto(origin + '/workspace/more', { waitUntil:'domcontentloaded' });
    await page.getByRole('heading', {name:'More', exact:true}).waitFor();
    await page.screenshot({path:process.env.SETTINGS_SHOTS+'/more.png',fullPage:true});
    await page.goto(settings('people'), { waitUntil:'domcontentloaded' });
    await people.waitFor();
    await page.screenshot({path:process.env.SETTINGS_SHOTS+'/team.png'});
    await page.setViewportSize({width:1280,height:720});
    await page.getByRole('button', {name:'All settings', exact:false}).click();
  }
  await page.locator('.settings-content').getByRole('button', {name:/^Connections/}).click();
  await page.locator('.connections-center').waitFor();
  const switcher = page.getByRole('button', {name:'Switch organisation'});
  await switcher.click();
  await page.getByRole('menuitem', {name:/Sample Viewer/}).click();
  await page.waitForURL(origin + '/workspace');
  // More lists only what this person can use: no owner pages for a viewer.
  await page.goto(origin + '/workspace/more', { waitUntil:'domcontentloaded' });
  await page.getByRole('heading', {name:'More', exact:true}).waitFor();
  const moreItems = async () => (await page.locator('.settings-hub-list strong').allTextContents()).map(text => text.trim());
  await page.locator('.settings-hub-list strong', {hasText:'Preferences'}).waitFor();
  assert.deepEqual(await moreItems(), ['Ellie', 'Signed-in devices', 'Notifications', 'Preferences', 'Sign out'], 'a viewer sees only their own pages in More');
  await page.getByRole('button', {name:'Open profile and account options'}).click();
  assert.equal(await page.getByRole('menuitem', {name:'Business profile'}).count(), 0, 'a viewer is not offered the business profile');
  await page.keyboard.press('Escape');
  // Opening an owner page by its address still explains, without raw codes.
  await page.goto(settings('billing'), { waitUntil:'domcontentloaded' });
  await page.getByText('Billing is looked after by the business owner.', {exact:false}).waitFor();
  assert.equal(await page.getByText(/MEMBERSHIP_NOT_FOUND/).count(), 0);
  await page.goto(settings('people'), { waitUntil:'domcontentloaded' });
  await denied.waitFor();
  assert.equal(await people.count(), 0);
  await page.goto(settings('connections'), { waitUntil:'domcontentloaded' });
  await page.getByText('You don’t have access to manage tools. Ask your workspace administrator.').waitFor();
  assert.equal(await page.locator('.connections-center').count(), 0);
  assert.equal(wrongDeniedOrgReads, 0);
  await switcher.click();
  await page.getByRole('menuitem', {name:/Sample People Lead/}).click();
  await page.waitForURL(origin + '/workspace');
  await page.goto(origin + '/workspace/more', { waitUntil:'domcontentloaded' });
  await page.locator('.settings-hub-list strong', {hasText:'Team'}).waitFor();
  assert.ok(!(await moreItems()).includes('Billing'), 'delegated people access does not show Billing');
  await page.goto(settings('people'), { waitUntil:'domcontentloaded' });
  await people.waitFor();
  await page.goto(settings('connections'), { waitUntil:'domcontentloaded' });
  await page.getByText('You don’t have access to manage tools. Ask your workspace administrator.').waitFor();
  assert.deepEqual(pageErrors, []);
  console.log('PASS: Settings distinguishes waiting, recoverable failure and denial. Owner, Viewer and delegated People access remain scoped after organisation switches.');
} finally {
  await browser.close();
}
