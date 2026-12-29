#!/usr/bin/env node
// Connected apps (MCP): an owner connects an app by its MCP address in Settings › Connected tools,
// chooses which tools the team may use, and the team uses them on Home. Tools that change data in
// the other app need an administrator to confirm. Synthetic fixtures only; nothing leaves the page.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = process.env.BASE_URL;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const authOrigin = process.env.VITE_SUPABASE_URL || 'https://stub-project.supabase.co';
const user = { id: 'fixture-owner', aud: 'authenticated', email: 'owner@example.test', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'fixture-token', refresh_token: 'fixture-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user };
const storageKey = 'sb-' + new URL(authOrigin).hostname.split('.')[0] + '-auth-token';
const org = 'apps-owner-org';
const APP = 'aaaaaaaa-0000-4000-8000-0000000000a1';

const browser = await chromium.launch({ ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}), args: ['--no-sandbox'] });
try {
  for (const [width, role] of [[1280, 'owner'], [360, 'owner'], [360, 'member']]) {
    const admin = role === 'owner';
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    await context.addInitScript(({ key, session, org }) => {
      localStorage.setItem(key, JSON.stringify(session));
      sessionStorage.setItem('enerlectra.activeOrganizationId', org);
    }, { key: storageKey, session, org });
    // A member arrives after an owner switched the tools on.
    let app = admin ? null : { id: APP, name: 'Solar Monitor', status: 'ACTIVE', lastCheckedAt: null, lastError: null, tools: [
      { name: 'get_site_power', title: 'Site power now', description: 'Current output of a site.', inputSchema: { type: 'object', properties: { site: { type: 'string', description: 'Site name' } } }, readsOnly: true, enabled: true },
    ] };
    const adds = [], toggles = [], runs = [];
    await context.route('**/*', async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === authOrigin && url.pathname.startsWith('/auth/v1/')) return route.fulfill({ json: user });
      if (url.origin !== origin) return route.abort();
      if (!url.pathname.startsWith('/api/')) return route.continue();
      const p = url.pathname;
      if (p === '/api/onboarding/organizations') return route.fulfill({ json: { organizations: [{ id: org, name: 'Sunrise Solar', roles: [admin ? 'OWNER' : 'OPERATOR'] }] } });
      if (p === '/api/organization/context') return route.fulfill({ json: { organizationId: org, canManage: admin,
        permissions: ['organization.read', 'recommendation.generate', ...(admin ? ['organization.manage','payments.manage'] : [])],
        operatingContext: { capabilities: ['SALES'] }, capabilityActivation: [] } });
      if (p === '/api/workspace/capabilities') return route.fulfill({ json: { organizationId: org, capabilities: [], registry: { entries: [], connections: [] } } });
      if (p === '/api/integrations/connections/jobs') return route.fulfill({ json: { organizationId: org, jobs: [
        { key: 'OTHER_APPS', title: 'Use the other apps you work with', example: 'Look up a site’s output in your monitoring app.', workAreas: [],
          freeWay: { title: 'Keep using them as today', how: 'Nothing changes in your other apps.', status: 'AVAILABLE' },
          tools: [{ key: 'mcp-app', providerKey: 'MCP_APP', name: 'Any app with an MCP address', adds: 'Its tools appear in Connected tools on Home.', setup: 'WITH_HELP',
            steps: ['Ask the app’s provider for its MCP address and a key.'], whoPays: 'Free in Enerlectra.', status: 'AVAILABLE', state: app ? 'CONNECTED' : 'SETTING_UP', connectionId: null }] }] } });
      if (p === '/api/integrations/connections/catalogue') return route.fulfill({ json: {
        categories: [{ key: 'OTHER_APPS', label: 'Other apps', description: 'Any app that offers an MCP address: use its tools on Home and with Ellie.' }],
        integrations: [{ providerKey: 'MCP_APP', name: 'Any app with an MCP address', category: 'OTHER_APPS', connectionMethod: 'MCP', availability: 'AVAILABLE', capabilities: [],
          workAreas: [{ key: 'MONITORING', label: 'Monitoring' }], description: 'Many apps now publish an MCP address.' }] } });
      if (p === '/api/integrations/connections') return route.fulfill({ json: { connections: [], organizationId: org } });
      if (p === '/api/integrations/connected-apps' && req.method() === 'POST') {
        const body = req.postDataJSON(); adds.push(body);
        app = { id: APP, name: body.name, status: 'ACTIVE', lastCheckedAt: '2026-12-17T10:00:00Z', lastError: null, url: body.url, authHeader: body.authHeader, hasKey: true, tools: [
          { name: 'get_site_power', title: 'Site power now', description: 'Current output of a site.', inputSchema: { type: 'object', properties: { site: { type: 'string', description: 'Site name' } } }, readsOnly: true, enabled: false },
          { name: 'restart_inverter', title: null, description: 'Restarts the inverter at a site.', inputSchema: { type: 'object', properties: { site: { type: 'string' } }, required: ['site'] }, readsOnly: false, enabled: false },
        ] };
        return route.fulfill({ status: 201, json: { app } });
      }
      if (p === '/api/integrations/connected-apps') {
        const visible = app ? (admin ? [app] : [{ ...app, url: undefined, tools: app.tools.filter(t => t.enabled) }]) : [];
        return route.fulfill({ json: { apps: visible, canManage: admin } });
      }
      const toggle = p.match(/^\/api\/integrations\/connected-apps\/[^/]+\/tools\/([^/]+)$/);
      if (toggle && req.method() === 'PATCH') {
        const body = req.postDataJSON(); toggles.push([toggle[1], body.enabled]);
        app.tools.find(t => t.name === toggle[1]).enabled = body.enabled;
        return route.fulfill({ json: { tool: { name: toggle[1], enabled: body.enabled } } });
      }
      const run = p.match(/^\/api\/integrations\/connected-apps\/[^/]+\/tools\/([^/]+)\/run$/);
      if (run) {
        const body = req.postDataJSON(); runs.push([run[1], body]);
        return route.fulfill({ json: { ok: true, app: 'Solar Monitor', ...(run[1]==='get_site_power'?{}:{status:'SUCCEEDED',runId:'fixture-run'}),text: run[1] === 'get_site_power' ? 'Kabwe: 4.2 kW, battery 81%' : 'Inverter at Kitwe restarted' } });
      }
      return route.fulfill({ json: {} });
    });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));

    if (admin) {
      // One more tool in the existing All tools list, opened like every other tool. No new screen.
      await page.goto(origin + '/workspace/settings/connections', { waitUntil: 'domcontentloaded' });
      assert.equal(await page.getByRole('region', { name: 'Apps connected by MCP address' }).count(), 0, 'Not a separate section on the page');
      assert.equal(await page.getByRole('heading', { name: 'All tools' }).count(), 0, 'One list, no duplicates');
      await page.getByRole('article', { name: 'Connected apps', exact:true }).getByRole('button', { name: 'Finish setup Connected apps' }).click();
      const section = page.getByRole('region', { name: 'Apps connected by MCP address' });
      await section.getByRole('button', { name: 'Connect an app' }).click();
      await section.getByLabel('Name').fill('Solar Monitor');
      await section.getByLabel('MCP address').fill('https://mcp.solarmonitor.example/mcp');
      assert.equal(await section.getByLabel('Key header').inputValue(), 'Authorization');
      await section.getByLabel('Key (if the app needs one)').fill('sm-test-key');
      await section.getByRole('button', { name: 'Connect', exact: true }).click();
      const monitor = section.getByRole('article', { name: 'Solar Monitor' });
      await monitor.getByText('Looks things up').waitFor();
      await monitor.getByText('Changes data in Solar Monitor').waitFor();
      assert.deepEqual(adds, [{ name: 'Solar Monitor', url: 'https://mcp.solarmonitor.example/mcp', authHeader: 'Authorization', key: 'sm-test-key' }]);
      assert.equal(await monitor.getByRole('checkbox').first().isChecked(), false, 'Every tool starts off');
      await monitor.getByRole('checkbox', { name: /Site power now/ }).check();
      await monitor.getByRole('checkbox', { name: /Restart inverter/ }).check();
      for (let i = 0; i < 30 && toggles.length < 2; i++) await page.waitForTimeout(100);
      assert.deepEqual(toggles, [['get_site_power', true], ['restart_inverter', true]]);
      if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/connected-apps-settings-' + width + '.png', fullPage: true });
    }

    await page.goto(origin + '/workspace', { waitUntil: 'domcontentloaded' });
    // In Home's existing Connected tools list, not a new section.
    const home = page.getByRole('region', { name: 'Tools' });
    assert.equal(await page.getByRole('region', { name: 'Your apps' }).count(), 0);
    await home.getByRole('button', { name: /Site power now/ }).click();
    const lookup = home.getByRole('form', { name: 'Site power now' });
    await lookup.getByLabel('site (optional)').fill('Kabwe');
    await lookup.getByRole('button', { name: 'Look up' }).click();
    await lookup.getByText('Kabwe: 4.2 kW, battery 81%').waitFor();
    await lookup.getByText('From Solar Monitor').waitFor();
    assert.deepEqual(runs[0], ['get_site_power', { input: { site: 'Kabwe' }, confirmed: false }]);
    if (admin) {
      await home.getByRole('button', { name: /Restart inverter/ }).click();
      const change = home.getByRole('form', { name: 'Restart inverter' });
      await change.getByLabel('site', { exact: true }).fill('Kitwe');
      assert.equal(await change.getByRole('button', { name: 'Run' }).isDisabled(), true, 'A change needs confirming first');
      await change.getByLabel('I understand this changes data in Solar Monitor.').check();
      await change.getByRole('button', { name: 'Run' }).click();
      await change.getByText('Inverter at Kitwe restarted').waitFor();
      assert.equal(runs[1][0],'restart_inverter');assert.equal(runs[1][1].confirmed,true);assert.deepEqual(runs[1][1].input,{site:'Kitwe'});assert.match(runs[1][1].requestId,/^[a-f0-9-]{36}$/i);
      await change.getByText(/App reported success/).waitFor();assert.equal(await change.getByRole('button',{name:'Run',exact:true}).isDisabled(),true);
      assert.equal(runs.length,2,'Another run must be an explicit new request');
      await change.getByRole('button',{name:'Prepare another run'}).click();assert.equal(await change.getByRole('button',{name:'Run',exact:true}).isDisabled(),true);
    } else {
      assert.equal(await home.getByRole('button', { name: /Restart inverter/ }).count(), 0, 'Members never see tools that change data');
    }
    if (process.env.JOBS_SHOT_DIR) await page.screenshot({ path: process.env.JOBS_SHOT_DIR + '/connected-apps-home-' + role + '-' + width + '.png', fullPage: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'no horizontal overflow');
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally { await browser.close(); }
console.log('Connected apps (MCP): connect an app by its address in Settings, every tool starts off, switch tools on, use them on Home; changes need an administrator who confirms; members only see tools that look things up — phone and desktop.');
