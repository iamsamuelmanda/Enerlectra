import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

// Actual workspace route, isolated session and API fixtures; no provider operations.
const client = resolve('client');
const workspace = '/workspace/ellie';
const host = 'https://ellie-fixture.supabase.co';
const org = '20f398ac-f717-4584-bbc2-ecd05c5bffae';
const situation = '20f398ac-f717-4584-bbc2-ecd05c5bffac';
const cacheDir = await mkdtemp(join(tmpdir(), 'ellie-activity-'));
const { createServer } = await import(join(client, 'node_modules/vite/dist/node/index.js'));
process.chdir(client);
const vite = await createServer({
  root: client, cacheDir, configFile: join(client, 'vite.config.ts'), server: { host: '127.0.0.1', port: 0 },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(host),
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_ci_compile_fixture_only'),
  },
});
let browser;
try {
  await vite.listen();
  browser = await chromium.launch({ executablePath: process.env.ELLIE_CHROMIUM, headless: true, args: ['--no-sandbox'] });
  const root = 'http://127.0.0.1:' + vite.httpServer.address().port;
  const cases = [
    { width: 360, scenario: 'urgent', label: 'Urgent situation', href: '/workspace/situation/' + situation },
    { width: 768, scenario: 'approval', label: 'Needs your approval', href: '/workspace/settings/approvals' },
    { width: 1280, scenario: 'verified', label: 'Verified complete', href: '/workspace/notifications' },
    { width: 360, scenario: 'negative' },
  ];
  for (const fixture of cases) {
    const canAct = fixture.scenario !== 'negative';
    const permissions = ['recommendation.read', ...(canAct ? ['recommendation.generate', 'situation.read', 'action.authorize'] : [])];
    const page = await browser.newPage({ viewport: { width: fixture.width, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => {
      localStorage.setItem('sb-ellie-fixture-auth-token', JSON.stringify({
        access_token: 'fixture', refresh_token: 'fixture-refresh', expires_in: 3600,
        expires_at: Math.floor(Date.now()/1000)+3600, user: { id: 'fixture-actor', email: 'fixture@example.test' },
      }));
    });
    await page.route(host + '/**', route => route.abort());
    const requests = [];
    let releaseChat;
    let notifyChat;
    const chatStarted = new Promise(resolve => { notifyChat = resolve; });
    await page.route('**/api/**', route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname;
      requests.push(path);
      const send = json => route.fulfill({ json });
      const convo = { id: 'fixture-conversation', title: 'Fixture conversation', status: 'ACTIVE' };
      if (path === '/api/onboarding/organizations') return send({ organizations: [{ id: org, name: 'Fixture workspace', roles: ['MEMBER'] }] });
      if (path === '/api/organization/context') return send({ organizationId: org, permissions, canManage: false, operatingContext: { capabilities: [], capabilityConfiguration: {} } });
      if (path === '/api/operations/queue') return send({ organizationId: org, permissions, situations: [] });
      if (path === '/api/evidence/documents') return send({ documents: [] });
      if (path === '/api/workspace/capabilities') return send({ organizationId: org, capabilities: [], registry: { entries: [] } });
      if (path === '/api/agent-approvals') {
        if (!url.searchParams.has('view')) return send({ organizationId: org, approvals: [] });
        assert.equal(url.searchParams.get('view'), 'signal');
        return send({ organizationId: org, approvals: fixture.scenario === 'approval' ? [{ status: 'PENDING', canApprove: true, expiresAt: null }] : [] });
      }
      if (path === '/api/intelligence/ellie/notifications/urgent-signal') {
        assert.equal(url.search, '');
        return send({ organizationId: org, attentionItems: fixture.scenario === 'urgent'
          ? [{ id: situation, status: 'OPEN', severity: 'CRITICAL' }] : [] });
      }
      if (path === '/api/intelligence/ellie/notifications') {
        return send({ organizationId: fixture.scenario === 'negative' ? 'other-workspace' : org,
          notifications: ['verified', 'negative'].includes(fixture.scenario)
            ? [{ notification_type: 'VERIFIED_OPERATIONAL_OUTCOME', notificationSource: 'verified_outcome', deliveryStatus: 'AVAILABLE_IN_APP', readAt: null }]
            : [] });
      }
      if (path === '/api/intelligence/ellie/conversations') {
        return send(request.method() === 'GET' ? { conversations: [] } : { conversation: convo });
      }
      if (path.includes('/fixture-conversation/messages')) return send({ messages: [{ id: 'reply', role: 'ASSISTANT', content: 'Fixture reply' }] });
      if (path === '/api/intelligence/ellie') {
        return new Promise(resolve => { releaseChat = () => resolve(send({ conversationId: convo.id })); notifyChat(); });
      }
      return send({});
    });
    const notificationResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/intelligence/ellie/notifications');
    await page.goto(root + workspace);
    await (await notificationResponse).finished();
    await page.getByRole('heading', { name: 'Ellie', exact: true }).waitFor();
    if (fixture.label) {
      const link = page.getByRole('link', { name: fixture.label, exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), fixture.href);
      assert.ok((await link.boundingBox()).width > 50);
    } else {
      await page.locator('.ellie-activity-signal').waitFor({ state: 'attached' });
      assert.equal(await page.getByRole('textbox', { name: 'Message Ellie' }).count(), 0);
      assert.equal(await page.getByRole('status').filter({ hasText: /^Ellie:/ }).count(), 0);
      assert.ok(!requests.includes('/api/agent-approvals'));
      assert.ok(!requests.includes('/api/intelligence/ellie/notifications/urgent-signal'));
    }
    if (fixture.scenario === 'urgent') {
      await page.getByRole('textbox', { name: 'Message Ellie' }).fill('Open case?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      const checking = page.getByRole('status').filter({ hasText: 'Ellie: Checking' });
      await checking.waitFor({ state: 'attached' });
      const animationName = await page.locator('.ellie-activity-checking svg').evaluate(svg => getComputedStyle(svg).animationName);
      assert.equal(animationName, 'none', 'reduced motion must suppress the checking animation');
      await chatStarted;
      releaseChat();
      await page.getByText('Fixture reply', { exact: true }).waitFor();
      await checking.waitFor({ state: 'detached' });
      await page.getByRole('link', { name: 'Urgent situation' }).waitFor();
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    if (fixture.scenario === 'approval') {
      await page.getByRole('link', { name: fixture.label }).click();
      await page.getByRole('heading', { name: 'Approval queue', exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, fixture.href);
    }
    console.log('PASS', fixture.scenario, fixture.width);
    await page.close();
  }
} finally {
  await browser?.close();
  await vite.close();
  await rm(cacheDir, { recursive: true, force: true });
}
