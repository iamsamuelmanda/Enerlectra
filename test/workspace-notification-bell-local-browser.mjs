import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const client = resolve('client');
const cacheDir = await mkdtemp(join(tmpdir(), 'notification-workspace-'));
const { createServer } = await import(join(client, 'node_modules/vite/dist/node/index.js'));
const host = 'https://bell-fixture.supabase.co';
const orgA = '10000000-0000-4000-a000-000000000001';
const orgB = '10000000-0000-4000-a000-000000000002';
const record = '10000000-0000-4000-a000-000000000003';
const action = '10000000-0000-4000-a000-000000000004';
const id = '10000000-0000-4000-a000-000000000005';
const recordPath = '/workspace/capabilities/CONTRACT_MANAGEMENT?recordId=' + record + '&actionId=' + action;
const row = { id, notification_type: 'CONTRACT_ACTION_DUE', notificationSource: 'native_contract', title: 'Service renewal due',
  body: 'Review the assigned service agreement.', active: true, href: recordPath, created_at: '2026-11-10T00:00:00Z', readAt: null };
const feedPath = '/api/intelligence/ellie/notifications';
process.chdir(client);
const vite = await createServer({ root: client, cacheDir, configFile: join(client, 'vite.config.ts'),
  server: { host: '127.0.0.1', port: 0 }, define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(host),
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_ci_compile_fixture_only'),
  } });
let browser;
try {
  await vite.listen();
  const root = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({ executablePath: process.env.NOTIFICATION_CHROMIUM, headless:true, args:['--no-sandbox'] });
  async function open(width, denied = false) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, isMobile: width < 500, hasTouch: width < 500 });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.addInitScript(({orgA}) => {
      const user = { id:'bell-fixture-user', email:'bell@example.test', aud:'authenticated' };
      localStorage.setItem('sb-bell-fixture-auth-token', JSON.stringify({
        access_token:'fixture', refresh_token:'fixture-refresh', expires_in:3600,
        expires_at:Math.floor(Date.now()/1000)+3600, user,
      }));
      if (!sessionStorage.getItem('enerlectra.activeOrganizationId')) sessionStorage.setItem('enerlectra.activeOrganizationId',orgA);
    },{orgA});
    await context.route(host+'/**',route=>route.fulfill({status:401,json:{error:'Local fixture only'}}));
    const fixture = { failure: false, wrongOrganization: false, readAt: null, feedReads: 0, writes: [] };
    await context.route('**/api/**', async route => {
      const request=route.request(), url = new URL(request.url()), path=url.pathname;
      const organizationId=request.headers()['x-organization-id'];
      const send=(json,status=200)=>route.fulfill({ json, status });
      if (request.method() !== 'GET') {
        fixture.writes.push([path,organizationId,request.postDataJSON()]);
        if (path !== feedPath + '/' + id + '/read' || organizationId !== orgA) return send({ error:'Unexpected write' },500);
        fixture.readAt = new Date().toISOString();
        return send({ success:true, notificationId:id, readAt:fixture.readAt });
      }
      if (path === '/api/onboarding/organizations') return send({ organizations:[{ id:orgA, name:'Fixture A', roles:[denied?'FIELD':'MEMBER'] },{ id:orgB, name:'Fixture B',roles:['MEMBER'] }] });
      if (path === '/api/organization/context') return send({ organizationId, permissions:denied?[]:['recommendation.read'], canManage:false, operatingContext:{ capabilities:[] } });
      if (path === '/api/workspace/capabilities') return send({ organizationId, capabilities:[], registry:{ entries:[] } });
      if (path === '/api/evidence/documents') return send({ documents:[] });
      if (path === feedPath) {
        fixture.feedReads++;
        if (fixture.failure) return send({ error:'Injected unavailable' },503);
        return send({ organizationId:fixture.wrongOrganization?orgA:organizationId,
          notifications: organizationId === orgA || fixture.wrongOrganization ? [{...row,readAt:fixture.readAt}] : [] });
      }
      return send({ organizationId, items:[], notifications:[] });
    });
    return { fixture, page, context };
  }
  for (const width of [360,1280]) {
    const { page, context, fixture } = await open(width);
    await page.goto(root+'/workspace');
    const bell=page.getByRole('button',{name:'Notifications, unread recent updates',exact:true});
    await bell.waitFor();
    assert.ok((await bell.boundingBox()).width >= 44);
    await bell.focus();
    await page.keyboard.press('Enter');
    const close = page.getByRole('button',{name:'Close notifications'});
    await close.waitFor();
    assert.equal(await close.evaluate(el=>el===document.activeElement),true);
    await page.keyboard.press('Escape');
    await close.waitFor({state:'detached'});
    assert.equal(await bell.evaluate(el=>el===document.activeElement),true);
    await bell.click();
    const exact = page.getByRole('link',{name:/Service renewal due/});
    assert.equal(await exact.getAttribute('href'),recordPath);
    await exact.click();
    assert.equal(new URL(page.url()).pathname+new URL(page.url()).search,recordPath);
    assert.deepEqual(fixture.writes,[],'following the record must not mark as read or mutate work');

    await bell.click();
    await page.getByRole('link',{name:'View notification history'}).click();
    const heading=page.getByRole('heading',{name:'Notification history'});
    await heading.waitFor();
    assert.equal(await heading.evaluate(el=>el===document.activeElement),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),'history must fit the mobile viewport');
    await page.getByRole('button',{name:'Mark as read',exact:true}).click();
    await page.getByText('0 unread in recent notifications',{exact:true}).waitFor();
    await page.reload();
    await page.getByText('0 unread in recent notifications',{exact:true}).waitFor();
    assert.deepEqual(fixture.writes,[[feedPath+'/'+id+'/read',orgA,{}]],'only the read receipt is written and survives reload');

    await context.setOffline(true);
    await page.getByText(/You’re offline/).waitFor();
    await context.setOffline(false);
    await page.getByText('0 unread in recent notifications',{exact:true}).waitFor();
    fixture.failure=true;
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.getByText('Notifications couldn’t load. Try again.').first().waitFor();
    fixture.failure=false;
    await page.locator('.workspace-notification-preview').getByRole('button',{name:'Try again'}).click();
    await page.locator('.workspace-notification-preview').getByText('No unread recent notifications.').waitFor();

    fixture.wrongOrganization=true;
    const switcher=page.getByRole('button',{name:'Switch organisation'});
    await switcher.click();
    await page.getByRole('menuitem',{name:/Fixture B/}).click();
    await page.getByRole('button',{name:'Notifications',exact:true}).click();
    await page.locator('.workspace-notification-preview').getByText('Notifications couldn’t load. Try again.').waitFor();
    assert.equal(await page.getByText(row.title,{exact:true}).count(),0,'other workspace response is not displayed');
    fixture.wrongOrganization=false;
    await page.getByRole('button',{name:'Try again'}).click();
    await page.getByText('No notifications yet.',{exact:true}).waitFor();
    await context.close();
    console.log('PASS notification journey at',width);
  }
  const member=await open(360,true);
  await member.page.goto(root+'/workspace/notifications');
  await member.page.getByText(/This role can’t view workspace notifications/).waitFor();
  assert.equal(member.fixture.feedReads,0);
  assert.equal(await member.page.getByRole('button',{name:/^Notifications/}).count(),0);
  await member.context.close();
  console.log('PASS no feed requests for a role without access');
} finally {
  await browser?.close();
  await vite.close();
  await rm(cacheDir,{ recursive:true, force:true });
}
