import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

// Actual Vite/React routes with a synthetic session and tenant-scoped API fixtures.
const client = resolve('client');
const { createServer } = await import(join(client, 'node_modules/vite/dist/node/index.js'));
const cacheDir = await mkdtemp(join(tmpdir(), 'precision-nav-vite-'));
const session = {
  access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_in: 3600,
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: 'fixture-user', email: 'support@example.test', aud: 'authenticated' },
};
const orgs = [
  { id: 'first-org', name: 'Field & Support West', roles: ['Owner'] },
  { id: 'second-org', name: 'Field & Support East', roles: ['Viewer'] },
];
process.chdir(client);
const vite = await createServer({
  root: client, cacheDir, configFile: join(client, 'vite.config.ts'),
  server: { host: '127.0.0.1', port: 0 },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': '"https://nav-fixture.supabase.co"',
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': '"sb_publishable_ci_compile_fixture_only"',
  },
});
let browser;
try {
  await vite.listen();
  const root = 'http://127.0.0.1:' + vite.httpServer.address().port;
  browser = await chromium.launch({ executablePath: process.env.PRECISION_CHROMIUM, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  for (const [name, width, touch, mobileNav] of [
    ['compact phone', 320, true, true], ['phone', 360, true, true], ['coarse desktop-sized viewport', 980, true, true], ['desktop', 1280, false, false],
  ]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: touch, isMobile: touch });
    await context.addInitScript(value => {
      localStorage.setItem('sb-nav-fixture-auth-token', JSON.stringify(value));
      if (!sessionStorage.getItem('enerlectra.activeOrganizationId')) sessionStorage.setItem('enerlectra.activeOrganizationId', 'first-org');
    }, session);
    await context.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname.slice(4);
      const orgId = route.request().headers()['x-organization-id'] ?? orgs[0].id;
      const admin = orgId === orgs[0].id;
      const response = ({
        '/onboarding/organizations': { organizations: orgs },
        '/organization/context': { organizationId: orgId, canManage: admin, permissions: ['recommendation.read'], operatingContext: { capabilities: [], profileConfiguration: {}, capabilityConfiguration: {}, policies: {} }, capabilityActivation: [] },
        '/workspace/capabilities': { organizationId: orgId, capabilities: [], registry: { entries: [], connections: [], connectionsVisible: true } },
        '/customers': { customers: [], total: 0 },
        '/intelligence/ellie/conversations': { conversations: [] },
        '/integrations/connections/catalogue': { integrations: [] },
        '/integrations/connections': { connections: [] },
      })[path] ?? {};
      return route.fulfill({ json: response });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(root + '/workspace');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const home = nav.getByRole('button', { name: 'Home' });
    const ellie = nav.getByRole('button', { name: 'Ellie' });
    const more = nav.getByRole('button', { name: 'More' });
    await ellie.waitFor();
    assert.deepEqual(await nav.getByRole('button').allTextContents(), ['Home', 'Ellie', 'More']);
    const shell = await page.locator('.main-area').boundingBox();
    const navBox = await nav.boundingBox();
    assert.ok(shell && navBox);
    assert.equal(await home.getAttribute('aria-current'), 'page');
    assert.equal(await home.locator('svg').count(), 1);
    assert.match(await ellie.locator('img').getAttribute('src'), /ellie-flowmark-compact\.svg$/);
    if (mobileNav) {
      assert.equal(shell.x, 0, 'a desktop rail must not take width from the mobile main area');
      assert.ok(navBox.y > 690);
      assert.ok((await ellie.boundingBox()).height >= 44);
    } else {
      assert.ok(shell.x >= 200, 'wide desktop retains a rail');
      assert.ok(navBox.y < 300);
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const switcher = page.getByRole('button', { name: 'Switch organisation' });
    assert.equal(await switcher.count(), 1, 'hidden switcher must not be exposed twice');
    await ellie.click();
    await page.getByRole('heading', { name: 'Ellie', exact: true }).waitFor();
    assert.equal(await ellie.getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('.ellie-chat-flowmark').getAttribute('src'), '/ellie-flowmark.svg');
    await more.click();
    await page.getByRole('heading', { name: 'More', exact: true }).waitFor();
    assert.equal(await more.getAttribute('aria-current'), 'page');
    assert.equal(await page.getByRole('link', { name: /^Connected tools/ }).count(), 0);
    await page.getByRole('link', { name: /^Settings/ }).click();
    await page.getByRole('button', { name: 'Connect your tools', exact: true }).last().click();
    await page.waitForURL(root + '/workspace/settings/connections');
    await page.getByRole('heading', { name: 'Connect your tools', exact: true, level: 1 }).waitFor();
    await page.goto(root + '/workspace/connections?from=legacy#anchor');
    await page.waitForURL(root + '/workspace/settings/connections?from=legacy#anchor');
    await page.locator(".connections-center").waitFor();
    assert.equal(await page.locator('.connections-center').count(), 1);
    await switcher.click();
    await page.getByRole('menuitem', { name: /Field & Support East/ }).click();
    await page.waitForURL(root + '/workspace');
    assert.match(await switcher.textContent(), /Field & Support East/);
    assert.deepEqual(errors, []);
    console.log('PASS:', name, 'navigates Home, Ellie and More, finds Connections only in Settings, and switches organisation.');
    await context.close();
  }
} finally {
  await browser?.close();
  await vite.close();
  await rm(cacheDir, { recursive: true, force: true });
}
